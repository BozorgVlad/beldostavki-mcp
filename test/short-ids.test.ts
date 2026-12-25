import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SiteApi } from "../src/stores/site-api.js";
import { GIPPO, Gippo } from "../src/stores/gippo.js";
import { createShortIds } from "../src/stores/short-ids.js";

const [bread, milk] = ["9b280218-e64c-4dfa-8399-926563749605", "994675a4-246f-4a04-9bc3-dd5d53309161"] as const;
async function inFolder(work: (file: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "beldostavki-ids-"));
  try {
    await work(join(dir, "new", "ids.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const saved = () => new Promise(setImmediate);

test("a short id is the same everywhere and can be read back by another process", () =>
  inFolder(async (file) => {
    const [one, two] = [createShortIds(file), createShortIds(file)];
    assert.equal(two.full("g1"), undefined);
    const id = one.short(bread);
    assert.match(id, /^g\d{1,8}$/);
    assert.deepEqual([one.short(bread), one.full(id)], [id, bread]);
    one.short(milk);
    await saved();
    // The second one has read the file before, when it was not there yet.
    assert.deepEqual([two.full(id), two.short(bread)], [bread, id]);
    await saved();
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
  }));

test("two products never share an id, and one product never has two", () =>
  inFolder(async (file) => {
    const id = createShortIds(join(file, "..", "other.txt")).short(bread);
    const running = createShortIds(file);
    running.short(milk);
    await saved();
    // As if another product had got this short id before, and a line had been cut off.
    writeFileSync(file, `g7 994675a4-24\n${id} ${milk}\n`);
    // A process that has read the file earlier sees it too.
    const ids = createShortIds(file);
    for (const each of [ids, running]) assert.equal(each.short(bread), bread);
    assert.equal(ids.full("g7"), undefined);
    assert.deepEqual([ids.short(bread), ids.full(bread), ids.full(id)], [bread, bread, milk]);
    // This one has a short id, so the long one is refused.
    assert.equal(ids.full(milk), undefined);
    assert.equal(ids.full("../self"), undefined);
    // Two processes gave it out at the same moment.
    writeFileSync(file, `${id} ${milk}\n${id} ${bread}\n`);
    const later = createShortIds(file);
    assert.deepEqual([later.full(id), later.short(bread), later.full(bread)], [undefined, bread, bread]);
  }));

test("the site gets its own ids, the model the short ones", () =>
  inFolder(async (file) => {
    const paths: string[] = [];
    const goods = { id: bread, title: "Хлеб", markets: [{ id: 73, proposal: { price: 1.7, max_qty: 9 } }] };
    const fetchFn = (async (url: URL) => {
      const path = new URL(url).pathname.replace("/api/", "");
      paths.push(path);
      return new Response(JSON.stringify(path === "guest/initial-data" ? { market_id: 73 } : path === "guest/markets/73" ? { id: 73 } : path === "guest/shop/products" ? { data: [goods] } : goods));
    }) as unknown as typeof fetch;
    const shop = new Gippo(new SiteApi(GIPPO, () => undefined, fetchFn), createShortIds(file));
    const { results } = await shop.search(["хлеб"], { limit: 1, page: 1, sort: "relevance" });
    const { id } = (results[0] as { products: { id: string }[] }).products[0]!;
    assert.match(id, /^g\d+$/);
    assert.deepEqual([shop.isId(id), shop.isId(bread), shop.isId("149747")], [true, false, false]);
    const { products } = await shop.products([id]);
    assert.equal("value" in products[0]! && products[0].value.id, id);
    assert.equal(paths.at(-1), `guest/shop/products/${bread}`);
  }));
