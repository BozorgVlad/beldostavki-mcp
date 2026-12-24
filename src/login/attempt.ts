import { setTimeout as sleep } from "node:timers/promises";
import { Blocked } from "../errors.js";

/** Lets short tool calls follow one long login. */
export class LoginAttempt {
  #running: Promise<unknown> | undefined;
  #failure: unknown;
  /** The page of the running login, when it has one. */
  url: string | undefined;

  constructor(
    private readonly run: (onUrl: (url: string) => void) => Promise<void>,
    // Some clients give up on a tool call after 60 seconds.
    private readonly waitMs = 30_000,
  ) {}

  get active() {
    return Boolean(this.#running || this.#failure);
  }

  /** Starts a login or joins the current one. False means it is still going on. */
  async wait(): Promise<boolean> {
    // A failure nobody has seen is reported before a new window opens.
    let failure = this.#failure;
    if (failure instanceof Blocked && (failure.until ?? 0) <= Date.now()) failure = this.#failure = undefined;
    if (!failure) {
      // The promise carries the failure, so every waiting call learns about it.
      this.#running ??= this.run((url) => (this.url = url))
        .then(() => undefined, (e: unknown) => (this.#failure = e))
        .finally(() => (this.#running = this.url = undefined));
      const finished = this.#running.then((error) => ({ error }));
      const result = await Promise.race([finished, sleep(this.waitMs, undefined, { ref: false })]);
      if (!result) return false;
      failure = result.error;
    }
    this.#failure = undefined;
    if (failure) throw failure;
    return true;
  }
}
