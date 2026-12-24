import assert from "node:assert/strict";
import { test } from "node:test";
import { NotAttempted, ShopError, Unreachable } from "../src/errors.js";
import { clean, day, eachQuery } from "../src/stores/shared.js";

test("one failed query keeps the others, all failed is an error", async () => {
  const results = await eachQuery(["a", "b"], async (q) => {
    if (q === "a") throw new ShopError("no");
    return { products: [] };
  });
  assert.deepEqual(results.map((r) => ("status" in r ? r.status : "ok")), ["failed", "ok"]);
  await assert.rejects(eachQuery(["a"], async () => { throw new ShopError("no"); }), /no/);
});

test("after a lost connection the rest is not asked", async () => {
  const asked: string[] = [];
  const results = await eachQuery(["a", "b", "c"], async (q) => {
    asked.push(q);
    if (q === "b") throw new Unreachable("green");
    return { products: [] };
  });
  assert.deepEqual(asked, ["a", "b"]);
  assert.deepEqual(results.map((r) => ("status" in r ? r.status : "ok")), ["ok", "failed", "not_attempted"]);
  await assert.rejects(eachQuery(["a"], async () => { throw new NotAttempted(); }), NotAttempted);
});

test("site text loses control characters and length, dates are in Minsk time", () => {
  assert.equal(clean("a\u0000b\u001b[31m\nc", 5), "a b […");
  assert.equal(day("2026-11-08T22:30:00Z"), "2026-11-09");
  assert.equal(day(undefined), undefined);
});
