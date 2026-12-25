import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBasket, type Item, type StorePick } from "../src/basket.js";
import type { Match } from "../src/compare.js";
import { Blocked, LoginRequired, NotAttempted, ShopError } from "../src/errors.js";
import type { Memory, Same } from "../src/remembered.js";
import type { Outcome, Product, Store, StoreName } from "../src/stores/types.js";

const product = (id: string, price: number, extra: Partial<Product> = {}): Product => ({ id, name: `Товар ${id}`, price, byWeight: false, available: true, ...extra });
const cream = { name: "Сметана 20%, 380 г", brand: "Брест-Литовск" };

interface Options {
  goods?: Product[];
  /** What a search gives, whatever the query. */
  found?: Product[];
  delivery?: object | null;
  /** Codes of products, for the store whose lists lack them. */
  codes?: Record<string, string[]>;
  byBarcode?: Record<string, Product>;
  fail?: Partial<Record<"products" | "delivery" | "search" | "byBarcode", Error>>;
}
/** A store without a site: it answers at once and writes down what it was asked. */
function fakeStore({ goods = [], found = [], delivery = null, codes, byBarcode, fail = {} }: Options = {}) {
  const asked: string[] = [];
  const answer = <T>(kind: keyof typeof fail, detail: string[], value: T): T => {
    asked.push(`${kind} ${detail.join("; ")}`.trim());
    if (fail[kind]) throw fail[kind];
    return value;
  };
  const shop = {
    isId: (id: string) => /^\w+$/.test(id),
    products: async (ids: string[]) => {
      const products = ids.map((id): Outcome<Product> => {
        const value = goods.find((p) => p.id === id);
        return value ? { value } : { error: new ShopError("no such product", id === "broken" ? 500 : 404) };
      });
      return answer("products", ids, { products });
    },
    delivery: async () => answer("delivery", [], delivery),
    search: async (queries: string[]) => answer("search", queries, { results: queries.map((query) => ({ query, products: found })) }),
    ...(codes ? { barcodes: async (ids: string[]) => ids.map((id) => ({ value: codes[id] ?? [] })) } : {}),
    ...(byBarcode ? { byBarcode: async (lists: string[][]) => answer("byBarcode", lists.flat(), lists.map((list) => ({ value: list.map((c) => byBarcode[c]).find(Boolean) }))) } : {}),
  } as unknown as Store;
  return { shop, asked };
}

function fakeMemory(known: Same[] = []) {
  const added: Same[] = [];
  const memory: Memory = { read: () => known, add: (found) => void added.push(...found) };
  return { memory, added };
}

const pick = (store: StoreName, id: string, match: Match = "exact", quantity = 1): StorePick => ({ store, id, quantity, match });
const item = (name: string, ...picks: StorePick[]): Item => ({ name, picks });

async function compare(stores: Partial<Record<StoreName, { shop: Store }>>, items: Item[], memory: Memory = fakeMemory().memory, options: { pricingMs?: number; find?: boolean } = {}): Promise<any> {
  const shops = new Map(Object.entries(stores).map(([name, { shop }]) => [name as StoreName, shop]));
  return JSON.parse(JSON.stringify(await compareBasket(shops, items, new AbortController().signal, { memory, ...options })));
}

test("each store gets its lines, totals and delivery terms", async () => {
  const gippo = fakeStore({ goods: [product("a", 2), product("gone", 1, { available: false })], delivery: { price: 5, freeFrom: 60 } });
  const green = fakeStore({ goods: [product("1", 3)] });
  const { stores, common, split } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a", "exact", 2), pick("green", "1", "similar")), item("сыр", pick("gippo", "gone"), pick("green", "404"))]);
  assert.deepEqual(stores.gippo, {
    status: "ok", goodsTotal: 4, delivery: { price: 5, freeFrom: 60 },
    lines: [{ item: "молоко", id: "a", quantity: 2, match: "exact", sum: 4 }],
    unavailable: [{ item: "сыр", id: "gone", name: "Товар gone", reason: "out of stock" }],
  });
  assert.equal(stores.green.delivery, null);
  assert.deepEqual(stores.green.unavailable, [{ item: "сыр", id: "404", reason: "no such product" }]);
  assert.deepEqual(common, { items: 1, leftOut: ["сыр"], stores: { gippo: { goodsTotal: 4 }, green: { goodsTotal: 3 } } });
  assert.deepEqual([split.goodsTotal, split.deliveries, split.missing], [3, 1, ["сыр"]]);
});

