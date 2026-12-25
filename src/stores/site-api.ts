import { Blocked, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
import { sessions } from "../session.js";
import { clean } from "./shared.js";
import { LABEL, type StoreName } from "./types.js";

export const USER_AGENT = "grocery-mcp/0.1 (unofficial)";
export const REQUEST_MS = 10_000;
/** Requests to one site at the same time, as a browser that opens a page does. */
export const AT_ONCE = 3;

/** A search is about 1 MB at most. More is a broken or hostile answer, and a small compressed one can unpack to gigabytes. */
export const MAX_ANSWER = 10_000_000;
export async function textOf(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_ANSWER) throw new Error("The answer is too large.");
    parts.push(part);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

export interface Site {
  store: StoreName;
  /** The only origin that may get the login. */
  base: string;
  headers: Record<string, string>;
  /** Puts the saved login into a header. */
  auth(session: string): Record<string, string>;
  /** The site's own words in an error answer. */
  message(data: any): unknown;
}

export interface CallOptions {
  query?: Record<string, string | number | boolean | number[] | undefined>;
  body?: unknown;
  /** Public data: sent without the login, so a stale one cannot break it. */
  guest?: boolean;
  /** Stops before the next request; a request already sent is never cut off. */
  signal?: AbortSignal | undefined;
}

/** HTTP access to Gippo and Green: login, errors. Knows nothing about products. */
export class SiteApi {
  readonly #lanes: Promise<unknown>[] = Array(AT_ONCE).fill(Promise.resolve());
  #calls = 0;

  constructor(
    private readonly site: Site,
    private readonly getSession: () => string | undefined = sessions[site.store].read,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Never more than `AT_ONCE` requests together, whatever the callers do, to stay gentle with the site. */
  call<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
    const lane = this.#calls++ % AT_ONCE;
    const run = this.#lanes[lane]!.then(() => this.#send(method, path, options));
    this.#lanes[lane] = run.catch(() => {});
    return run as Promise<T>;
  }

  async #send(method: string, path: string, { query = {}, body, guest, signal }: CallOptions): Promise<unknown> {
    if (signal?.aborted) throw new NotAttempted();
    const { store, base, headers, auth } = this.site;
    // An absolute `path` goes to another host, which must never get the login.
    const url = new URL(path, base);
    if (!guest && url.origin !== new URL(base).origin) throw new Error(`login for ${url.origin}`);
    const session = guest ? undefined : this.getSession();
    if (!guest && !session) throw new LoginRequired(store);
    for (const [k, v] of Object.entries(query)) {
      if (Array.isArray(v)) for (const x of v) url.searchParams.append(`${k}[]`, String(x));
      else if (v !== undefined) url.searchParams.set(k, String(v));
    }

    let res: Response;
    let text: string;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          ...headers,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(session ? auth(session) : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // A redirect elsewhere would carry the login with it.
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_MS),
      });
      text = await textOf(res);
    } catch {
      throw new Unreachable(store);
    }
    // The body comes before the status: a page instead of data is a check for programs, not a lost login.
    if (text.trimStart().startsWith("<")) throw res.status >= 500 ? new Unreachable(store) : new Blocked(store);
    // A guest has no login to refuse, so a 403 is about the program.
    if (res.status === 429 || (res.status === 403 && guest)) throw new Blocked(store);
    if (res.status === 401 && !guest) throw new LoginRequired(store);
    // Some writes answer with an empty body.
    if (res.ok && !text) return undefined;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      if (res.status >= 500) throw new Unreachable(store);
      throw new SiteChanged(store, `HTTP ${res.status}`);
    }
    if (res.ok) return data;
    throw new ShopError(`${LABEL[store]} refused the request: HTTP ${res.status}.`, res.status, clean(this.site.message(data), 300));
  }
}
