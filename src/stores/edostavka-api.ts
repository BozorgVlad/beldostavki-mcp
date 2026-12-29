import { setTimeout as sleep } from "node:timers/promises";
import { Blocked, LoginRequired, NotAttempted, Unreachable, unreachable } from "../errors.js";
import { PAUSE_MS, readPause, savePause } from "./edostavka-pause.js";
import { sessions } from "../session.js";
import { dataOf } from "./shared.js";
import { REQUEST_MS, textOf, USER_AGENT } from "./site-api.js";

export const EDOSTAVKA_SITE = "https://edostavka.by";
const CACHE_MS = 5 * 60_000;
/**
 * How long the home page's check cookie is kept before a request asks for it again. The site sets it
 * for 120 seconds; a little sooner, so a request in flight does not meet it half expired.
 */
const CHECK_MS = 100_000;
/** The check cookie, while it is good. Shared by all Apis: the login window makes a new one for every question. */
const PASSED = { value: "", until: 0 };

interface CallOptions {
  body?: unknown;
  /** Public data: sent with the saved login if there is one, else or after a refusal as a guest. */
  guestAllowed?: boolean;
  /** Repeats of the same request within a few minutes get the same answer. A function says whether an answer is worth keeping. */
  cache?: boolean | ((data: any) => boolean);
  /** Stops before the next request; a request already sent is never cut off. */
  signal?: AbortSignal;
}
interface ApiOptions {
  pause?: { read: () => number; save: (until: number) => void };
  check?: { value: string; until: number };
  /**
   * Time between the starts of two requests.
   * ponytail: counted per process; share it through a file if several clients at once still get blocked.
   */
  intervalMs?: number;
}
interface Answer { status: number; ok: boolean; cookies: string[]; text: string }
/** One request, sent in the session of the given token. A session that may be expired is not a block when it is refused. */
type SessionRequest = (token: string, mayBeExpired?: boolean) => Promise<Answer>;

/**
 * HTTP access to the site: tokens, guest session, errors. Knows nothing about products.
 *
 * The site shows programs a page of verification: it hands the visitor a cookie to send back, and the
 * answer to the API needs that cookie next to the token. The page is read and sent back as given — no
 * browser is forged and nothing is invented. A page without the cookie, or a refusal, is a block.
 */
export class EdostavkaApi {
  #guestToken: string | undefined;
  /** Probably an expired login. Searches skip it for a while, or each of them would cost one more request. */
  #refused: { token: string; until: number } | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #blockedUntil = 0;
  /** Shared with the login window, which has its own Api. */
  static #nextRequestAt = 0;
  #cache = new Map<string, { until: number; own: string | undefined; path: string; data: unknown }>();
  readonly #check: NonNullable<ApiOptions["check"]>;
  readonly #pause: NonNullable<ApiOptions["pause"]>;
  readonly #intervalMs: number;

  constructor(
    private readonly getToken: () => string | undefined = sessions.edostavka.read,
    private readonly fetchFn: typeof fetch = fetch,
    { pause = { read: readPause, save: savePause }, check = PASSED, intervalMs = 500 }: ApiOptions = {},
  ) {
    this.#pause = pause;
    this.#check = check;
    this.#intervalMs = intervalMs;
  }

  /** After a login the same search may give another store's prices. */
  clearCache() {
    // A new map, so that a request already on its way stores its answer in the old one.
    this.#cache = new Map();
    this.#refused = undefined;
  }

  /** Answers of one path that are still in the cache for the current login, oldest first. */
  cached<T>(path: string): T[] {
    const own = this.#ownToken(true);
    return [...this.#cache.values()].filter((a) => a.path === path && a.own === own && a.until > Date.now()).map((a) => a.data as T);
  }

  /** Searches are answered as for a visitor: nobody is signed in, or the saved login was just refused. */
  get asGuest(): boolean {
    const own = this.#ownToken(true);
    // Not limited in time: a guest answer may still come from the cache. The first answer to the login clears it.
    return !own || own === this.#refused?.token;
  }

  /** One request at a time, to stay gentle with the site. */
  call<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
    const run = this.#queue.then(() => this.#send(method, path, options));
    this.#queue = run.catch(() => {});
    return run as Promise<T>;
  }

