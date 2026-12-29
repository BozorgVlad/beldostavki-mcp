import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { compareBasket, type Item, type StorePick } from "../src/basket.js";
import type { Match } from "../src/compare.js";
import { Blocked, LoginRequired, NotAttempted, ShopError } from "../src/errors.js";
import type { Preferences, Saved } from "../src/preferences.js";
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
  const wrong: Same[] = [];
  const memory: Memory = { read: () => known, change: (found, gone) => (added.push(...found), void wrong.push(...gone)) };
  return { memory, added, wrong };
}

function fakePreferences(substitutes: Saved["substitutes"] = []) {
  let saved: Saved = { rules: [], substitutes };
  const preferences: Preferences = { read: () => saved, readAll: () => saved, change: (edit) => (saved = edit(saved)) };
  return { preferences, saved: () => saved.substitutes };
}

const pick = (store: StoreName, id: string, match: Match = "exact", quantity = 1): StorePick => ({ store, id, quantity, match });
const item = (name: string, ...picks: StorePick[]): Item => ({ name, picks });

async function compare(stores: Partial<Record<StoreName, { shop: Store }>>, items: Item[], memory: Memory = fakeMemory().memory, options: { pricingMs?: number; find?: boolean; preferences?: Preferences } = {}): Promise<any> {
  const shops = new Map(Object.entries(stores).map(([name, { shop }]) => [name as StoreName, shop]));
  return JSON.parse(JSON.stringify(await compareBasket(shops, items, new AbortController().signal, { memory, preferences: fakePreferences().preferences, ...options })));
}

test("each store gets its lines, totals and delivery terms", async () => {
  const gippo = fakeStore({ goods: [product("a", 2), product("gone", 1, { available: false })], delivery: { price: 5, freeFrom: 60 } });
  const green = fakeStore({ goods: [product("1", 3)] });
  const { stores, compared, split } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a", "exact", 2), pick("green", "1", "similar")), item("сыр", pick("gippo", "gone"), pick("green", "404"))]);
  assert.deepEqual(stores.gippo, {
    status: "ok", goodsTotal: 4, deliveryPrice: 5, toFreeDelivery: 56, withDelivery: 9, delivery: { price: 5, freeFrom: 60 },
    lines: [{ item: "молоко", id: "a", quantity: 2, match: "exact", sum: 4 }],
    unavailable: [{ item: "сыр", id: "gone", name: "Товар gone", reason: "out of stock" }],
  });
  assert.equal(stores.green.delivery, null);
  assert.deepEqual(stores.green.unavailable, [{ item: "сыр", id: "404", reason: "no such product" }]);
  assert.deepEqual(compared, [{ stores: "gippo, green", goods: "with substitutes", items: 1, gippo: 4, green: 3, amountsUnknown: "молоко" }]);
  assert.deepEqual([split.goodsTotal, split.deliveries, split.missing, split.deliveryUnknown], [4, 1, ["сыр"], undefined]);
});

test("a failed store is named and does not spoil the comparison of the others", async () => {
  const items = [item("молоко", pick("edostavka", "7"), pick("gippo", "a"), pick("green", "1"))];
  const answer = await compare({ edostavka: fakeStore({ fail: { products: new Blocked("edostavka") } }), gippo: fakeStore({ goods: [product("a", 2)] }), green: fakeStore({ goods: [product("1", 3)] }) }, items);
  assert.equal(answer.stores.edostavka.status, "failed");
  assert.match(answer.stores.edostavka.reason, /browser check/);
  assert.deepEqual(answer.compared.map((c: any) => c.stores), ["gippo, green"]);
  assert.equal((await compare({ edostavka: fakeStore({ fail: { products: new NotAttempted() } }) }, [item("молоко", pick("edostavka", "7"))])).stores.edostavka.status, "not_attempted");
});