test("a failed store is named and does not spoil the comparison of the others", async () => {
  const items = [item("молоко", pick("edostavka", "7"), pick("gippo", "a"), pick("green", "1"))];
  const answer = await compare({ edostavka: fakeStore({ fail: { products: new Blocked("edostavka") } }), gippo: fakeStore({ goods: [product("a", 2)] }), green: fakeStore({ goods: [product("1", 3)] }) }, items);
  assert.equal(answer.stores.edostavka.status, "failed");
  assert.match(answer.stores.edostavka.reason, /browser check/);
  assert.deepEqual(Object.keys(answer.common.stores), ["gippo", "green"]);
  assert.equal((await compare({ edostavka: fakeStore({ fail: { products: new NotAttempted() } }) }, [item("молоко", pick("edostavka", "7"))])).stores.edostavka.status, "not_attempted");
});

test("a price that could not be read is neither zero nor out of stock", async () => {
  const { stores } = await compare({ green: fakeStore({ goods: [product("1", 3)] }) }, [item("молоко", pick("green", "1")), item("сыр", pick("green", "broken"))]);
  assert.deepEqual(stores.green.failed, [{ item: "сыр", id: "broken", status: "failed", reason: "no such product" }]);
  assert.equal(stores.green.goodsTotal, 3);
  // The only pick is broken, but the store is not: it still looks for the rest.
  const alone = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green: fakeStore({ found: [product("5", 1, cream)] }) }, [item("сыр", pick("green", "broken")), item("сметана", pick("gippo", "a"))]);
  assert.deepEqual([alone.stores.green.status, alone.stores.green.failed.length, alone.stores.green.notPicked[0].candidates.length, alone.common], ["ok", 1, 1, undefined]);
});

test("delivery terms that need a login are unknown, the prices stay", async () => {
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2)], fail: { delivery: new LoginRequired("gippo") } }) }, [item("молоко", pick("gippo", "a"))]);
  assert.deepEqual([stores.gippo.status, stores.gippo.goodsTotal, stores.gippo.delivery], ["ok", 2, null]);
});

test("a remembered pair is priced like a pick and shows its name", async () => {
  const green = fakeStore({ goods: [product("1", 3, { name: "Сметана 0,38 кг" })] });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a", "similar", 2))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.lines, [{ item: "сметана", id: "1", name: "Сметана 0,38 кг", quantity: 2, match: "similar", source: "remembered", sum: 6, amount: "0.76 kg" }]);
  assert.ok(!green.asked.some((a) => a.startsWith("search")));
});

test("a remembered product that is no longer sold is looked for again", async () => {
  const green = fakeStore({ found: [product("2", 3, cream)] });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.notPicked[0].candidates.map((c: any) => c.id), ["2"]);
});

test("Gippo and Green find the same product by barcode, in both directions", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, { barcodes: ["111"] })], byBarcode: { 222: product("b", 5) } });
  const green = fakeStore({ goods: [product("2", 4)], codes: { 2: ["222"] }, byBarcode: { 111: product("1", 3) } });
  const { stores } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("green", "2"))]);
  assert.deepEqual(stores.green.lines.map((l: any) => [l.item, l.id, l.source]), [["сыр", "2", undefined], ["молоко", "1", "barcode"]]);
  assert.deepEqual(stores.gippo.lines.map((l: any) => [l.item, l.id, l.source]), [["молоко", "a", undefined], ["сыр", "b", "barcode"]]);
});

test("candidates are shown but never counted", async () => {
  const found = [product("other", 1, { ...cream, brand: "Савушкин" }), ...["1", "2", "3"].map((id) => product(id, 3, { ...cream, name: "Десерт 20%, 380 г" })), product("4", 3, cream)];
  const edostavka = fakeStore({ found });
  const { stores, common } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }) }, [item("сметана", pick("gippo", "a"))]);
  assert.deepEqual(edostavka.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.deepEqual(stores.edostavka.notPicked[0].candidates.map((c: any) => [c.id, c.price]), [["4", 3], ["1", 3], ["2", 3]]);
  assert.deepEqual([stores.edostavka.goodsTotal, stores.edostavka.lines, common], [undefined, [], undefined]);
});