  /**
   * One step of signing in, in a visitor's session of its own: a new one, or the one given.
   * The site ties the code to that session, and either signs it in or gives another one.
   */
  async signIn(path: string, body?: unknown, session?: string): Promise<string> {
    const token = session ?? (await this.#newGuestToken(undefined));
    const answer = await this.#ask(token, "POST", path, body, undefined);
    if (!answer.ok || answer.text) dataOf("edostavka", answer, messageOf);
    return tokenIn(answer.cookies) ?? token;
  }

  async #send(method: string, path: string, { body, guestAllowed, cache, signal }: CallOptions): Promise<unknown> {
    if (signal?.aborted) throw new NotAttempted();
    const own = this.#ownToken(guestAllowed);
    const answers = this.#cache;
    const key = JSON.stringify([own, method, path, body]);
    for (const [oldKey, { until }] of answers) if (until <= Date.now()) answers.delete(oldKey);
    const cached = cache && answers.get(key);
    if (cached) return cached.data;
    const data = await this.#request(own, method, path, { body, guestAllowed, signal });
    const isKept = typeof cache === "function" ? cache(data) : cache;
    if (isKept) answers.set(key, { until: Date.now() + CACHE_MS, own, path, data });
    return data;
  }

  /** With the saved login first, then for public data as a guest. */
  async #request(own: string | undefined, method: string, path: string, { body, guestAllowed, signal }: Omit<CallOptions, "cache">): Promise<unknown> {
    const request: SessionRequest = (token, mayBeExpired) => this.#ask(token, method, path, body, signal, mayBeExpired);

    const refusedLately = own === this.#refused?.token && Date.now() < (this.#refused?.until ?? 0);
    const answer = own && !(guestAllowed && refusedLately) ? await this.#requestSignedIn(own, request) : undefined;
    if (answer && !rejected(answer)) return dataOf("edostavka", answer, messageOf);
    if (guestAllowed) return dataOf("edostavka", await this.#requestAsGuest(request, signal), messageOf);

    // Expired login or a block? If the same data is still open to guests, it is the login.
    if (answer && isPage(answer)) await this.#request(undefined, "GET", "user/short-profile", { guestAllowed: true, signal });
    // Guests are let in and this session is not. A new login would meet the same check, so it is not asked for; nor is there a reason for a pause.
    if (answer && isCheck(answer)) throw new Blocked("edostavka");
    throw new LoginRequired("edostavka");
  }

  /** Remembers whether the login was refused. The caller decides what a refusal means. */
  async #requestSignedIn(own: string, request: SessionRequest): Promise<Answer> {
    // An old session, own or guest, may be refused with an HTML page too, so its refusal does not prove a block.
    const answer = await request(own, true);
    if (rejected(answer)) {
      this.#refused = { token: own, until: Date.now() + CACHE_MS };
      // The check stays: trying an old guest session before a new one would only cost more requests.
      if (isCheck(answer)) this.#guestToken = undefined;
    }
    // It works after all: drop what was found as a guest meanwhile.
    else if (this.#refused) this.clearCache();
    return answer;
  }