test("a price that could not be read is neither zero nor out of stock", async () => {
  const { stores } = await compare({ green: fakeStore({ goods: [product("1", 3)] }) }, [item("молоко", pick("green", "1")), item("сыр", pick("green", "broken"))]);
  assert.deepEqual(stores.green.failed, [{ item: "сыр", id: "broken", status: "failed", reason: "no such product" }]);
  assert.equal(stores.green.goodsTotal, 3);
  // The only pick is broken, but the store is not: it still looks for the rest.
  const alone = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green: fakeStore({ found: [product("5", 1, cream)] }) }, [item("сыр", pick("green", "broken")), item("сметана", pick("gippo", "a"))]);
  assert.deepEqual([alone.stores.green.status, alone.stores.green.failed.length, alone.stores.green.notPicked[0].candidates.length, alone.compared], ["ok", 1, 1, undefined]);
});

test("delivery terms that need a login are unknown, the prices stay", async () => {
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2)], fail: { delivery: new LoginRequired("gippo") } }) }, [item("молоко", pick("gippo", "a"))]);
  assert.deepEqual([stores.gippo.status, stores.gippo.goodsTotal, stores.gippo.delivery], ["ok", 2, null]);
  assert.match(stores.gippo.deliveryUnknown, /needs a login/);
  // The store answered, but gave no terms.
  const reason = async (delivery: object | null) => (await compare({ gippo: fakeStore({ goods: [product("a", 2)], delivery }) }, [item("молоко", pick("gippo", "a"))])).stores.gippo.deliveryUnknown;
  assert.match(await reason(null), /no delivery terms/);
  assert.equal(await reason({ price: 5 }), undefined);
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

test("a store that takes the user for a guest only in the middle of a comparison still says so", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream)] });
  const green = fakeStore({ found: [product("5", 1, cream)] });
  const search = green.shop.search;
  green.shop.search = async (...args) => ({ ...(await search(...args)), note: "Not signed in." });
  const { stores } = await compare({ gippo, green }, [item("сметана", pick("gippo", "a"))]);
  assert.deepEqual([stores.gippo.note, stores.green.note, stores.green.notPicked[0].candidates.length], [undefined, "Not signed in.", 1]);
});

test("candidates are shown but never counted", async () => {
  const found = [product("other", 1, { ...cream, brand: "Савушкин" }), ...["1", "2", "3"].map((id) => product(id, 3, { ...cream, name: "Десерт 20%, 380 г" })), product("4", 3, cream)];
  const edostavka = fakeStore({ found });
  const { stores, compared } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }) }, [item("сметана", pick("gippo", "a"))]);
  assert.deepEqual(edostavka.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.deepEqual(stores.edostavka.notPicked[0].candidates.map((c: any) => [c.id, c.price]), [["4", 3], ["1", 3], ["2", 3]]);
  assert.deepEqual([stores.edostavka.goodsTotal, stores.edostavka.lines, compared], [undefined, [], undefined]);
});

