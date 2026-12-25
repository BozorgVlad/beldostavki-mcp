import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { browserPaths, openBrowser } from "../src/login/browser.js";
import { Blocked, Unreachable, WindowClosed } from "../src/errors.js";
import type { AccountState } from "../src/stores/edostavka.js";
import { LoginAttempt } from "../src/login/attempt.js";
import { loginEdostavka, waitUntilReady } from "../src/login/edostavka.js";

// LoginAttempt never keeps the process alive by itself; here nothing else does.
const keepAlive = setInterval(() => {}, 1_000);
after(() => clearInterval(keepAlive));

test("repeated calls join one login instead of opening more windows", async () => {
  let opened = 0;
  let finish = () => {};
  const attempt = new LoginAttempt(() => (opened++, new Promise((resolve) => (finish = resolve))), 20);
  assert.deepEqual(await Promise.all([attempt.wait(), attempt.wait()]), [false, false]);
  assert.equal(attempt.active, true);
  finish();
  assert.equal(await attempt.wait(), true);
  assert.equal(opened, 1);
  assert.equal(attempt.active, false);
});

test("a switch that ended between calls is reported and opens no second window", async () => {
  const opened: boolean[] = [];
  let finish = () => {};
  const attempt = new LoginAttempt((_, switching) => (opened.push(switching), new Promise((resolve) => (finish = resolve))), 20, 200);
  assert.equal(await attempt.wait(true), false);
  finish();
  await new Promise(setImmediate);
  assert.equal(attempt.active, true);
  assert.equal(await attempt.wait(true), true);
  assert.deepEqual(opened, [true]);
  // Heard once, so the next switch is a new one.
  assert.equal(await attempt.wait(true), false);
  finish();
  await new Promise((r) => setTimeout(r, 250));
  // Nobody asked for a long time: this is no longer news.
  assert.equal(attempt.active, false);
  assert.equal(await attempt.wait(true), false);
  assert.equal(opened.length, 3);
});

test("a saved login is enough, unless the user wants another account", async () => {
  const opened: boolean[] = [];
  const attempt = new LoginAttempt(async (_, switching) => void opened.push(switching), 20);
  const signIn = (saved: boolean, switching: boolean) => attempt.signIn(async () => saved, switching);
  assert.deepEqual([await signIn(true, false), opened.length], ["saved", 0]);
  assert.deepEqual([await signIn(true, true), await signIn(false, false)], ["new", "new"]);
  assert.deepEqual(opened, [true, false]);
  // A switch that hears about an earlier login says so, and the next one opens a window of its own.
  const windows: boolean[] = [];
  const mixed = new LoginAttempt(async (_, switching) => { windows.push(switching); await sleep(60); }, 20);
  assert.equal(await mixed.signIn(async () => false, false), "waiting");
  await sleep(80);
  assert.equal(await mixed.signIn(async () => true, true), "joined");
  assert.equal(await mixed.signIn(async () => true, true), "waiting");
  await sleep(80);
  assert.equal(await mixed.signIn(async () => true, true), "joined");
  assert.deepEqual(windows, [false, true]);
  // A switch that starts while the site is asked about the old login is not overlooked.
  const late = new LoginAttempt(() => new Promise(() => {}), 20);
  assert.equal(await late.signIn(async () => (void late.signIn(async () => true, true), true), false), "waiting");
  // While a switch is going on, a call without the word joins it, though the old login still works.
  const slow = new LoginAttempt(() => new Promise(() => {}), 20);
  assert.deepEqual([await slow.signIn(async () => true, true), await slow.signIn(async () => true, false)], ["waiting", "waiting"]);
});

test("a login that failed between calls is reported before a new window opens", async () => {
  let opened = 0;
  let fail = (_: Error) => {};
  const attempt = new LoginAttempt(() => (opened++, new Promise((_, reject) => (fail = reject))), 20);
  assert.equal(await attempt.wait(), false);
  fail(new Error("closed"));
  await new Promise(setImmediate);
  await assert.rejects(attempt.wait(), /closed/);
  assert.equal(opened, 1);
  assert.equal(await attempt.wait(), false);
  assert.equal(opened, 2);
});

test("an old block does not fail a login started after the pause", async () => {
  let opened = 0;
  let fail = (_: Error) => {};
  const attempt = new LoginAttempt(() => (opened++, opened === 1 ? new Promise((_, reject) => (fail = reject)) : Promise.resolve()), 20);
  assert.equal(await attempt.wait(), false);
  fail(new Blocked("edostavka", Date.now() - 1));
  await new Promise(setImmediate);
  assert.equal(await attempt.wait(), true);
  assert.equal(opened, 2);
});

test("a failed login is reported to every waiting call", async () => {
  const attempt = new LoginAttempt(async () => {
    throw new Error("closed");
  });
  const results = await Promise.allSettled([attempt.wait(), attempt.wait()]);
  assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected"]);
  assert.equal(attempt.active, false);
});

