import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { createMemory, merge, withoutWrong } from "../src/remembered.js";

test("pairs join, and a later one replaces what it contradicts", () => {
  const known = merge([], [{ gippo: "a", green: "1" }, { gippo: "b", green: "2" }]);
  assert.deepEqual(merge(known, [{ gippo: "a", edostavka: "7" }]), [{ gippo: "b", green: "2" }, { gippo: "a", green: "1", edostavka: "7" }]);
  assert.deepEqual(merge(known, [{ gippo: "a", green: "3" }]), [{ gippo: "b", green: "2" }, { gippo: "a", green: "3" }]);
  // Two old groups that name different products leave the question open.
  assert.deepEqual(merge([{ gippo: "a", edostavka: "7" }, { green: "1", edostavka: "8" }], [{ gippo: "a", green: "1" }]), [{ gippo: "a", green: "1" }]);
});

test("pairs are kept in a file, a damaged file is as good as none", () => {
  const dir = mkdtempSync(join(tmpdir(), "beldostavki-test-"));
  try {
    const file = join(dir, "new", "matches.json");
    const memory = createMemory(file);
    assert.deepEqual(memory.read(), []);
    memory.change([], []);
    assert.ok(!existsSync(file));
    memory.change([{ gippo: "a", green: "1" }], []);
    assert.deepEqual(createMemory(file).read(), [{ gippo: "a", green: "1" }]);
    assert.equal(readFileSync(file, "utf8"), '[{"gippo":"a","green":"1"}]');
    memory.change([{ gippo: "b", green: "2" }], [{ gippo: "a", green: "1" }]);
    assert.deepEqual(memory.read(), [{ gippo: "b", green: "2" }]);
    for (const damaged of ["{", "{}", '[null, 5, {"gippo": 5, "other": "x"}]']) {
      writeFileSync(file, damaged);
      assert.ok(memory.read().every((x) => !Object.keys(x).length), damaged);
    }
    // What cannot be read is not written over: a folder in place of the file stands for a locked file.
    const log = mock.method(console, "error", () => {});
    const locked = createMemory(dir);
    assert.deepEqual(locked.read(), []);
    locked.change([{ gippo: "a", green: "1" }], []);
    log.mock.restore();
    assert.equal(log.mock.callCount(), 2);
    assert.ok(existsSync(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pair that turned out wrong is forgotten with all that was joined to it", () => {
  const known = [{ gippo: "a", green: "1", edostavka: "7" }, { gippo: "b", green: "2" }];
  assert.deepEqual(withoutWrong(known, [{ gippo: "a", green: "1" }]), [{ gippo: "b", green: "2" }]);
  assert.deepEqual(withoutWrong(known, [{ gippo: "a", green: "2" }]), known);
});