test("goods without a brand are looked up by their first words, a remembered product in other units is not counted", async () => {
  const green = fakeStore({ found: [product("1", 6, { name: "Лепешка Roti, 450 г" }), product("2", 6, { name: "Лепешка тонкая, 450 г" })] });
  const gippo = fakeStore({ goods: [product("a", 5, { ...cream, byWeight: true, packKg: 1 }), product("b", 5, { name: "Лепешка Roti замороженная" })] });
  const { stores } = await compare({ gippo, green }, [item("бананы", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.notPicked[0], { item: "бананы", candidates: [] });
  assert.deepEqual(stores.green.notPicked[1].candidates.map((c: any) => c.id), ["1"]);
  assert.deepEqual(green.asked, ["products", "delivery", "products 1", "search Сметана Брест-Литовск 20%; Лепешка Roti"]);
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

test("an exact label alone does not persist a pair", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { name: "Молоко 1 л" }), product("c", 2, { name: "Картофель 1 кг", byWeight: true, packKg: 1 }), product("d", 2), product("e", 2)] });
  const green = fakeStore({ goods: [product("1", 2), product("2", 2, { name: "Молоко 0.9 л" }), product("3", 2, { name: "Картофель 2 кг", byWeight: true, packKg: 2 }), product("4", 2), product("5", 2, { byWeight: true, packKg: 1 })] });
  const { memory, added } = fakeMemory();
  await compare({ gippo, green }, [
    item("сметана", pick("gippo", "a"), pick("green", "1")),
    item("молоко", pick("gippo", "b"), pick("green", "2")),
    item("бананы", pick("gippo", "c"), pick("green", "3")),
    item("сыр", pick("gippo", "d"), pick("green", "4", "similar")),
    item("лук", pick("gippo", "e"), pick("green", "5")),
  ], memory);
  assert.deepEqual(added, []);
  await compare({ gippo, green }, [
    { ...item("сметана", pick("gippo", "a"), pick("green", "1")), rememberExact: true },
    { ...item("молоко", pick("gippo", "b"), pick("green", "2")), rememberExact: true },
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
  assert.deepEqual(stores.green.notPicked.map((n: any) => n.item), ["сметана", "сыр"]);
});

test("the most exact pick leads the search, and a wrong id in the file is never asked for", async () => {
  const green = fakeStore();
  const edostavka = fakeStore({ goods: [product("7", 2, { ...cream, brand: "Другая" })] });
  const { stores } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7", "substitute"), pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: "../users/me" }]).memory);
  assert.equal(green.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.ok(!green.asked.join().includes("users"));
  assert.deepEqual(stores.green.notPicked, [{ item: "сметана", candidates: [] }]);
});

const bananas = (id: string, packKg: number, extra: Partial<Product> = {}) => product(id, 5, { name: "Бананы", byWeight: true, packKg, ...extra });

test("weighed goods get candidates by their main word, and a remembered one as many packs as weigh the same", async () => {
  const gippo = fakeStore({ goods: [bananas("a", 1.2)] });
  const items = [item("бананы", pick("gippo", "a", "exact", 2))];
  const green = fakeStore({ goods: [bananas("1", 0.8)], byBarcode: {}, found: [product("9", 3, { name: "Хурма", byWeight: true, packKg: 1 }), bananas("1", 0.8), product("2", 6, { name: "Банановые чипсы" }), product("3", 6, { name: "Мини бананы 500 г" })] });
  // Weighed goods have only codes of the store, so nobody asks for them.
  const codes = mock.fn(async (ids: string[]) => ids.map(() => ({ value: [] })));
  gippo.shop.barcodes = codes;
  const first = await compare({ gippo, green }, items);
  assert.equal(codes.mock.callCount(), 0);
  assert.deepEqual(first.stores.green.notPicked[0].candidates.map((c: any) => c.id), ["1", "2", "3"]);
  const again = await compare({ gippo, green }, items, fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(again.stores.green.lines, [{ item: "бананы", id: "1", name: "Бананы", quantity: 3, match: "exact", source: "remembered", sum: 12, approx: true, amount: "2.4 kg" }]);
});

test("an approved substitute is kept, used where the same goods are missing, and forgotten", async () => {
  const ice = (id: string, name: string) => product(id, 5, { name });
  const gippo = fakeStore({ goods: [ice("a", "Пломбир 250 г")] });
  const green = fakeStore({ goods: [ice("1", "Пломбир 100 г"), ice("2", "Пломбир 120 г")] });
  const { preferences, saved } = fakePreferences();
  const approve = (approved: boolean | undefined, ...picks: StorePick[]) => compare({ gippo, green }, [{ ...item("пломбир", pick("gippo", "a", "exact", 2), ...picks), approved }], undefined, { preferences });
  await approve(undefined, pick("green", "1", "substitute", 5));
  assert.deepEqual(saved(), []);
  await approve(true, pick("green", "2", "similar", 5));
  await approve(true, pick("green", "1", "substitute", 5));
  assert.deepEqual(saved(), [{ store: "gippo", id: "a", take: "green", takeId: "1", times: 2.5 }]);
  const { stores } = await approve(undefined);
  assert.deepEqual(stores.green.lines, [{ item: "пломбир", id: "1", name: "Пломбир 100 г", quantity: 5, match: "substitute", source: "approved", sum: 25, amount: "0.5 kg" }]);
  // Not the other way round.
  const back = await compare({ gippo, green }, [item("пломбир", pick("green", "1"))], undefined, { preferences });
  assert.deepEqual(back.stores.gippo.lines, []);
  // The same goods win, as long as they are sold.
  const both = fakeStore({ goods: [ice("1", "Пломбир 100 г"), ice("3", "Пломбир 250 г")] });
  const source = async (green: { shop: Store }, id: string) => (await compare({ gippo, green }, [item("пломбир", pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: id }]).memory, { preferences })).stores.green.lines[0].source;
  assert.deepEqual([await source(both, "3"), await source(both, "4")], ["remembered", "approved"]);
  await approve(false);
  assert.deepEqual(saved(), []);
  await assert.rejects(compare({ gippo }, [{ ...item("пломбир", pick("gippo", "a", "similar")), approved: true }]), /no pick with match exact/);
});

test("a remembered pair above the limit of the store does not hide the approved amount of the same product", async () => {
  const gippo = fakeStore({ goods: [product("a", 2)] });
  const edostavka = fakeStore({ goods: [product("1", 3, { maxQuantity: 3 })] });
  const { preferences } = fakePreferences([{ store: "gippo", id: "a", take: "edostavka", takeId: "1", times: 0.5 }]);
  const { memory } = fakeMemory([{ gippo: "a", edostavka: "1" }]);
  const { stores } = await compare({ gippo, edostavka }, [item("сыр", pick("gippo", "a", "exact", 5))], memory, { preferences });
  assert.deepEqual(stores.edostavka.lines.map((l: any) => [l.id, l.quantity, l.source]), [["1", 3, "approved"]]);
  assert.deepEqual([stores.edostavka.unavailable, stores.edostavka.notPicked], [undefined, undefined]);
});

test("substitutes that could not be saved are told, and the prices stay", async () => {
  const log = mock.method(console, "error", () => {});
  const preferences: Preferences = { ...fakePreferences().preferences, change: () => { throw new ShopError("preferences.json is damaged"); } };
  const answer = await compare({ gippo: fakeStore({ goods: [product("a", 2)] }) }, [{ ...item("сыр", pick("gippo", "a")), approved: true }], undefined, { preferences });
  log.mock.restore();
  assert.match(answer.notSaved, /could not be saved: preferences\.json is damaged/);
  const read = await compare({ gippo: fakeStore({ goods: [product("a", 2)] }) }, [{ ...item("сыр", pick("gippo", "a")), approved: true }]);
  assert.match(read.notSaved, /No substitute was picked for: сыр/);
  assert.equal(answer.stores.gippo.goodsTotal, 2);
});

test("a substitute says how it differs from the product of the list", async () => {
  const gippo = fakeStore({ goods: [product("a", 5, { name: "Пломбир 20%, 250 г", brand: "Любава" })] });
  const green = fakeStore({ goods: [product("1", 4.5, { name: "Пломбир 15%, 225 г", brand: "KOTAS" })] });
  const { stores, compared } = await compare({ gippo, green }, [item("пломбир", pick("gippo", "a"), pick("green", "1", "substitute"))]);
  assert.deepEqual([stores.green.lines[0].differs, stores.green.lines[0].sumSameAmount, stores.gippo.lines[0].differs], ["0.225 kg, wanted 0.25 kg; 15%, wanted 20%; brand KOTAS, wanted Любава", 5, undefined]);
  assert.deepEqual(compared, [{ stores: "gippo, green", goods: "with substitutes", items: 1, gippo: 5, green: 5 }]);
});

test("an approved number of packs of eggs is kept, and the sums count the eggs", async () => {
  const gippo = fakeStore({ goods: [product("a", 12, { name: "Яйца 30 шт" })] });
  const green = fakeStore({ goods: [product("1", 4.5, { name: "Яйца 10 шт" })] });
  const { preferences } = fakePreferences();
  const items = (quantity: number, ...picks: StorePick[]) => [{ ...item("яйца", pick("gippo", "a", "exact", quantity), ...picks), approved: picks.length ? true : undefined }];
  await compare({ gippo, green }, items(1, pick("green", "1", "substitute", 3)), undefined, { preferences });
  const { stores, compared } = await compare({ gippo, green }, items(2), undefined, { preferences });
  assert.deepEqual([stores.green.lines[0].quantity, stores.green.lines[0].sum], [6, 27]);
  assert.deepEqual(compared, [{ stores: "gippo, green", goods: "with substitutes", items: 1, gippo: 24, green: 27 }]);
});

test("a known product that is out of stock is told once, and something else is looked for", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, { ...cream, barcodes: ["111"] })] });
  const gone = product("1", 3, { ...cream, available: false });
  const green = fakeStore({ goods: [gone, product("2", 4)], byBarcode: { 111: gone }, found: [product("3", 3, cream)] });
  const memory = fakeMemory([{ gippo: "a", green: "1" }]).memory;
  const plain = await compare({ gippo, green }, [item("сметана", pick("gippo", "a"))], memory);
  assert.deepEqual([plain.stores.green.unavailable.map((u: any) => [u.id, u.source]), plain.stores.green.notPicked[0].candidates.map((c: any) => c.id)], [[["1", "remembered"]], ["3"]]);
  const { preferences } = fakePreferences([{ store: "gippo", id: "a", take: "green", takeId: "2", times: 1 }]);
  const { stores } = await compare({ gippo, green }, [item("сметана", pick("gippo", "a"))], memory, { preferences });
  assert.deepEqual([stores.green.lines.map((l: any) => [l.id, l.source]), stores.green.notPicked], [[["2", "approved"]], undefined]);
});

