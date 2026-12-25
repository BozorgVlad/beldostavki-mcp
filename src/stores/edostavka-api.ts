import { setTimeout as sleep } from "node:timers/promises";
import { Blocked, LoginRequired, NotAttempted, Unreachable } from "../errors.js";
import { PAUSE_MS, readPause, savePause } from "./edostavka-pause.js";
import { sessions } from "../session.js";
import { dataOf } from "./shared.js";
import { REQUEST_MS, textOf, USER_AGENT } from "./site-api.js";

export const EDOSTAVKA_SITE = "https://edostavka.by";
const CACHE_MS = 5 * 60_000;

interface CallOptions {
  body?: unknown;
  /** Works without a login: falls back to a guest session. */
  guest?: boolean;
  /** Repeats of the same request within a few minutes get the same answer. A function says whether an answer is worth keeping. */
  cache?: boolean | ((data: any) => boolean);
  /** Stops before the next request; a request already sent is never cut off. */
  signal?: AbortSignal | undefined;
}
interface ApiOptions {
  pause?: { read: () => number; save: (until: number) => void };
  /**
   * Time between the starts of two requests.
   * ponytail: counted per process; share it through a file if several clients at once still get blocked.
   */
  intervalMs?: number;
}
interface Answer { status: number; ok: boolean; cookies: string[]; text: string }

/** HTTP access to the site: tokens, guest session, errors. Knows nothing about products. */
export class EdostavkaApi {
  #guestToken: string | undefined;
  /** Probably an expired login. Searches skip it for a while, or each of them would cost one more request. */
  #refused: { token: string; until: number } | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #blockedUntil = 0;
  /** Shared with the login window, which has its own Api. */
  static #nextRequestAt = 0;
  #cache = new Map<string, { until: number; own: string | undefined; path: string; data: unknown }>();
  readonly #pause: NonNullable<ApiOptions["pause"]>;
  readonly #intervalMs: number;

  constructor(
    private readonly getToken: () => string | undefined = sessions.edostavka.read,
    private readonly fetchFn: typeof fetch = fetch,
    { pause = { read: readPause, save: savePause }, intervalMs = 500 }: ApiOptions = {},
  ) {
    this.#pause = pause;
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

  async #send(method: string, path: string, { body, guest, cache, signal }: CallOptions): Promise<unknown> {
    if (signal?.aborted) throw new NotAttempted();
    const own = this.#ownToken(guest);
    const answers = this.#cache;
    const key = JSON.stringify([own, method, path, body]);
    for (const [k, { until }] of answers) if (until <= Date.now()) answers.delete(k);
    const cached = cache && answers.get(key);
    if (cached) return cached.data;
    const data = await this.#request(own, method, path, { body, guest, signal });
    if (typeof cache === "function" ? cache(data) : cache) answers.set(key, { until: Date.now() + CACHE_MS, own, path, data });
    return data;
  }

  async #request(own: string | undefined, method: string, path: string, { body, guest, signal }: Omit<CallOptions, "cache">): Promise<unknown> {
    const request = (token: string, mayBeExpired = false) => this.#ask(token, method, path, body, signal, mayBeExpired);

    // An old session, own or guest, may be refused with an HTML page too, so its refusal does not prove a block.
    const skip = guest && own === this.#refused?.token && Date.now() < (this.#refused?.until ?? 0);
    let answer = own && !skip ? await request(own, true) : undefined;
    if (own && answer && rejected(answer)) this.#refused = { token: own, until: Date.now() + CACHE_MS };
    // It works after all: drop what was found as a guest meanwhile.
    else if (answer && this.#refused) this.clearCache();
    if (guest && (!answer || rejected(answer))) {
      const cached = this.#guestToken;
      answer = await request((this.#guestToken ??= await this.#newGuestToken(signal)), Boolean(cached));
      // The cached guest session may have expired: open a new one once.
      if (rejected(answer) && cached) answer = await request((this.#guestToken = await this.#newGuestToken(signal)));
      if (rejected(answer)) {
        this.#guestToken = undefined;
        // Even a new visitor is refused.
        throw this.#block();
      }
    }
    if (!answer || rejected(answer)) {
      // Expired login or a block? If the same data is still open to guests, it is the login.
      if (answer && isPage(answer)) await this.#request(undefined, "GET", "user/short-profile", { guest: true, signal });
      throw new LoginRequired("edostavka");
    }
    return dataOf("edostavka", answer, messageOf);
  }

  #ask(token: string, method: string, path: string, body: unknown, signal: AbortSignal | undefined, mayBeExpired = false) {
    return this.#fetch(`${EDOSTAVKA_SITE}/api/v2?path=${encodeURIComponent(path)}`, {
      method,
      headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: `apiToken=${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, signal, mayBeExpired);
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
    const { cookies, status } = await this.#fetch(EDOSTAVKA_SITE, undefined, signal);
    const token = tokenIn(cookies);
    // Every visitor gets a session here, unless the site shows a check or a refusal instead.
    if (!token && status < 500) throw this.#block();
    if (!token) throw new Unreachable("edostavka");
    return token;
  }

  /** Without `init` this is the home page: only its cookies matter, so its body is not read. */
  async #fetch(url: string, init: RequestInit | undefined, signal: AbortSignal | undefined, mayBeExpired = false): Promise<Answer> {
    const until = Math.max(this.#blockedUntil, this.#pause.read());
    if (until > Date.now()) throw new Blocked("edostavka", until);
    const now = performance.now();
    const start = Math.max(now, EdostavkaApi.#nextRequestAt);
    EdostavkaApi.#nextRequestAt = start + this.#intervalMs;
    await sleep(start - now);
    // One call may need several requests, and the time may have ended between them.
    if (signal?.aborted) throw new NotAttempted();
    let answer: Answer;
    try {
      const res = await this.fetchFn(url, {
        ...init,
        // A redirect elsewhere would carry the login with it. The home page has none.
        redirect: init ? "error" : "follow",
        headers: { ...(init?.headers as Record<string, string>), "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_MS),
      });
      if (!init) await res.body?.cancel();
      answer = { status: res.status, ok: res.ok, cookies: res.headers.getSetCookie(), text: init ? await textOf(res) : "" };
    } catch {
      throw new Unreachable("edostavka");
    }
    if (blocked(answer) && !(mayBeExpired && rejected(answer))) throw this.#block();
    return answer;
  }

  #block() {
    this.#blockedUntil = Date.now() + PAUSE_MS;
    this.#pause.save(this.#blockedUntil);
    return new Blocked("edostavka", this.#blockedUntil);
  }
}

const tokenIn = (cookies: string[]) => cookies.find((c) => c.startsWith("apiToken="))?.slice("apiToken=".length).split(";")[0] || undefined;
const messageOf = (data: any) => Array.isArray(data) && data.map((x) => x?.message).filter(Boolean).join("; ");
const rejected = ({ status }: Answer) => status === 401 || status === 403;
const isPage = ({ text }: Answer) => text.trimStart().startsWith("<");
/** A page instead of data is the site's check for programs. */
const blocked = (answer: Answer) => answer.status === 429 || ((answer.status === 200 || answer.status === 403) && isPage(answer));
