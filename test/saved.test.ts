import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import type { Cart } from "../src/stores/types.js";

const dir = mkdtempSync(join(tmpdir(), "beldostavki-saved-"));
after(() => rmSync(dir, { recursive: true, force: true }));
// The logins of the user are not for tests. Set before the import, which fixes their places.
process.env.HOME = process.env.USERPROFILE = dir;
const { ShopError } = await import("../src/errors.js");
const { createPreferences, editRules, MAX_RULES } = await import("../src/preferences.js");
const { sessions } = await import("../src/session.js");
const { createSnapshots } = await import("../src/snapshots.js");
const cart = (quantity: number | undefined, extra: Partial<Cart> = {}): Cart => ({ items: [{ id: "1", name: "Соль", quantity }], cartUrl: "", ...extra });

test("preferences survive a restart, and a damaged file gives what is sound in it", () => {
  const file = join(dir, "new", "preferences.json");
  const substitute = { store: "gippo", id: "a", take: "green", takeId: "1", times: 2.5 } as const;
  assert.deepEqual(createPreferences(file).read(), { rules: [], substitutes: [] });
  createPreferences(file).change((saved) => ({ rules: [...saved.rules, "без сахара"], substitutes: [substitute] }));
  assert.deepEqual(createPreferences(file).read(), { rules: ["без сахара"], substitutes: [substitute] });
  writeFileSync(file, JSON.stringify({ rules: [5, "ок"], substitutes: [null, { ...substitute, take: "other" }, { ...substitute, times: 0 }, substitute] }));
  assert.deepEqual(createPreferences(file).read(), { rules: ["ок"], substitutes: [substitute] });
  // Some editors on Windows put a mark before the text.
  writeFileSync(file, '\uFEFF{"rules":["ок"]}');
  assert.deepEqual(createPreferences(file).change((saved) => saved), { rules: ["ок"], substitutes: [] });
});

test("a file that cannot be read is not written over", () => {
  const log = mock.method(console, "error", () => {});
  // A folder in place of the file stands for a locked file.
  const locked = createPreferences(dir);
  assert.deepEqual(locked.read(), { rules: [], substitutes: [] });
  assert.throws(() => locked.change((saved) => saved));
  log.mock.restore();
});

test("rules are added once and removed only by their text", () => {
  assert.deepEqual(editRules(["a b"], ["c d", "a b"], []), ["a b", "c d"]);
  assert.deepEqual(editRules(["a b", "c d"], [], ["a b"]), ["c d"]);
  assert.throws(() => editRules(["a b"], [], ["a"]), /exactly as in the list: a b/);
  assert.throws(() => editRules(Array.from({ length: MAX_RULES }, (_, i) => `rule ${i}`), ["one more"], []), /30 rules at most/);
});