test("a substitute is not compared with another one when the wanted product could not be read", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, { name: "Пломбир 100 г" })] });
  const green = fakeStore({ goods: [product("1", 2, { name: "Пломбир 250 г" })] });
  const { stores } = await compare({ edostavka: fakeStore(), gippo, green }, [item("пломбир", pick("edostavka", "broken"), pick("gippo", "a", "similar"), pick("green", "1", "substitute"))]);
  assert.deepEqual([stores.gippo.lines[0].differs, stores.green.lines[0].differs], [undefined, undefined]);
});

test("each approved substitute that could not be read is told, the others are kept", async () => {
  const { preferences, saved } = fakePreferences();
  const items = [{ ...item("пломбир", pick("gippo", "a"), pick("edostavka", "broken", "substitute"), pick("green", "1", "substitute")), approved: true }];
  const { notSaved } = await compare({ edostavka: fakeStore(), gippo: fakeStore({ goods: [product("a", 2)] }), green: fakeStore({ goods: [product("1", 3)] }) }, items, undefined, { preferences });
  assert.deepEqual(saved().map((s) => s.takeId), ["1"]);
  assert.equal(notSaved, "Not saved, because these substitutes could not be read: пломбир (edostavka).");
});

test("a split counts a substitute approved now or before, and not one that is being forgotten", async () => {
  const stores = { gippo: fakeStore({ goods: [product("a", 5)] }), green: fakeStore({ goods: [product("1", 3)] }) };
  const { preferences } = fakePreferences();
  const splitStores = async (approved: boolean | undefined, ...picks: StorePick[]) => Object.keys((await compare(stores, [{ ...item("сыр", pick("gippo", "a"), ...picks), approved }], undefined, { preferences })).split?.stores ?? {});
  const substitute = pick("green", "1", "substitute");
  assert.deepEqual(await splitStores(undefined, substitute), ["gippo"]);
  assert.deepEqual(await splitStores(true, substitute), ["green"]);
  assert.deepEqual(await splitStores(undefined), ["green"]);
  // Nothing is left to compare with.
  assert.deepEqual(await splitStores(false), []);
});