test("weighed goods are not looked up, goods without a brand by their first words", async () => {
  const green = fakeStore({ found: [product("1", 6, { name: "Лепешка Roti, 450 г" }), product("2", 6, { name: "Лепешка тонкая, 450 г" })] });
  const gippo = fakeStore({ goods: [product("a", 5, { ...cream, byWeight: true, packKg: 1 }), product("b", 5, { name: "Лепешка Roti замороженная" })] });
  const { stores } = await compare({ gippo, green }, [item("бананы", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.notPicked[0], { item: "бананы", reason: "Not looked for: goods sold by weight need your own pick." });
  assert.deepEqual(stores.green.notPicked[1].candidates.map((c: any) => c.id), ["1"]);
  assert.deepEqual(green.asked, ["products", "delivery", "search Лепешка Roti"]);
});

test("a pick with a brand leads the search, even when a better match has none", async () => {
  const green = fakeStore();
  const gippo = fakeStore({ goods: [product("a", 2, { name: "Сметана домашняя" })] });
  await compare({ edostavka: fakeStore({ goods: [product("7", 2, cream)] }), gippo, green }, [item("сметана", pick("gippo", "a"), pick("edostavka", "7", "similar"))]);
  assert.equal(green.asked.at(-1), "search Сметана Брест-Литовск 20%");
});

test("a second call can price the picks alone", async () => {
  const green = fakeStore({ goods: [product("1", 3)], found: [product("2", 3, cream)] });
  const items = [item("сметана", pick("gippo", "a")), item("молоко", pick("green", "1"))];
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, items, undefined, { find: false });
  // The missing item is named, so that the total is not taken for the whole list.
  assert.deepEqual([stores.green.goodsTotal, stores.green.notPicked], [3, [{ item: "сметана", reason: "No pick." }]]);
  assert.deepEqual(green.asked, ["products 1", "delivery"]);
});

test("when the time ends, prices stay and the items that were not looked up say so", async () => {
  const green = fakeStore({ fail: { search: new NotAttempted() } });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a"))]);
  assert.equal(stores.gippo.goodsTotal, 2);
  assert.equal(stores.green.status, "ok");
  assert.equal(stores.green.notPicked[0].status, "not_attempted");
});

test("only exact picks in two stores are remembered, unless their sizes differ", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { name: "Молоко 1 л" }), product("c", 2, { byWeight: true, packKg: 1 }), product("d", 2)] });
  const green = fakeStore({ goods: [product("1", 2), product("2", 2, { name: "Молоко 0.9 л" }), product("3", 2, { byWeight: true, packKg: 1 }), product("4", 2)] });
  const { memory, added } = fakeMemory();
  await compare({ gippo, green }, [
    item("сметана", pick("gippo", "a"), pick("green", "1")),
    item("молоко", pick("gippo", "b"), pick("green", "2")),
    item("бананы", pick("gippo", "c"), pick("green", "3")),
    item("сыр", pick("gippo", "d"), pick("green", "4", "similar")),
  ], memory);
  assert.deepEqual(added, [{ gippo: "a", green: "1" }]);
});

test("a list with mistakes is refused before any request", async () => {
  const gippo = fakeStore({ goods: [product("a", 2)] });
  const refused = (items: Item[], reason: RegExp) => assert.rejects(compare({ gippo }, items), reason);
  await refused([item("сыр", pick("gippo", "a")), item("сыр", pick("gippo", "a"))], /Two items are called "сыр"/);
  await refused([item("сыр", pick("gippo", "a"), pick("gippo", "b"))], /two picks in one store/);
  await refused([item("сыр", pick("green", "1"))], /green, which is not in stores/);
  await refused([item("сыр", pick("gippo", "a/../b"))], /not an id of gippo/);
  assert.deepEqual(gippo.asked, []);
});

