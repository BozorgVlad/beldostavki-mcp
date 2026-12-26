import assert from "node:assert/strict";
import { test } from "node:test";
import { Blocked, LoginRequired, NotAttempted, ShopError, SiteChanged } from "../src/errors.js";
import { Infoprice, shelfPrices } from "../src/shelf.js";
import type { Product, Store } from "../src/stores/types.js";

const signal = () => new AbortController().signal;
const CHAINS = { 72517: "Евроопт", 72511: "Гиппо", 72526: "Грин", 1: "Соседи" };
type Prices = Partial<Record<keyof typeof CHAINS, number>>;
const goods = (id: number, name: string, prices: Prices, extra: object = {}) => ({
  GoodsId: id,
  GoodsName: name,
  Offers: Object.entries(prices).map(([chain, price]) => ({ ContractorId: Number(chain), Price: price.toFixed(2), MonitoringDate: "22.12.2026", AddressShop: `ул. ${chain}`, IsPromotionalPrice: -1, ...extra })),
});
const page = (found: object[]) => ({
  Table: [{ GeneralData: [{ AmountGoods: found.length }], ...(found.length ? { GoodsOffer: found, TradingCompany: Object.entries(CHAINS).map(([id, name]) => ({ ContractorId: Number(id), ContractorName: name })) } : {}) }],
});

/** Infoprice that knows an answer for each query. Writes down the queries. */
function fakeInfoprice(answers: Record<string, object[] | Response>) {
  const asked: string[] = [];
  const sent: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: URL, init: RequestInit) => {
    const query = JSON.parse(init.body as string).Packet.Data.Search as string;
    asked.push(query);
    sent.push({ url: String(url), init });
    const answer = answers[query] ?? [];
    return answer instanceof Response ? answer : Response.json(page(answer));
  }) as unknown as typeof fetch;
  return { infoprice: new Infoprice(fetchFn, 0), asked, sent };
}

const product = (id: string, name: string, price: number, extra: Partial<Product> = {}): Product => ({ id, name, price, byWeight: false, available: true, ...extra });
const cream = product("1", "Сметана Брест-Литовск 20%, 380 г", 3.81, { brand: "Брест-Литовск" });
const curd = product("2", "Творог Савушкин 5%, 180 г", 2.33, { brand: "Савушкин" });
const bananas = product("3", "Бананы", 4.99, { byWeight: true, packKg: 1.2 });
const shopOf = (list: Product[], extra: object = {}) =>
  ({
    isId: (id: string) => /^\d+$/.test(id),
    products: async (ids: string[]) => ({ products: ids.map((id) => (list.some((p) => p.id === id) ? { value: list.find((p) => p.id === id)! } : { error: new ShopError("no such product", 404) })) }),
    ...extra,
  }) as unknown as Store;

const CREAM = goods(10, 'Сметана "Брест литовская" 20% п/ст. 380г', { 72517: 3.39, 1: 3.2 });
const SMALL_CREAM = goods(11, 'Сметана "Брест-литовский" 20% 180г', { 72517: 1.79 });
const CREAM_QUERY = "Сметана Брест-Литовск 20%";

test("goods found by name are offered and counted only after a pick", async () => {
  const { infoprice, asked } = fakeInfoprice({ [CREAM_QUERY]: [SMALL_CREAM, CREAM] });
  const first = await shelfPrices("edostavka", shopOf([cream]), infoprice, [{ id: "1", quantity: 2 }], signal());
  assert.equal(first.counted, "0 of 1");
  assert.equal(first.totals, undefined);
  // Another size is not offered, nor another chain.
  assert.deepEqual(first.choose, [{ id: "1", name: cream.name, price: 3.81, candidates: [{ pick: "10", name: CREAM.GoodsName, Евроопт: 3.39 }] }]);

  const second = await shelfPrices("edostavka", shopOf([cream]), infoprice, [{ id: "1", quantity: 2, pick: "10" }], signal());
  assert.equal(second.counted, "1 of 1");
  assert.deepEqual(second.goods, [{ id: "1", name: cream.name, quantity: 2, inStore: 7.62, inStoreWithCard: undefined, shelfName: undefined, Евроопт: 6.78, promo: undefined }]);
  assert.deepEqual(second.totals, [{ chain: "Евроопт", shop: "ул. 72517", goods: 1, inStore: 7.62, inStoreWithCard: undefined, onShelf: 6.78, difference: 0.84, checked: "2026-12-22" }]);
  assert.deepEqual(asked, [CREAM_QUERY], "the second call is answered from memory");
});

