import assert from "node:assert/strict";
import { test } from "node:test";
import { LoginRequired, NotAttempted, ShopError, Unreachable } from "../src/errors.js";
import { clean, day, each, eachQuery, realBarcodes } from "../src/stores/shared.js";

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

test("a batch keeps one outcome for each item, and stops after a lost connection or login", async () => {
  const outcomes = await each([1, 2, 3, 4], async (n) => {
    if (n === 2) throw new ShopError("no");
    if (n === 3) throw new Unreachable("green");
    return n * 10;
  });
  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error.status : o.value)), [10, "failed", "failed", "not_attempted"]);
  const signedOut = await each([1, 2], async () => { throw new LoginRequired("green"); });
  assert.deepEqual(signedOut.map((o) => "error" in o && o.error.status), ["login_required", "not_attempted"]);
  await assert.rejects(each([1], async () => { throw new TypeError("bug"); }), TypeError);
});

test("codes given by a store itself are not barcodes", () => {
  assert.deepEqual(realBarcodes(["4810319015246", "4810319015246", "46024756", "2200012345678", "02200012345678", "20012345", "00012345", "12345", null, undefined]), ["4810319015246", "46024756"]);
});