test("the last carts of each store are kept, and only for the same login", () => {
  let login = "one";
  const snapshots = createSnapshots(join(dir, "carts"), () => login);
  let now = Date.parse("2026-12-25T10:00:00Z");
  const clock = mock.method(Date, "now", () => (now += 1));
  assert.deepEqual(snapshots.read("green"), []);
  const id = snapshots.save("green", cart(2, { goodsTotal: 3, unavailable: [{ id: "9", name: "Чай" }] }));
  const [saved] = snapshots.read("green");
  assert.match(saved!.time, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.deepEqual({ ...saved, time: "" }, { id, time: "", goodsTotal: 3, items: [{ id: "1", name: "Соль", quantity: 2 }], aside: [{ id: "9", name: "Чай" }] });
  const ids = () => snapshots.read("green").map((s) => s.id);
  // The same cart again is not another one.
  assert.equal(snapshots.save("green", cart(2, { unavailable: [{ id: "9", name: "Чай" }] })), id);
  for (let i = 3; i < 23; i++) snapshots.save("green", cart(i), id);
  // The one that is being brought back stays, next to the last twenty.
  assert.deepEqual([ids().length, ids()[0]], [21, id]);
  snapshots.save("green", cart(23));
  assert.deepEqual([ids().length, ids().includes(id!)], [20, false]);
  clock.mock.restore();
  // Without a quantity, or out of stock, a line cannot be put back, but it must not be taken for a new one.
  snapshots.save("gippo", { cartUrl: "", items: [{ id: "1", name: "Сыр" }, { id: "2", name: "Чай", quantity: 1, available: false }, { id: "3", name: "Соль", quantity: 1 }] });
  assert.deepEqual([snapshots.read("gippo")[0]!.items.map((i) => i.id), snapshots.read("gippo")[0]!.aside.map((i) => i.id)], [["3"], ["1", "2"]]);
  login = "two";
  assert.deepEqual(snapshots.read("green"), []);
  login = "one";
  assert.equal(ids().length, 20);
  login = "two";
  snapshots.save("green", cart(1));
  login = "one";
  assert.deepEqual(ids(), []);
});

test("carts belong to the login that is saved, which is not written down", () => {
  assert.ok(sessions.green.file.startsWith(dir));
  sessions.green.save("session=secret-one");
  const snapshots = createSnapshots(join(dir, "real"));
  const id = snapshots.save("green", cart(2));
  assert.deepEqual(snapshots.read("green").map((s) => s.id), [id]);
  assert.doesNotMatch(readFileSync(join(dir, "real", "carts-green.json"), "utf8"), /secret|session/);
  sessions.green.save("session=secret-two");
  assert.deepEqual(snapshots.read("green"), []);
  sessions.green.save("session=secret-one");
  assert.equal(snapshots.read("green").length, 1);
});

test("two carts kept in the same millisecond get their own ids", () => {
  const clock = mock.method(Date, "now", () => 1_800_000_000_000);
  const snapshots = createSnapshots(join(dir, "fast"), () => "one");
  const ids = [1, 2, 3].map((quantity) => snapshots.save("green", cart(quantity)));
  clock.mock.restore();
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(snapshots.read("green").map((s) => s.id), ids);
});

test("carts that cannot be read are not written over", () => {
  const log = mock.method(console, "error", () => {});
  mkdirSync(join(dir, "locked", "carts-green.json"), { recursive: true });
  const snapshots = createSnapshots(join(dir, "locked"), () => "one");
  assert.deepEqual([snapshots.read("green"), snapshots.save("green", cart(1))], [[], undefined]);
  log.mock.restore();
  assert.equal(log.mock.callCount(), 2);
});

test("damaged preferences are read as none, and never written over", () => {
  const log = mock.method(console, "error", () => {});
  const file = join(dir, "damaged.json");
  const all = ['{"rules":["без сахара"],}', "", "null", "[]", '"text"'];
  for (const damaged of all) {
    writeFileSync(file, damaged);
    assert.deepEqual(createPreferences(file).read(), { rules: [], substitutes: [] });
    assert.throws(() => createPreferences(file).change((saved) => saved), (e) => e instanceof ShopError && e.message.includes(file) && /left as it is/.test(e.message));
    assert.equal(readFileSync(file, "utf8"), damaged);
  }
  log.mock.restore();
  assert.equal(log.mock.callCount(), all.length);
});

test("rules written by hand are neither cut nor dropped", () => {
  const log = mock.method(console, "error", () => {});
  const file = join(dir, "by-hand.json");
  const many = Array.from({ length: MAX_RULES + 3 }, (_, i) => `${"x".repeat(250)} ${i}`);
  writeFileSync(file, JSON.stringify({ rules: many }));
  const { rules } = createPreferences(file).change((saved) => ({ ...saved, rules: editRules(saved.rules, [], [many[0]!]) }));
  assert.deepEqual(rules, many.slice(1));
  for (const damaged of ['{"rules":"без сахара"}', '{"rules":[{"text":"без сахара"}]}', '{"substitutes":{}}', '{"rules":["a"],}']) {
    writeFileSync(file, damaged);
    // The user who asks for the rules must not hear that there are none.
    assert.throws(() => createPreferences(file).readAll(), /damaged/);
    assert.throws(() => createPreferences(file).change((saved) => saved), /damaged/);
    assert.equal(readFileSync(file, "utf8"), damaged);
    createPreferences(file).read();
  }
  log.mock.restore();
});