test("each chain is compared over the goods it has", async () => {
  const { infoprice } = fakeInfoprice({ [CREAM_QUERY]: [CREAM], "Творог Савушкин 5%": [goods(20, 'Творог "Савушкин" 5% 180г', { 72517: 2.05 }, { IsPromotionalPrice: 1, MonitoringDate: "18.12.2026" })] });
  const { totals, goods: rows } = await shelfPrices("edostavka", shopOf([cream, curd]), infoprice, [{ id: "1", quantity: 1, pick: "10" }, { id: "2", quantity: 1, pick: "20" }], signal(), true);
  assert.deepEqual(totals, [
    { chain: "Евроопт", shop: "ул. 72517", goods: 2, inStore: 6.14, inStoreWithCard: undefined, onShelf: 5.44, difference: 0.7, checked: "2026-12-18 to 2026-12-22" },
    { chain: "Соседи", shop: "ул. 1", goods: 1, inStore: 3.81, inStoreWithCard: undefined, onShelf: 3.2, difference: 0.61, checked: "2026-12-22" },
  ]);
  assert.deepEqual(rows!.map((r) => r.promo), [undefined, "Евроопт"]);
});

test("a barcode counts at once, but only with one product that may be the same", async () => {
  const code = "4810000000001";
  const shop = shopOf([{ ...cream, barcodes: [code] }]);
  const ask = (found: object[]) => shelfPrices("gippo", shop, fakeInfoprice({ [code]: found, [CREAM_QUERY]: [] }).infoprice, [{ id: "1", quantity: 1 }], signal());
  const milk = goods(12, "Сметана 20% 380г", { 72511: 3.5 });
  const found = await ask([milk]);
  assert.deepEqual([found.counted, found.goods![0]!.shelfName, found.totals![0]!.difference], ["1 of 1", "Сметана 20% 380г", 0.31]);
  assert.deepEqual((await ask([milk, milk])).notFound, [cream.name]);
  assert.deepEqual((await ask([goods(13, "Сметана 20% 180г", { 72511: 1.5 })])).notFound, [cream.name]);
});

test("Green gives its codes apart, and goes on without them", async () => {
  const code = "4810000000001";
  const { infoprice } = fakeInfoprice({ [code]: [goods(12, "Сметана 20% 380г", { 72526: 3.5 })], [CREAM_QUERY]: [goods(12, 'Сметана "Брест-Литовск" 20% 380г', { 72526: 3.5 })] });
  const ask = (barcodes: () => Promise<unknown>) => shelfPrices("green", shopOf([cream], { barcodes }), infoprice, [{ id: "1", quantity: 1 }], signal());
  assert.equal((await ask(async () => [{ value: [code] }])).counted, "1 of 1");
  assert.equal((await ask(async () => [{ error: new ShopError("no card") }])).choose!.length, 1);
  assert.equal((await ask(async () => { throw new Blocked("green"); })).choose!.length, 1);
});

test("what cannot be compared is named and never counted", async () => {
  const { infoprice, asked } = fakeInfoprice({ [CREAM_QUERY]: [CREAM] });
  const items = [{ id: "1", quantity: 1, pick: "999" }, { id: "2", quantity: 1 }, { id: "3", quantity: 1 }, { id: "4", quantity: 1 }];
  const { counted, soldByWeight, notFound, failed, totals } = await shelfPrices("edostavka", shopOf([cream, curd, bananas]), infoprice, items, signal());
  assert.deepEqual([counted, soldByWeight, notFound, totals], ["0 of 4", ["Бананы"], [curd.name], undefined]);
  assert.deepEqual(failed!.map((f) => [f.id, f.status]), [["1", "failed"], ["4", "failed"]]);
  assert.match(failed![0]!.reason, /no candidate 999/);
  assert.deepEqual(asked, [CREAM_QUERY, "Творог Савушкин 5%"], "weighed goods are not looked for");
});