test("goods by weight are offered for a piece of the same brand, but neither counted nor remembered as the same", async () => {
  const sulguni = { name: "Сулугуни Sveza, 200 г", brand: "Sveza" };
  const gippo = fakeStore({ goods: [product("a", 8, sulguni)] });
  const byWeight = product("w", 35, { name: "Сулугуни Sveza", byWeight: true, packKg: 0.3 });
  const green = fakeStore({ goods: [byWeight], found: [byWeight] });
  const { stores } = await compare({ gippo, green }, [item("сулугуни", pick("gippo", "a"))]);
  assert.deepEqual([stores.green.lines, stores.green.notPicked[0].candidates.map((c: any) => [c.id, c.per])], [[], [["w", "kg"]]]);
  const { memory, added } = fakeMemory();
  await compare({ gippo, green }, [item("сулугуни", pick("gippo", "a"), pick("green", "w"))], memory);
  assert.deepEqual(added, []);
});

test("a substitute picked in one store does not hide the one approved in another", async () => {
  const { preferences } = fakePreferences([{ store: "edostavka", id: "x", take: "green", takeId: "z", times: 1 }]);
  const stores = {
    edostavka: fakeStore({ goods: [product("x", 10)] }),
    gippo: fakeStore({ goods: [product("y", 9, { barcodes: ["111"] })] }),
    green: fakeStore({ goods: [product("z", 5)], byBarcode: { 111: product("twin", 9) } }),
  };
  const answer = await compare(stores, [item("сыр", pick("edostavka", "x"), pick("gippo", "y", "substitute"))], undefined, { preferences });
  assert.deepEqual(answer.stores.green.lines.map((l: any) => [l.id, l.source]), [["z", "approved"]]);
  assert.equal(answer.split.goodsTotal, 5);
});