  async #requestAsGuest(request: SessionRequest, signal: AbortSignal | undefined): Promise<Answer> {
    const isOldSession = Boolean(this.#guestToken);
    this.#guestToken ??= await this.#newGuestToken(signal);
    let answer = await request(this.#guestToken, isOldSession);
    // The cached guest session may have expired: open a new one once.
    if (rejected(answer) && isOldSession) {
      this.#guestToken = await this.#newGuestToken(signal);
      answer = await request(this.#guestToken);
    }
    if (!rejected(answer)) return answer;
    this.#guestToken = undefined;
    // Even a new visitor is refused.
    throw this.#block();
  }

  /**
   * One request to the API. The check page is a way in, not a refusal: it is passed once and the request
   * repeated with its cookie. A check still standing after that is the site not letting programs in, and
   * it is a block. Only for a session that may be expired it is an answer: the caller tries another session.
   */
  async #ask(token: string, method: string, path: string, body: unknown, signal: AbortSignal | undefined, mayBeExpired = false): Promise<Answer> {
    const once = () => {
      const check = this.#check.until > Date.now() ? `; hg-security=${this.#check.value}` : "";
      return this.#fetch(`${EDOSTAVKA_SITE}/api/v2?path=${encodeURIComponent(path)}`, {
        method,
        headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: `apiToken=${token}${check}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, signal, mayBeExpired);
    };
    let answer = await once();
    if (!isCheck(answer)) return answer;
    await this.#passCheck(await this.#home(undefined, signal), signal, securityValue(answer.text));
    // The session may still turn out to be expired: the check said nothing about it.
    answer = await once();
    if (isCheck(answer) && !mayBeExpired) throw this.#block();
    return answer;
  }

  #ownToken(guest: boolean | undefined) {
    try {
      return this.getToken();
    } catch (e) {
      if (guest && e instanceof LoginRequired) return undefined;
      throw e;
    }
  }

  /** The same anonymous session any visitor gets from the home page. */
  async #newGuestToken(signal: AbortSignal | undefined): Promise<string> {
    const home = await this.#home(undefined, signal);
    const direct = tokenIn(home.headers.getSetCookie());
    // Every visitor gets a session here, unless the site shows a check or a refusal instead.
    if (direct) {
      await home.body?.cancel().catch(() => {});
      return direct;
    }
    const token = await this.#passCheck(home, signal);
    if (!token) throw this.#block();
    return token;
  }

  /**
   * Sends the check cookie back to the home page, which gives it in its body, and returns the session
   * from the answer's cookies, if there is a new one. The site does not show the check everywhere at the
   * same time: when the home page opens without it, the value `given` by the API's own check page is used.
   */
  async #passCheck(home: Response, signal: AbortSignal | undefined, given?: string): Promise<string | undefined> {
    let text = "";
    try {
      text = await textOf(home);
    } catch {
      // The body could not be read: the site is unreachable, which is not a block.
      if (!given) throw new Unreachable("edostavka");
    }
    const shown = securityValue(text);
    const value = shown ?? given;
    if (!value) throw this.#block();
    let token: string | undefined;
    if (shown) {
      const visitor = home.headers.getSetCookie().map((c) => c.split(";")[0] ?? "");
      const answered = await this.#home([...visitor, `hg-security=${shown}`].join("; "), signal);
      token = tokenIn(answered.headers.getSetCookie());
      await answered.body?.cancel().catch(() => {});
    }
    Object.assign(this.#check, { value, until: Date.now() + CHECK_MS });
    return token;
  }

  /** The home page: only its cookies and, for the check, its body matter. A refusal is a block, whatever comes with it. */
  async #home(cookie: string | undefined, signal: AbortSignal | undefined): Promise<Response> {
    await this.#pace(signal);
    let home: Response;
    try {
      home = await this.fetchFn(EDOSTAVKA_SITE, {
        headers: { ...(cookie ? { Cookie: cookie } : {}), "User-Agent": USER_AGENT },
        // The home page's cookies come with its answer; a redirect only leads to that answer.
        redirect: "follow",
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch (e) {
      throw unreachable("edostavka", e);
    }
    if (home.status === 200) return home;
    await home.body?.cancel().catch(() => {});
    throw home.status >= 500 ? new Unreachable("edostavka") : this.#block();
  }

  /** The pause, and the distance between the starts of requests, shared with the login window. */
  async #pace(signal: AbortSignal | undefined): Promise<void> {
    const until = Math.max(this.#blockedUntil, this.#pause.read());
    if (until > Date.now()) throw new Blocked("edostavka", until);
    const now = performance.now();
    const start = Math.max(now, EdostavkaApi.#nextRequestAt);
    EdostavkaApi.#nextRequestAt = start + this.#intervalMs;
    await sleep(start - now);
    // One call may need several requests, and the time may have ended between them.
    if (signal?.aborted) throw new NotAttempted();
  }

  async #fetch(url: string, init: RequestInit, signal: AbortSignal | undefined, mayBeExpired = false): Promise<Answer> {
    await this.#pace(signal);
    let answer: Answer;
    try {
      const res = await this.fetchFn(url, {
        ...init,
        // A redirect elsewhere would carry the login with it.
        redirect: "error",
        headers: { ...(init.headers as Record<string, string>), "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_MS),
      });
      answer = { status: res.status, ok: res.ok, cookies: res.headers.getSetCookie(), text: await textOf(res) };
    } catch (e) {
      throw unreachable("edostavka", e);
    }
    if (blocked(answer) && !(mayBeExpired && rejected(answer))) throw this.#block();
    return answer;
  }

  #block() {
    // Everybody is refused, so it was not about the login.
    this.#refused = undefined;
    this.#blockedUntil = Date.now() + PAUSE_MS;
    this.#pause.save(this.#blockedUntil);
    return new Blocked("edostavka", this.#blockedUntil);
  }
}

const tokenIn = (cookies: string[]) => cookies.find((c) => c.startsWith("apiToken="))?.slice("apiToken=".length).split(";")[0] || undefined;
const messageOf = (data: any) => Array.isArray(data) && data.map((x) => x?.message).filter(Boolean).join("; ");
/** This session is refused: by its status, or by a check that stays after it was passed. */
const rejected = (a: Answer) => a.status === 401 || a.status === 403 || isCheck(a);
const isPage = ({ text }: Answer) => text.trimStart().startsWith("<");
/** The cookie the verification page hands out, to be sent back. It is taken whole, up to the end of the cookie or of the string, or not at all: a template such as `${x}` is not a value. */
const securityValue = (text: string) => /hg-security=([\w!#%&()*+./:=?@[\]^|~-]+)(?=[;"'`\s])/.exec(text)?.[1];
/** A page instead of data is the site's check for programs. One that gives the cookie to send back can be passed. */
const isCheck = (a: Answer) => a.status === 200 && isPage(a) && securityValue(a.text) !== undefined;
const blocked = (a: Answer) => a.status === 429 || ((a.status === 200 || a.status === 403) && isPage(a) && !isCheck(a));