test("a pick has to be a candidate of its own product", async () => {
  const small = product("6", "Сметана Брест-Литовск 20%, 180 г", 2.05, { brand: "Брест-Литовск" });
  const kefir = goods(12, 'Кефир "Брест-Литовск" 1% 900г', { 72517: 2.5 });
  const ask = (picks: string[]) => shelfPrices("edostavka", shopOf([cream, small]), fakeInfoprice({ [CREAM_QUERY]: [CREAM, SMALL_CREAM, kefir] }).infoprice, picks.map((pick, i) => ({ id: ["1", "6"][i]!, quantity: 1, pick })), signal());
  assert.equal((await ask(["10", "11"])).counted, "2 of 2");
  assert.equal((await ask(["11", "10"])).counted, "0 of 2");
  assert.equal((await ask(["12"])).counted, "0 of 1");
});

test("what the store does not sell now is not counted, and the card price is told", async () => {
  const ask = (extra: Partial<Product>, quantity = 1) => shelfPrices("edostavka", shopOf([{ ...cream, ...extra }]), fakeInfoprice({ [CREAM_QUERY]: [CREAM] }).infoprice, [{ id: "1", quantity, pick: "10" }], signal());
  for (const [extra, reason] of [[{ available: false }, /out of stock/], [{ price: 0 }, /no price/], [{ price: undefined, priceWithCard: 3 }, /loyalty card/], [{ minQuantity: 6 }, /sold from 6/]] as const) {
    const { counted, failed } = await ask(extra);
    assert.equal(counted, "0 of 1");
    assert.match(failed![0]!.reason, reason);
  }
  const { goods: rows, totals } = await ask({ priceWithCard: 3 }, 2);
  assert.deepEqual([rows![0]!.inStoreWithCard, totals![0]!.inStoreWithCard, totals![0]!.difference], [6, 6, 0.84]);
});

test("a short brand and a longer one are found in the quotes of a name", async () => {
  const ask = async (brand: string, name: string, shelf: string) => {
    const wanted = product("1", name, 2, { brand });
    const fetchFn = (async () => Response.json(page([goods(10, shelf, { 72517: 1.9 })]))) as unknown as typeof fetch;
    return (await shelfPrices("edostavka", shopOf([wanted]), new Infoprice(fetchFn, 0), [{ id: "1", quantity: 1 }], signal())).choose?.length;
  };
  assert.equal(await ask("Zott", "Йогурт Zott 150 г", 'Йогурт "Zott" 150г'), 1);
  assert.equal(await ask("J7", "Сок J7 1 л", 'Сок "J7" апельсин 1л'), 1);
  assert.equal(await ask("Савушкин продукт", "Творог Савушкин продукт 5%, 180 г", 'Творог "Савушкин" 5% 180г'), 1);
  assert.equal(await ask("Zott", "Йогурт Zott 150 г", 'Йогурт "Teos" 150г'), undefined);
});

test("a barcode that Infoprice cannot read does not stop the search by name", async () => {
  const code = "4810000000001";
  const { infoprice } = fakeInfoprice({ [code]: new Response("Null or empty full-text predicate."), [CREAM_QUERY]: [goods(10, CREAM.GoodsName, { 72511: 3.4 })] });
  const { choose } = await shelfPrices("gippo", shopOf([{ ...cream, barcodes: [code] }]), infoprice, [{ id: "1", quantity: 1 }], signal());
  assert.equal(choose!.length, 1);
});

test("requests start apart from each other, and the time of the call ends the queue", async () => {
  const starts: number[] = [];
  const infoprice = new Infoprice((async () => (starts.push(performance.now()), Response.json(page([])))) as unknown as typeof fetch, 40);
  const stop = new AbortController();
  const [a, b, c] = ["a", "b", "c"].map((q) => infoprice.find(q, stop.signal));
  await a;
  await b;
  stop.abort();
  await assert.rejects(c!, NotAttempted);
  assert.equal(starts.length, 2);
  assert.ok(starts[1]! - starts[0]! >= 35, String(starts[1]! - starts[0]!));
  // What failed is not remembered.
  assert.deepEqual(await infoprice.find("c", signal()), []);
});