test("a missing item says whether it was looked for", async () => {
  const items = [item("сыр", pick("edostavka", "broken")), item("сметана", pick("edostavka", "7"))];
  const { stores } = await compare({ edostavka: fakeStore({ goods: [product("7", 2, cream)] }), gippo: fakeStore() }, items);
  assert.deepEqual(stores.gippo.notPicked, [{ item: "сыр", reason: "Not looked for: the picked product could not be read." }, { item: "сметана", candidates: [] }]);
  // A failed look by barcode is followed by a search, whose own failure is told.
  const green = fakeStore({ fail: { byBarcode: new ShopError("oops") }, byBarcode: {} });
  green.shop.search = async (queries) => ({ results: queries.map((query) => ({ query, status: "failed", reason: "HTTP 500" })) });
  const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { barcodes: ["222"] })] });
  const failed = await compare({ gippo, green }, [item("сметана", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))]);
  assert.deepEqual(failed.stores.green.notPicked, [{ item: "сметана", status: "failed", reason: "HTTP 500" }, { item: "хлеб", status: "failed", reason: "HTTP 500" }]);
});

test("a store that blocks us gets no more requests and tells the reason once", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream)], byBarcode: {} });
  const products = gippo.shop.products;
  gippo.shop.products = async (ids) => ({ products: [...(await products(ids.slice(0, 1))).products, { error: new Blocked("gippo") }] });
  const green = fakeStore({ goods: [product("1", 3, cream)], codes: { 1: ["111"] } });
  const { stores } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("gippo", "b")), item("сметана", pick("green", "1"))]);
  assert.deepEqual(gippo.asked, ["products a"]);
  assert.match(stores.gippo.stopped, /browser check/);
  assert.deepEqual([stores.gippo.goodsTotal, stores.gippo.delivery, stores.gippo.notPicked[0].status], [2, null, "not_attempted"]);
});

test("a slow store leaves the others time to look for what is missing", async () => {
  const slow = fakeStore();
  slow.shop.products = (_ids, signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new NotAttempted())));
  const green = fakeStore({ found: [product("1", 3, cream)] });
  // The timer of a signal does not keep the process alive.
  const alive = setTimeout(() => {}, 5_000);
  const { stores } = await compare({ edostavka: slow, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7")), item("сметана 2", pick("gippo", "a"))], undefined, { pricingMs: 20 });
  clearTimeout(alive);
  assert.equal(stores.edostavka.status, "not_attempted");
  assert.equal(stores.green.notPicked[1].candidates.length, 1);
});

test("a bug in one lookup does not take the prices away", async () => {
  const green = fakeStore({ goods: [product("2", 4)], byBarcode: {}, fail: { byBarcode: new TypeError("bug"), search: new TypeError("bug") } });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, { barcodes: ["111"] })] }), green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("green", "2"))]);
  assert.deepEqual([stores.gippo.goodsTotal, stores.green.goodsTotal], [2, 4]);
  assert.match(stores.green.notPicked[0].reason, /Internal error/);
});

test("what the server finds is counted only if it can be the same product", async () => {
  // Joined pairs may lead to another size, and a code may belong to goods sold by weight.
  const edostavka = fakeStore({ goods: [product("7", 9, { name: "Сметана 800 г" })] });
  const green = fakeStore({ byBarcode: { 111: product("w", 20, { byWeight: true, packKg: 1 }), 222: product("gone", 1, { available: false }) } });
  const gippo = fakeStore({ goods: [product("a", 2, { ...cream, barcodes: ["111"] }), product("b", 2, { ...cream, barcodes: ["222"] })] });
  const { stores } = await compare({ edostavka, gippo, green }, [item("сметана", pick("gippo", "a", "exact", 3)), item("сыр", pick("gippo", "b"))], fakeMemory([{ gippo: "a", edostavka: "7" }]).memory);
  assert.deepEqual([stores.edostavka.lines, stores.green.lines], [[], []]);
  assert.deepEqual(stores.green.unavailable, [{ item: "сыр", id: "gone", name: "Товар gone", source: "barcode", reason: "out of stock" }]);
  assert.deepEqual(stores.green.notPicked.map((n: any) => n.item), ["сметана"]);
});

test("the most exact pick leads the search, and a wrong id in the file is never asked for", async () => {
  const green = fakeStore();
  const edostavka = fakeStore({ goods: [product("7", 2, { ...cream, brand: "Другая" })] });
  const { stores } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7", "substitute"), pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: "../users/me" }]).memory);
  assert.equal(green.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.ok(!green.asked.join().includes("users"));
  assert.deepEqual(stores.green.notPicked, [{ item: "сметана", candidates: [] }]);
});
