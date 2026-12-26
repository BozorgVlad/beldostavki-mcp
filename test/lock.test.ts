import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { Busy, NotAttempted, ShopError } from "../src/errors.js";
import { saveLogin, withLock } from "../src/lock.js";

// Never the name of a real store: a client may be using it now.
const name = `test-${process.pid}`;
// Lock files of macOS go to a folder of the test. Child processes inherit it.
const home = mkdtempSync(join(tmpdir(), "lock-test-"));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("changes of one store run one after another, those of another store do not wait", async () => {
  const log: string[] = [];
  const work = (id: string) => async () => {
    log.push(`${id} starts`);
    await sleep(30);
    log.push(`${id} ends`);
  };
  await Promise.all([withLock("green", work("a"), { name }), withLock("green", work("b"), { name }), withLock("gippo", work("c"), { name: `${name}-other` })]);
  assert.deepEqual(log.filter((x) => !x.startsWith("c")), ["a starts", "a ends", "b starts", "b ends"]);
  assert.equal(log[1], "c starts");
});

test("a failure frees the lock, a long wait ends with busy, a cancelled one at once", async () => {
  await assert.rejects(withLock("green", async () => { throw new Error("oops"); }, { name }), /oops/);
  let free = () => {};
  const until = new Promise<void>((resolve) => (free = resolve));
  const holding = withLock("green", () => until, { name });
  await assert.rejects(withLock("green", async () => {}, { name, waitMs: 0 }), (e: Busy) => e instanceof Busy && e.status === "busy" && /nothing was changed/i.test(e.message));
  await assert.rejects(withLock("green", async () => {}, { name, signal: AbortSignal.abort() }), NotAttempted);
  free();
  await holding;
  assert.equal(await withLock("green", async () => "done", { name, waitMs: 0 }), "done");
});

test("a login nobody waits for any more is not saved", async () => {
  const saved: string[] = [];
  await saveLogin("green", "a", () => false, { name, save: (login) => void saved.push(login) });
  await saveLogin("green", "b", () => true, { name, save: (login) => void saved.push(login) });
  assert.deepEqual(saved, ["b"]);
});

test("another process waits too, and the lock of a killed one is free", { timeout: 20_000 }, async () => {
  const lock = pathToFileURL(join(import.meta.dirname, "../src/lock.js")).href;
  const other = spawn(process.execPath, ["--input-type=module", "-e", `import { withLock } from ${JSON.stringify(lock)}; await withLock("green", () => new Promise(() => { console.log("held"); setInterval(() => {}, 1000); }), { name: "${name}" });`], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await once(other.stdout, "data");
    await assert.rejects(withLock("green", async () => {}, { name, waitMs: 200 }), Busy);
    const waiting = withLock("green", async () => "mine", { name });
    other.kill();
    assert.equal(await waiting, "mine");
  } finally {
    other.kill();
  }
});

test("a lock file that cannot be opened stops the change and is named", { skip: process.platform !== "darwin" }, async () => {
  mkdirSync(join(home, ".beldostavki-mcp", `${name}-broken.lock`), { recursive: true });
  let ran = false;
  await assert.rejects(
    withLock("green", async () => void (ran = true), { name: `${name}-broken` }),
    (e: ShopError) => e instanceof ShopError && e.message.includes(`${name}-broken.lock`) && /nothing was changed/i.test(e.message),
  );
  assert.equal(ran, false);
});
