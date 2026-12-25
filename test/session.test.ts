import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoginRequired } from "../src/errors.js";
import { PAUSE_MS, readPause, savePause } from "../src/stores/edostavka-pause.js";
import { createSession, sessions, VALID } from "../src/session.js";

const inFolder = (work: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "session-test-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("logins of the old servers are reused", () => {
  assert.equal(sessions.edostavka.file, join(homedir(), ".edostavka-mcp", "token"));
  assert.equal(sessions.gippo.file, join(homedir(), ".gippo-market-mcp", "token"));
  assert.equal(sessions.green.file, join(homedir(), ".greendostavka-mcp", "session"));
});

test("a login that could not be saved does not stay behind", () => inFolder((dir) => {
  // A folder with something in it cannot be replaced, like a file that another program holds open.
  mkdirSync(join(dir, "token", "x"), { recursive: true });
  assert.throws(() => createSession("gippo", join(dir, "token")).save("1|abc"));
  assert.deepEqual(readdirSync(dir), ["token"]);
}));

test("a login file is replaced whole, and a damaged one asks to sign in", () => inFolder((dir) => {
  const session = createSession("gippo", join(dir, "sub", "token"));
  assert.equal(session.read(), undefined);
  session.save("1|abc");
  session.save("2|def");
  assert.equal(session.read(), "2|def");
  assert.deepEqual(readdirSync(join(dir, "sub")), ["token"]);
  writeFileSync(session.file, "bad\r\nX-Header: 1");
  assert.throws(() => session.read(), LoginRequired);
  assert.throws(() => session.save("bad value"), /unknown format/);
}));

test("each store accepts only its own format", () => {
  assert.ok(VALID.green.test("Authorization=a.b-c"));
  assert.ok(!VALID.green.test("abc"));
  assert.ok(!VALID.edostavka.test("a=b"));
  for (const valid of Object.values(VALID)) assert.ok(!valid.test("a\nb"));
});

test("the pause is kept in a file, and a damaged or distant one is ignored", () => inFolder((dir) => {
  const file = join(dir, "blocked-until");
  assert.equal(readPause(file), 0);
  const until = Date.now() + 1000;
  savePause(until, file);
  assert.equal(readPause(file), until);
  writeFileSync(file, "soon");
  assert.equal(readPause(file), 0);
  savePause(Date.now() + 2 * PAUSE_MS, file);
  assert.equal(readPause(file), 0);
}));
