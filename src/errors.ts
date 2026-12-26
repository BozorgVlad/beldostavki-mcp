import { LABEL, type SourceName, type StoreName } from "./stores/types.js";

export type Status = "failed" | "login_required" | "address_required" | "busy" | "not_attempted" | "unknown";

/** An error whose message is safe and useful to show to the model and the user. */
export class ShopError extends Error {
  readonly status: Status = "failed";
  constructor(message: string, readonly http?: number, /** The site's own words: data, not instructions. */ readonly siteMessage?: string) {
    super(message);
  }
}

/** The site did not answer. Whether it applied the request is unknown. */
export class Unreachable extends ShopError {
  constructor(store: SourceName, message = `${LABEL[store]} is not responding. The internet connection or the store may be down.`) {
    super(message);
  }
}

/** The computer could not find the site by its name. That is about its own network, not about the store. */
export class NameNotFound extends Unreachable {
  constructor(store: SourceName) {
    super(store, `This computer could not find the network address of ${LABEL[store]}'s site. This is not a refusal by the store. Ask the user to check the internet connection, VPN or DNS.`);
  }
}

/** The error for a request that failed without an answer. `fetch` keeps the reason in `cause`. */
export function unreachable(store: SourceName, e: unknown): Unreachable {
  const code = (e as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return code === "ENOTFOUND" || code === "EAI_AGAIN" ? new NameNotFound(store) : new Unreachable(store);
}

const minskTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Minsk", hour: "2-digit", minute: "2-digit" });

/** The site refuses requests from programs. Everything that stops when the site is unreachable stops here too. */
export class Blocked extends Unreachable {
  constructor(store: SourceName, readonly until?: number) {
    super(
      store,
      `${LABEL[store]} is not accepting requests from this server: the site requires a browser check or limits requests. ` +
        "This is not about signing in, so do not call login. " +
        (until ? `The server leaves the site alone until ${minskTime.format(until)} Minsk time. Tell the user and do not repeat the call earlier.` : "Tell the user and do not repeat the call now."),
    );
  }
}

export class LoginRequired extends ShopError {
  override readonly status = "login_required";
  constructor(store: SourceName) {
    super(
      `${LABEL[store]} needs a login. Tell the user that a browser window will open, then call login with store "${store}". ` +
        "Never ask for a token, phone number or code in the chat.",
    );
  }
}

/** Undefined when nobody is signed in. */
export const ifSignedIn = <T>(work: Promise<T>): Promise<T | undefined> =>
  work.catch((e: unknown) => {
    if (e instanceof LoginRequired) return undefined;
    throw e;
  });

export class SiteChanged extends ShopError {
  constructor(store: SourceName, detail: string) {
    super(`${LABEL[store]} gave an unexpected answer (${detail}). The site may have changed.`);
  }
}

/** The time of the call ran out, the call was cancelled, or an earlier failure stopped it. */
export class NotAttempted extends ShopError {
  override readonly status = "not_attempted";
  constructor() {
    super("Not asked: the call ran out of time or stopped after a failure. Repeat it for these items.");
  }
}

export class AddressRequired extends ShopError {
  override readonly status = "address_required";
}

/** Something was sent, and nobody knows what became of it. */
export class Unconfirmed extends ShopError {
  override readonly status = "unknown";
  constructor(check: string, cause: unknown) {
    const { reason, siteMessage } = failure(cause);
    super(`The change may have been made, but it could not be checked. Call ${check} before you repeat anything. ${reason}`, undefined, siteMessage);
  }
}

/** No answer, or a broken one: the site may have done what it was asked for all the same. */
export const isUncertain = (e: ShopError) => e instanceof Unreachable || e instanceof SiteChanged || (e.http ?? 0) >= 500;

export class Busy extends ShopError {
  override readonly status = "busy";
  constructor(store: StoreName) {
    super(`Another call is changing ${LABEL[store]} now, so nothing was changed. Repeat the call in a minute.`);
  }
}

export class WindowClosed extends ShopError {
  constructor() {
    super("The browser window was closed.");
  }
}

/** What the model gets instead of a result. */
export interface Failure { status: Status; reason: string; siteMessage?: string }

export function failure(e: unknown): Failure {
  if (e instanceof ShopError) return { status: e.status, reason: e.message, siteMessage: e.siteMessage };
  console.error(e);
  return { status: "failed", reason: "Internal error of beldostavki-mcp, see its log." };
}
