import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { createPreferences, editRules, MAX_RULES } from "../src/preferences.js";
import { createSnapshots } from "../src/snapshots.js";
import type { Cart } from "../src/stores/types.js";

const dir = mkdtempSync(join(tmpdir(), "beldostavki-saved-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const cart = (quantity: number | undefined, extra: Partial<Cart> = {}): Cart => ({ items: [{ id: "1", name: "Соль", quantity }], cartUrl: "", ...extra });

test("preferences survive a restart, and a damaged file gives what is sound in it", () => {
  const file = join(dir, "new", "preferences.json");
  const substitute = { store: "gippo", id: "a", take: "green", takeId: "1" } as const;
  assert.deepEqual(createPreferences(file).read(), { rules: [], substitutes: [] });
  createPreferences(file).change((saved) => ({ rules: [...saved.rules, "без сахара"], substitutes: [substitute] }));
  assert.deepEqual(createPreferences(file).read(), { rules: ["без сахара"], substitutes: [substitute] });
  writeFileSync(file, JSON.stringify({ rules: [5, "ок"], substitutes: [null, { ...substitute, take: "other" }, substitute] }));
  assert.deepEqual(createPreferences(file).read(), { rules: ["ок"], substitutes: [substitute] });
  for (const damaged of ["{", "null", "[]"]) {
    writeFileSync(file, damaged);
    assert.deepEqual(createPreferences(file).read(), { rules: [], substitutes: [] });
  }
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

test("the last ten carts of each store are kept until a new login", () => {
  const snapshots = createSnapshots(join(dir, "carts"));
  let now = Date.parse("2026-12-25T10:00:00Z");
  const clock = mock.method(Date, "now", () => (now += 1));
  assert.deepEqual(snapshots.read("green"), []);
  const id = snapshots.save("green", cart(2, { goodsTotal: 3, unavailable: [{ id: "9", name: "Чай" }] }));
  const [saved] = snapshots.read("green");
  assert.match(saved!.time, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.deepEqual({ ...saved, time: "" }, { id, time: "", goodsTotal: 3, items: [{ id: "1", name: "Соль", quantity: 2 }], aside: ["9"] });
  for (let i = 0; i < 10; i++) snapshots.save("green", cart(undefined));
  clock.mock.restore();
  assert.deepEqual([snapshots.read("green").length, snapshots.read("green").some((s) => s.id === id), snapshots.read("green")[0]!.items], [10, false, []]);
  snapshots.save("gippo", cart(1));
  snapshots.clear("green");
  snapshots.clear("green");
  assert.deepEqual([snapshots.read("green"), snapshots.read("gippo").length], [[], 1]);
  assert.ok(existsSync(join(dir, "carts", "carts-gippo.json")));
});
