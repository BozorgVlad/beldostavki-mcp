import { setTimeout as sleep } from "node:timers/promises";
import { Blocked } from "../errors.js";

/** How long a login that ended between two calls is still reported to the next one. */
const NEWS_MS = 2 * 60_000;

/** Lets short tool calls follow one long login. */
export class LoginAttempt {
  #running: Promise<unknown> | undefined;
  #failure: unknown;
  /** Until when a success is news that no call has heard yet. */
  #newsUntil = 0;
  /** The page of the running login, when it has one. */
  url: string | undefined;

  constructor(
    private readonly run: (onUrl: (url: string | undefined) => void, switching: boolean) => Promise<"window" | undefined | void>,
    // Some clients give up on a tool call after 60 seconds.
    private readonly waitMs = 30_000,
    private readonly newsMs = NEWS_MS,
  ) {}

  get active() {
    return Boolean(this.#running || this.#failure || Date.now() < this.#newsUntil);
  }

  /**
   * "saved" means that a login from before still works, so nothing was opened. "joined" means that a switch was asked
   * for, but what ended is a login that had started before this call: it may be another account than the wanted one.
   */
  async signIn(signedIn: () => Promise<boolean>, switching: boolean): Promise<"saved" | "new" | "joined" | "waiting"> {
    // Asked twice, because a switch may start while the site answers.
    if (!switching && !this.active && (await signedIn()) && !this.active) return "saved";
    const before = this.active;
    if (!(await this.wait(switching))) return "waiting";
    return switching && before ? "joined" : "new";
  }

  /** Starts a login or joins the current one. False means it is still going on. */
  async wait(switching = false): Promise<boolean> {
    // A failure nobody has seen is reported before a new window opens.
    let failure = this.#failure;
    const pauseIsOver = failure instanceof Blocked && (failure.until ?? 0) <= Date.now();
    if (pauseIsOver) failure = this.#failure = undefined;
    // So is a success: a switch is asked again with the same words, and must not open one more window.
    const succeeded = Date.now() < this.#newsUntil;
    if (!failure && !succeeded) {
      this.#running ??= this.#start(switching);
      const finished = this.#running.then((error) => ({ error }));
      const result = await Promise.race([finished, sleep(this.waitMs, undefined, { ref: false })]);
      if (!result) return false;
      failure = result.error;
    }
    this.#failure = undefined;
    this.#newsUntil = 0;
    if (failure) throw failure;
    return true;
  }

  /** The promise carries the failure, so every waiting call learns about it. */
  #start(switching: boolean): Promise<unknown> {
    const succeed = () => {
      this.#newsUntil = Date.now() + this.newsMs;
    };
    const fail = (e: unknown) => (this.#failure = e);
    return this.run((url) => (this.url = url), switching)
      .then(succeed, fail)
      .finally(() => (this.#running = this.url = undefined));
  }
}