test("a wrong pair is forgotten when its product is picked as something else, in the same call too", async () => {
  const yoghurt = (id: string, brand: string) => product(id, 3, { name: `Йогурт ${brand}`, brand });
  const stores = { gippo: fakeStore({ goods: [yoghurt("a", "Савушкин")] }), green: fakeStore({ goods: [yoghurt("1", "Беллакт")] }), edostavka: fakeStore({ goods: [yoghurt("7", "Беллакт")] }) };
  const known = [{ gippo: "a", green: "1", edostavka: "7" }];
  const before = await compare(stores, [item("йогурт", pick("gippo", "a"))], fakeMemory(known).memory);
  assert.deepEqual([before.stores.green.lines[0].source, before.stores.green.lines[0].differs], ["remembered", "brand Беллакт, wanted Савушкин"]);
  const { memory, wrong } = fakeMemory(known);
  const after = await compare(stores, [item("йогурт", pick("gippo", "a"), pick("green", "1", "substitute"))], memory);
  assert.deepEqual([wrong, after.stores.edostavka.lines], [[{ gippo: "a", green: "1" }], []]);
  // Two that are not exact say nothing about each other.
  const vague = fakeMemory(known);
  await compare(stores, [item("йогурт", pick("gippo", "a", "similar"), pick("green", "1", "similar"))], vague.memory);
  assert.deepEqual(vague.wrong, []);
});

test("a shared barcode permits remembering an exact pair", async () => {
  const goods = [product("1", 2, { ...cream, barcodes: ["4810000000000"] })];
  const { memory, added } = fakeMemory();
  await compare({ green: fakeStore({ goods }), gippo: fakeStore({ goods }) },
    [item("сметана", pick("green", "1"), pick("gippo", "1"))], memory);
  assert.deepEqual(added, [{ green: "1", gippo: "1" }]);
});