/** A window where every poll sees the next step; after the last one the user closes it. */
function fakeWindow(steps: (AccountState | "offline" | "blocked")[], { token = "member", askMs = 0 } = {}) {
  const saved: string[] = [];
  let asked = 0;
  let step = -1;
  const send = async (method: string): Promise<any> => {
    if (method === "Target.getTargets") {
      if (++step >= steps.length) throw new WindowClosed();
      return { targetInfos: [{ type: "page" }] };
    }
    return { cookies: [{ name: "apiToken", value: "stranger", domain: "example.com" }, { name: "apiToken", value: token, domain: "edostavka.by" }] };
  };
  const state = async (): Promise<AccountState> => {
    asked++;
    const now = steps[Math.min(step, steps.length - 1)]!;
    if (now === "offline") throw new Unreachable("edostavka");
    if (now === "blocked") throw new Blocked("edostavka", Date.now());
    return now;
  };
  const done = waitUntilReady(send, new AbortController().signal, { state, save: (t) => void saved.push(t), pollMs: 1, askMs });
  return { done, saved, polls: () => step + 1, asked: () => asked };
}

test("the window stays open until there is a login and an address", async () => {
  const { done, saved, polls } = fakeWindow(["signed_out", "no_address", "offline", "no_address", "ready", "ready"]);
  await done;
  assert.equal(polls(), 5);
  assert.deepEqual(saved, ["member"]);
});

test("a window closed before the address keeps the login", async () => {
  const { done, saved } = fakeWindow(["signed_out", "no_address"]);
  await assert.rejects(done, /no delivery address was set\. The login is saved/);
  assert.deepEqual(saved, ["member"]);
});

test("a blocked site ends the login instead of polling for ten minutes", async () => {
  const { done, polls } = fakeWindow(["signed_out", "blocked", "ready"]);
  await assert.rejects(done, Blocked);
  assert.equal(polls(), 2);
});

test("the site is not asked on every look at the window", async () => {
  const { done, asked } = fakeWindow(["signed_out", "signed_out", "signed_out", "signed_out"], { askMs: 60_000 });
  await assert.rejects(done, /nobody signed in/);
  // Once at the start and once more after the window was closed.
  assert.equal(asked(), 2);
});

test("a login made just before the window was closed is kept", async () => {
  const { done, saved } = fakeWindow(["signed_out", "ready"], { askMs: 60_000 });
  await done;
  assert.deepEqual(saved, ["member"]);
});

test("a window closed before the login saves nothing", async () => {
  const { done, saved } = fakeWindow(["signed_out"]);
  await assert.rejects(done, /nobody signed in/);
  assert.deepEqual(saved, []);
});

/** What a login opens, when the account has or lacks an address before and after the page. */
async function steps(lacksAddress: (string | undefined)[], { switching = false, end = undefined as "window" | undefined } = {}) {
  const done: string[] = [];
  let url: string | undefined;
  await loginEdostavka(new AbortController().signal, switching, (u) => (url = u), {
    pause: () => 0,
    tokenWithoutAddress: async () => lacksAddress.shift(),
    askPage: async (_, onUrl) => { onUrl("http://page"); done.push("page"); return end; },
    openWindow: async (_, token) => void done.push(`window ${token ?? "signed out"}, page ${url ?? "closed"}`),
  });
  return done;
}

test("Edostavka: the window opens only for an address, or when the user asks for it", async () => {
  assert.deepEqual(await steps([undefined, undefined]), ["page"]);
  assert.deepEqual(await steps([undefined, "new"]), ["page", "window new, page closed"]);
  assert.deepEqual(await steps(["old"]), ["window old, page closed"]);
  // Another account is wanted, so the old one is not asked about.
  assert.deepEqual(await steps(["new"], { switching: true }), ["page", "window new, page closed"]);
  assert.deepEqual(await steps([undefined], { end: "window" }), ["page", "window signed out, page closed"]);
});

test("Edostavka: nothing opens during the pause", async () => {
  const never = async () => assert.fail();
  await assert.rejects(loginEdostavka(new AbortController().signal, false, () => {}, { pause: () => Date.now() + 1_000, tokenWithoutAddress: never, askPage: never, openWindow: never }), Blocked);
});

test("Chrome is looked for before Edge on every system", () => {
  const plain = (paths: string[]) => paths.map((p) => p.replaceAll("\\", "/"));
  assert.deepEqual(plain(browserPaths("win32", { PROGRAMFILES: "C:/P", LOCALAPPDATA: "C:/L" })), ["C:/P/Google/Chrome/Application/chrome.exe", "C:/L/Google/Chrome/Application/chrome.exe", "C:/P/Microsoft/Edge/Application/msedge.exe", "C:/L/Microsoft/Edge/Application/msedge.exe"]);
  assert.equal(plain(browserPaths("darwin"))[0], "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.equal(plain(browserPaths("linux"))[0], "/usr/bin/google-chrome");
});

test("a browser that cannot start is not reported as a closed window", async () => {
  const dir = mkdtempSync(join(tmpdir(), "edostavka-test-"));
  const previous = process.env.CHROME_PATH;
  process.env.CHROME_PATH = dir; // exists, but is not a program
  try {
    await assert.rejects(async () => {
      const browser = openBrowser(dir, []);
      try {
        await browser.send("Target.getTargets");
      } finally {
        await browser.close();
      }
    }, /Could not start the browser/);
  } finally {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
    rmSync(dir, { recursive: true });
  }
});