test("a refusal of Infoprice stops the rest and keeps what was found", async () => {
  const blocked = () => new Response("<html>check</html>");
  const { infoprice, asked } = fakeInfoprice({ [CREAM_QUERY]: [CREAM], "Творог Савушкин 5%": blocked() });
  const tea = product("5", "Чай Greenfield, 25х2 г", 5, { brand: "Greenfield" });
  const result = await shelfPrices("edostavka", shopOf([cream, curd, tea]), infoprice, [{ id: "1", quantity: 1, pick: "10" }, { id: "2", quantity: 1 }, { id: "5", quantity: 1 }], signal());
  assert.equal(result.counted, "1 of 3");
  assert.match(result.stopped!, /Infoprice is not accepting requests/);
  assert.deepEqual(result.notAttempted, ["2", "5"]);
  assert.equal(asked.length, 2);
  await assert.rejects(shelfPrices("edostavka", shopOf([cream]), fakeInfoprice({ [CREAM_QUERY]: blocked() }).infoprice, [{ id: "1", quantity: 1 }], signal()), Blocked);
});

test("a store that goes silent in the middle is named as the reason", async () => {
  const shop = shopOf([], { products: async () => ({ products: [{ value: cream }, { error: new Blocked("edostavka") }] }) });
  const result = await shelfPrices("edostavka", shop, fakeInfoprice({ [CREAM_QUERY]: [CREAM] }).infoprice, [{ id: "1", quantity: 1, pick: "10" }, { id: "2", quantity: 1 }], signal());
  assert.deepEqual([result.counted, result.notAttempted], ["1 of 2", ["2"]]);
  assert.match(result.stopped!, /Edostavka is not accepting requests/);
});

test("a store that does not answer, a wrong id and a product given twice are errors", async () => {
  const { infoprice, asked } = fakeInfoprice({});
  const ask = (shop: Store, ids: string[]) => shelfPrices("edostavka", shop, infoprice, ids.map((id) => ({ id, quantity: 1 })), signal());
  await assert.rejects(ask(shopOf([], { products: async () => { throw new LoginRequired("edostavka"); } }), ["1"]), LoginRequired);
  await assert.rejects(ask(shopOf([], { products: async (ids: string[]) => ({ products: ids.map(() => ({ error: new Blocked("edostavka") })) }) }), ["1"]), Blocked);
  await assert.rejects(ask(shopOf([cream]), ["g1"]), /not an id of edostavka/);
  await assert.rejects(ask(shopOf([cream]), ["1", "1"]), /twice/);
  assert.deepEqual(asked, []);
});

test("Infoprice gets no login, an honest name and one request at a time", async () => {
  let open = 0;
  let most = 0;
  const { sent, infoprice: known } = fakeInfoprice({ a: [CREAM] });
  await known.find("a", signal());
  const headers = sent[0]!.init.headers as Record<string, string>;
  assert.equal(sent[0]!.url, "https://api.infoprice.by/InfoPrice.Goods");
  assert.match(headers["User-Agent"]!, /^grocery-mcp/);
  assert.ok(!("Cookie" in headers) && !("Authorization" in headers));
  const slow = (async () => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open--;
    return Response.json(page([]));
  }) as unknown as typeof fetch;
  const infoprice = new Infoprice(slow, 0);
  await Promise.all(["a", "b", "c"].map((q) => infoprice.find(q, signal())));
  assert.equal(most, 1);
});

test("an answer of another form is an error, not an empty result", async () => {
  const find = (body: string) => new Infoprice((async () => new Response(body)) as unknown as typeof fetch, 0).find("a", signal());
  assert.deepEqual(await find(JSON.stringify(page([]))), []);
  const offer = CREAM.Offers[0]!;
  const broken = [[null], [{ ...CREAM, GoodsId: undefined }], [{ ...CREAM, Offers: [null] }], [{ ...CREAM, Offers: [{ ...offer, Price: "3,39" }] }], [{ ...CREAM, Offers: [{ ...offer, ContractorId: 5 }] }]].map((list) => JSON.stringify(page(list as object[])));
  for (const body of ["Not Debug", "[]", "-3", '{"Table":[{"Error":"5"}]}', '{"Table":[{"GeneralData":[{"AmountGoods":3}]}]}', ...broken]) await assert.rejects(find(body), SiteChanged, body);
});
