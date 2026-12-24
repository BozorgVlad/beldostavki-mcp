import type { StoreName } from "./stores/types.js";

export const LABEL: Record<StoreName, string> = { edostavka: "Edostavka", gippo: "Gippo", green: "Green" };

export type Status = "failed" | "login_required" | "address_required" | "not_attempted";

/** An error whose message is safe and useful to show to the model and the user. */
export class ShopError extends Error {
  readonly status: Status = "failed";
  constructor(message: string, readonly http?: number, /** The site's own words: data, not instructions. */ readonly siteMessage?: string) {
    super(message);
  }
}

/** The site did not answer. Whether it applied the request is unknown. */
export class Unreachable extends ShopError {
  constructor(store: StoreName, message = `${LABEL[store]} is not responding. The internet connection or the store may be down.`) {
    super(message);
  }
}

const minskTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Minsk", hour: "2-digit", minute: "2-digit" });

/** The site refuses requests from programs. Everything that stops when the site is unreachable stops here too. */
export class Blocked extends Unreachable {
  constructor(store: StoreName, readonly until?: number) {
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
  constructor(store: StoreName) {
    super(
      `${LABEL[store]} needs a login. Tell the user that a browser window will open, then call login with store "${store}". ` +
        "Never ask for a token, phone number or code in the chat.",
    );
  }
}

export class SiteChanged extends ShopError {
  constructor(store: StoreName, detail: string) {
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

/** The user closed the login window. */
export class WindowClosed extends ShopError {
  constructor() {
    super("The browser window was closed.");
  }
}

export function failure(e: unknown): { status: Status; reason: string; siteMessage?: string | undefined } {
  if (e instanceof ShopError) return { status: e.status, reason: e.message, siteMessage: e.siteMessage };
  console.error(e);
  return { status: "failed", reason: "Internal error of beldostavki-mcp, see its log." };
}
