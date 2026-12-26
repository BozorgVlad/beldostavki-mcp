import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { EDOSTAVKA_SITE as SITE, EdostavkaApi } from "../stores/edostavka-api.js";
import { openBrowser } from "./browser.js";
import { edostavkaSms, smsLogin } from "./sms.js";
import { Edostavka, type AccountState } from "../stores/edostavka.js";
import { Blocked, ifSignedIn, ShopError, WindowClosed } from "../errors.js";
import { readPause } from "../stores/edostavka-pause.js";
import { saveLogin } from "../lock.js";
import { sessions } from "../session.js";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const PROFILE_PREFIX = "login-";

function removeProfile(path: string, maxRetries = 10) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries, retryDelay: 300 });
  } catch {
    // Windows may still hold a file; the next login tries again.
    console.error(`Could not remove the temporary profile ${path}`);
  }
}

/** Profiles left by a killed process. Younger ones may belong to a login that is still running. */
export function removeOldProfiles(maxRetries?: number) {
  if (!existsSync(sessions.edostavka.dir)) return;
  for (const name of readdirSync(sessions.edostavka.dir)) {
    const path = join(sessions.edostavka.dir, name);
    if (!name.startsWith(PROFILE_PREFIX)) continue;
    // Another server started at the same time may have removed it already.
    const born = statSync(path, { throwIfNoEntry: false })?.birthtimeMs;
    if (born !== undefined && Date.now() - born > 2 * LOGIN_TIMEOUT_MS) removeProfile(path, maxRetries);
  }
}

type Send = ReturnType<typeof openBrowser>["send"];
interface Cookie { name: string; value: string; domain: string }
/** A tab, a worker or another part of the browser. */
interface Target { type: string; targetId: string }

const accountState = (token: string) => new Edostavka(new EdostavkaApi(() => token)).accountState();

/** The saved token, if its account only lacks an address. */
async function tokenWithoutAddress(): Promise<string | undefined> {
  const token = sessions.edostavka.read();
  return token && (await accountState(token)) === "no_address" ? token : undefined;
}

/** Opens the site already signed in, so that only the address is left to fill in. */
async function openSignedIn(send: Send, token: string) {
  const { targetInfos: openedBefore } = await send<{ targetInfos: Target[] }>("Target.getTargets");
  const cookie = { name: "apiToken", value: token, url: `${SITE}/`, httpOnly: true, secure: true };
  await send("Storage.setCookies", { cookies: [cookie] });
  await send("Target.createTarget", { url: SITE });
  for (const { type, targetId } of openedBefore) {
    if (type === "page") await send("Target.closeTarget", { targetId });
  }
}

async function tokenInWindow(send: Send): Promise<string | undefined> {
  const { targetInfos } = await send<{ targetInfos: Target[] }>("Target.getTargets");
  if (!targetInfos.some(({ type }) => type === "page")) throw new WindowClosed();
  const { cookies } = await send<{ cookies: Cookie[] }>("Storage.getCookies");
  return cookies.find(({ name, domain }) => name === "apiToken" && /(^|\.)edostavka\.by$/.test(domain))?.value;
}

/**
 * Follows the window until the user has signed in and has a delivery address.
 * The login is saved as soon as it works, so closing the window later keeps it.
 * The window is looked at often, the site is asked only for a new token or once in `askMs`.
 */
export async function waitUntilReady(
  send: Send,
  signal: AbortSignal,
  {
    state: stateOf = accountState,
    save = (token: string): unknown => saveLogin("edostavka", token),
    pollMs = 2_000,
    askMs = 10_000,
    timeoutMs = LOGIN_TIMEOUT_MS,
  } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let token: string | undefined;
  let saved: string | undefined;
  let asked: { token: string; at: number } | undefined;
  let siteError = "";
  const missing = () =>
    saved
      ? "no delivery address was set. The login is saved, and everything except changing the cart works."
      : "nobody signed in.";

  /** True when there is an address too. */
  const saveIfSignedIn = async (current: string): Promise<boolean> => {
    asked = { token: current, at: Date.now() };
    let state: AccountState;
    try {
      state = await stateOf(current);
      siteError = "";
    } catch (e) {
      // Without the site there is no way to tell whether the login worked.
      if (e instanceof Blocked) throw e;
      // A short outage must not close the window while the user is typing.
      siteError = e instanceof Error ? ` Last error: ${e.message}` : "";
      return false;
    }
    if (state === "signed_out") return false;
    if (current !== saved) {
      saved = current;
      await save(current);
    }
    return state === "ready";
  };

  while (Date.now() < deadline) {
    await sleep(pollMs, undefined, { signal });
    try {
      token = await tokenInWindow(send);
    } catch (e) {
      if (!(e instanceof WindowClosed)) throw e;
      // The user may have finished since the site was last asked.
      if (token && (await saveIfSignedIn(token))) return;
      throw new ShopError(`The browser window was closed: ${missing()}`);
    }
    if (!token) continue;
    const askedRecently = asked?.token === token && Date.now() - asked.at < askMs;
    if (!askedRecently && (await saveIfSignedIn(token))) return;
  }
  throw new ShopError(`The login timed out: ${missing()}${siteError}`);
}

/**
 * The user signs in on our own page, as for the other stores. The site's window follows only when
 * the account has no address, or when the user would rather sign in there.
 * The saved login stays in use until another one works.
 */
export async function loginEdostavka(
  signal: AbortSignal,
  switching: boolean,
  onUrl: (url: string | undefined) => void,
  steps = {
    pause: readPause,
    tokenWithoutAddress,
    askPage: (stop: AbortSignal, show: (url: string) => void) => smsLogin(edostavkaSms(), stop, show),
    openWindow,
  },
): Promise<void> {
  const pausedUntil = steps.pause();
  if (pausedUntil > Date.now()) throw new Blocked("edostavka", pausedUntil);

  const savedToken = switching ? undefined : await ifSignedIn(steps.tokenWithoutAddress());
  if (savedToken) return steps.openWindow(signal, savedToken);

  const end = await steps.askPage(signal, onUrl);
  // The page is gone, so nobody should be sent there.
  onUrl(undefined);
  if (end === "window") return steps.openWindow(signal, undefined);

  const newToken = await steps.tokenWithoutAddress();
  if (newToken) await steps.openWindow(signal, newToken);
}

/**
 * The user signs in and sets the address by hand in a separate, temporary
 * browser profile; only the apiToken cookie is kept. The token is never printed.
 */
async function openWindow(signal: AbortSignal, known: string | undefined): Promise<void> {
  mkdirSync(sessions.edostavka.dir, { recursive: true, mode: 0o700 });
  removeOldProfiles();
  const profile = mkdtempSync(join(sessions.edostavka.dir, PROFILE_PREFIX));
  let browser: ReturnType<typeof openBrowser> | undefined;
  try {
    browser = openBrowser(profile, [known ? "about:blank" : `${SITE}/login`]);
    if (known) await openSignedIn(browser.send, known);
    await waitUntilReady(browser.send, signal);
  } finally {
    await browser?.close();
    removeProfile(profile);
  }
}
