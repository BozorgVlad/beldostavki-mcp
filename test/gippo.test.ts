import assert from "node:assert/strict";
import { test } from "node:test";
import { SiteApi } from "../src/stores/site-api.js";
import { LoginRequired, SiteChanged } from "../src/errors.js";
import { GIPPO, Gippo } from "../src/stores/gippo.js";
import { forCheckout } from "../src/cart.js";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const product = (id: string, offer: object | null = {}, extra: object = {}) => ({
  id,
  title: `Товар ${id} `,
  slug: `tovar-${id}`,
  breadcrumbs: [{ slug: "eda" }, { slug: "raznoe" }],
  short_name_uom: "ШТ",
  pass_scales_step: null,
  properties: { brandText: { value: "-" }, proteins: { value: 5 } },
  offer,
  ...extra,
});

/** The goods of these tests have ids that are short already. */
const sameIds = { short: (id: string) => id, full: (id: string) => id };

/** The public endpoints answer as the live site did on 2026-12-24; the signed-in ones follow the site's own code. */
interface Options {
  signedIn?: boolean;
  market?: boolean;
  address?: boolean;
  cart?: Record<string, number>;
  setAside?: string[];
  /** Return a response, or throw, to replace the normal answer. */
  intercept?: (request: string) => Response | undefined;
}
function fakeSite({ signedIn = true, market = true, address = true, cart = { a: 1 }, setAside = [], intercept }: Options = {}) {
  const catalog: Record<string, any> = {
    a: product("a", { price: 2.5, max_qty: 35 }),
    banana: product("banana", { price: 4.79, scale_step_price: 5.27, max_qty: 406.68, ignore_max_qty: 1 }, { short_name_uom: "КГ", pass_scales_step: "1.10" }),
    few: product("few", { price: 3, max_qty: 5 }),
    cheese: product("cheese", { price: 20, scale_step_price: 7, max_qty: 1.05 }, { short_name_uom: "КГ", pass_scales_step: "0.35" }),
    card: product("card", { price: 4, max_qty: 9, is_loyalty_promo: true, promo_price_before: "5.00" }),
    club: product("club", { price: 4, max_qty: 9, is_loyalty_promo: true, promo_price_before: null }),
    sale: product("sale", { price: 4, max_qty: 9, is_loyalty_promo: false, promo_price_before: "5.00" }),
    gone: product("gone", null, { breadcrumbs: [], properties: { grossWeight: { value: 0.52 } } }),
    bag: product("bag", { price: 0.5, max_qty: 9 }, { is_package: true }),
  };
  const marketId = 22;
  const seen: { request: string; query: URLSearchParams; auth?: string; body?: any }[] = [];
  // Prices exist only for the store that was asked for.
  const inStore = (id: string, marketId: number) => {
    const { offer, ...p } = catalog[id];
    return { ...p, markets: offer ? [{ id: marketId, proposal: offer }] : [] };
  };
  const basket = () => {
    const products = Object.entries(cart).map(([id, qty]) => ({ ...inStore(id, marketId), basket: { qty, total_price: Math.round(qty * (catalog[id].offer?.price ?? 0) * 100) / 100 } }));
    return {
      data: {
        market: market ? { id: marketId, title: "ГИППО Горецкого", address: "ул. Горецкого, 2" } : null,
        address: market && address ? { id: "home", formatted: "Минск, улица, 1", flat: "5", code: "СЕКРЕТ", phone_number: "СЕКРЕТ" } : null,
        products,
        unavailable_products: setAside.map((id) => inStore(id, marketId)),
        products_total: 10, delivery_cost: 5, package_cost: cart.bag ? 0.5 : 0, total: 15,
      },
      current_free_delivery_min_total: 60,
    };
  };

  const fetchFn = (async (url: URL, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace("/api/", "");
    const request = `${init.method} ${path}`;
    const auth = (init.headers as Record<string, string>).Authorization;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    seen.push({ request, query: u.searchParams, ...(auth ? { auth } : {}), ...(body ? { body } : {}) });
    if (!path.startsWith("guest/") && auth !== "Bearer good") return json({ message: "Unauthenticated." }, 401);
    const replaced = intercept?.(request);
    if (replaced) return replaced;
    const asked = Number(u.searchParams.get("market_id"));
    switch (request) {
      case "GET guest/initial-data": return json({ market_id: 73 });
      case "GET guest/markets/73": return json({ id: 73, title: "ГИППО  Рокоссовского", address: "пр-т Рокоссовского, 2" });
      case "GET guest/shop/products": return json({ data: ["banana", "card", "sale", "gone"].map((id) => inStore(id, asked)), meta: { total: 9 } });
      case "GET shop/basket": return json(basket());
      case "POST shop/basket/products": cart[body.id] = Number(catalog[body.id].pass_scales_step) || 1; return json(basket());
      case "PATCH shop/v2/basket": return json(basket());
      case "GET addresses":
        return json([{ id: "home", formatted: "Минск, улица, 1", flat: "5", code: "СЕКРЕТ", entrance: "СЕКРЕТ", phone_number: "СЕКРЕТ", addressee: "СЕКРЕТ", market_id: "22" }, { id: "work", locality: "Минск", street: "другая", house: "3", market_id: 25 }, { id: "bad", formatted: "Минск", market_id: null }]);
      case "GET shop/v2/orders": return json({ data: [{ id: "o1", is_delivery: true }, { id: "o2", is_delivery: false }] });
      case "GET shop/orders/o1":
        return json({ id: "o1", number: "77", status: "ready", created_at: "2026-11-08T22:30:00Z", basket: { address: { phone_number: "СЕКРЕТ" }, products_total: 12, products: [
          { ...inStore("banana", 22), basket: { qty: 2.13 } }, { ...inStore("a", 22), basket: { qty: 3 } }, { ...inStore("bag", 22), basket: { qty: 1 } }] } });
    }
    const id = path.split("/").at(-1)!;
    if (path.startsWith("guest/shop/products/") && catalog[id]) return json(inStore(id, asked));
    if (path.startsWith("shop/basket/products/") && id in cart) {
      if (init.method === "DELETE") delete cart[id];
      else cart[id] = body.qty;
      return json(basket());
    }
    if (request.startsWith("DELETE shop/basket/unavailable-products/") && setAside.includes(id)) {
      setAside.splice(setAside.indexOf(id), 1);
      return json(basket());
    }
    return json({ message: "No query results for model" }, 404);
  }) as unknown as typeof fetch;

  const shop = new Gippo(new SiteApi(GIPPO, () => (signedIn ? "good" : undefined), fetchFn), sameIds);
  return { shop, seen, cart, setAside, writes: () => seen.filter((s) => !s.request.startsWith("GET")).map((s) => s.request) };
}

const options = { limit: 5, page: 1, sort: "relevance" as const };

test("search uses the store of the cart and maps units and prices", async () => {
  const { shop, seen } = fakeSite();
  const { results, note } = await shop.search(["банан"], options);
  assert.equal(note, undefined);
  const search = seen.find((s) => s.request === "GET guest/shop/products")!;
  assert.equal(search.query.get("market_id"), "22");
  assert.equal(search.auth, undefined);
  const products = (results[0] as { products: any[] }).products;
  const [banana, card, sale, gone] = products;
  assert.deepEqual([banana.byWeight, banana.price, banana.packKg, banana.packPrice], [true, 4.79, 1.1, 5.27]);
  // The price without the loyalty card is the main one.
  assert.deepEqual([card.price, card.priceWithCard, card.oldPrice], [5, 4, undefined]);
  assert.deepEqual([sale.price, sale.priceWithCard, sale.oldPrice], [4, undefined, 5]);
  assert.deepEqual([gone.available, gone.grossKg], [false, 0.52]);
});

test("an unsupported sort is admitted, not pretended", async () => {
  const { shop } = fakeSite();
  assert.equal((await shop.search(["банан"], { ...options, sort: "cheap" })).sortApplied, "relevance");
  assert.equal((await shop.search(["банан"], options)).sortApplied, undefined);
});

test("without a login or an address, search says whose prices these are", async () => {
  assert.match((await fakeSite({ signedIn: false }).shop.search(["банан"], options)).note!, /default store/);
  assert.match((await fakeSite({ market: false }).shop.search(["банан"], options)).note!, /address/);
  // The pickup store of a new account is not the user's choice either.
  for (const site of [{ signedIn: false }, { market: false }, { address: false }]) {
    const { shop } = fakeSite(site);
    for (const { note } of [await shop.search(["банан"], options), await shop.products(["a"])]) assert.match(note!, /may differ at the user's address/);
  }
});

test("the cart counts packs, keeps bags apart and hides the address", async () => {
  const { shop } = fakeSite({ cart: { a: 1, banana: 2.2, bag: 1 }, setAside: ["gone"] });
  const cart = await shop.cart();
  assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.approx]), [["a", 1, undefined], ["banana", 2, true]]);
  assert.deepEqual(cart.bags, [{ id: "bag", name: "Товар bag", quantity: 1, sum: 0.5 }]);
  assert.deepEqual(cart.unavailable!.map((i) => i.id), ["gone"]);
  assert.deepEqual(cart.delivery, { price: 5, freeFrom: 60 });
  // The total of the goods has no bags in it.
  assert.deepEqual([cart.goodsTotal, cart.siteTotal], [9.5, 15]);
  assert.doesNotMatch(JSON.stringify(cart), /СЕКРЕТ|улица/);
});

test("orders keep products only, in packs, without bags and contacts", async () => {
  const [order] = await fakeSite().shop.orders(1);
  assert.deepEqual(order, {
    date: "2026-11-09", kind: "delivery", status: "ready", goodsTotal: 12,
    products: [{ id: "banana", name: "Товар banana", quantity: 2 }, { id: "a", name: "Товар a", quantity: 3 }],
  });
});

test("the address tool shows saved addresses without private details", async () => {
  const view = await fakeSite().shop.deliveryAddress();
  assert.match(JSON.stringify(view), /Минск, улица, 1, кв\. 5/);
  assert.doesNotMatch(JSON.stringify(view), /СЕКРЕТ/);
  await assert.rejects(fakeSite({ signedIn: false }).shop.deliveryAddress(), LoginRequired);
});

test("a changed answer is an error, not an empty cart", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: {} }) : undefined) });
  await assert.rejects(shop.cart(), SiteChanged);
});

test("a price that is only for the loyalty card is not shown as the normal one, and pages are asked for", async () => {
  const { shop, seen } = fakeSite();
  const { products } = await shop.products(["club"]);
  assert.deepEqual(products.map((o) => "value" in o && [o.value.price, o.value.priceWithCard]), [[undefined, 4]]);
  await shop.search(["а"], { ...options, page: 3 });
  assert.equal(seen.at(-1)!.query.get("page"), "3");
});

test("a card gives the limit in packs, and a missing product is said plainly", async () => {
  const { shop } = fakeSite();
  assert.equal((await shop.product("few")).product.maxQuantity, 5);
  assert.equal((await shop.product("cheese")).product.maxQuantity, 3);
  assert.equal((await shop.product("banana")).product.maxQuantity, 90);
  await assert.rejects(shop.product("nothing"), /no such product/);
});

test("one broken order keeps the others, and time running out keeps what was read", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET shop/orders/o2" ? json({ id: "o2" }) : undefined) });
  const orders = await shop.orders(2);
  assert.equal(orders[0]!.products!.length, 2);
  assert.match(orders[1]!.error!, /no basket.products/);

  const time = new AbortController();
  const late = fakeSite({ intercept: (r) => (r === "GET shop/orders/o1" && time.abort(), undefined) });
  assert.match((await late.shop.orders(2, time.signal))[1]!.error!, /ran out of time/);
});

test("an empty answer means that the site changed", async () => {
  const search = (path: string, data: unknown) =>
    fakeSite({ signedIn: false, intercept: (r) => (r === `GET guest/${path}` ? json(data) : undefined) }).shop.search(["а"], { limit: 5, page: 1, sort: "relevance" });
  await assert.rejects(search("initial-data", null), SiteChanged);
  await assert.rejects(search("markets/73", null), SiteChanged);
  await assert.rejects(search("shop/products", null), SiteChanged);
  await assert.rejects(search("shop/products", { data: [null] }), SiteChanged);
  assert.equal((await search("shop/products", { data: [{ id: "a", title: 5 }] })).results.length, 1);
});

test("a missing quantity is an error for goods in the cart and unknown for goods set aside", async () => {
  const answer = (products: object[], unavailable_products: object[]) =>
    fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { market: { id: 22 }, products, unavailable_products } }) : undefined) }).shop.cart();
  await assert.rejects(answer([{ id: "a", title: "A" }], []), SiteChanged);
  await assert.rejects(answer([{ title: "A", basket: { qty: 1 } }], []), SiteChanged);
  assert.equal((await answer([], [{ id: "a", title: "A" }])).unavailable![0]!.quantity, undefined);
  // Kilograms must not pass for packs.
  assert.equal((await answer([{ id: "a", title: "A", short_name_uom: "КГ", basket: { qty: 2.4 } }], [])).items[0]!.quantity, undefined);
});

test("control characters never leave an address", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET addresses" ? json([{ id: "x", formatted: "Минск\u001b[31m", market_id: 1 }]) : undefined) });
  assert.doesNotMatch(JSON.stringify(await shop.deliveryAddress()), /\\u001b/);
});

test("an empty order or one without product ids is a broken order", async () => {
  const { shop } = fakeSite({
    intercept: (r) =>
      r === "GET shop/v2/orders" ? json({ data: [{ id: "o1" }, { id: "empty" }, { id: "noid" }] })
      : r === "GET shop/orders/empty" ? new Response("")
      : r === "GET shop/orders/noid" ? json({ basket: { products: [{ title: "A" }] } })
      : undefined,
  });
  assert.deepEqual((await shop.orders(3)).map((o) => [o.status, Boolean(o.error)]), [["ready", false], [undefined, true], [undefined, true]]);
});

test("a limit in kilograms does not pass for packs when the pack size is unknown", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET guest/shop/products/x" ? json({ id: "x", title: "X", short_name_uom: "КГ", markets: [{ id: 22, proposal: { price: 1, max_qty: 40 } }] }) : undefined) });
  const { product } = await shop.product("x");
  assert.deepEqual([product.maxQuantity, product.available], [undefined, true]);
});

test("prices of many products are read one by one, a missing one keeps the others", async () => {
  const { shop, seen } = fakeSite();
  const { products, note } = await shop.products(["a", "nope", "card"]);
  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.price)), [2.5, 404, 5]);
  assert.equal(note, undefined);
  assert.equal(seen.filter((s) => s.request === "GET shop/basket").length, 1);
  const coded = fakeSite({ intercept: (r) => (r === "GET guest/shop/products/a" ? json(product("a", {}, { barcode: "4810000000011" })) : undefined) });
  const [first] = (await coded.shop.products(["a"])).products;
  assert.deepEqual(first && "value" in first && first.value.barcodes, ["4810000000011"]);
});

test("the fee of a cart is what the site charges for it", async () => {
  const fees = async (products_total: unknown, delivery_cost: unknown, freeFrom: unknown = 60) => {
    const data = { market: { id: 22 }, address: { id: "home" }, products: [{ ...product("a"), markets: [], basket: { qty: 1 } }], products_total, package_cost: 0.5, delivery_cost };
    const { shop } = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data, current_free_delivery_min_total: freeFrom }) : undefined) });
    const { deliveryPrice, toFreeDelivery, withDelivery }: Record<string, unknown> = forCheckout(shop, await shop.cart());
    return [deliveryPrice, toFreeDelivery, withDelivery];
  };
  assert.deepEqual(await fees(40.5, 5), [5, 20, 45]);
  assert.deepEqual(await fees(70.5, 0), [0, undefined, 70]);
  // The bag may be what makes it free.
  assert.deepEqual(await fees(60.2, 0), [0, undefined, 59.7]);
  // Heavy orders are charged for whatever they cost.
  assert.deepEqual(await fees(70.5, 7), [7, undefined, 77]);
  // Unknown is not free, and text is not added to a number.
  for (const cost of [null, "5.00", undefined]) assert.deepEqual(await fees(40.5, cost, "60"), [undefined, undefined, undefined]);
  for (const cost of [null, undefined]) assert.deepEqual(await fees(70.5, cost), [undefined, undefined, undefined]);
  assert.deepEqual(await fees(null, 5), [undefined, undefined, undefined]);
  assert.match(fakeSite().shop.checkout, /sign in at cartUrl with the same phone number/);
  const text = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: "5.00" }, current_free_delivery_min_total: "60", regular_delivery_cost: "5.00" }) : undefined) });
  assert.equal(await text.shop.delivery(), null);
});

test("delivery terms do not show the free delivery of another cart as the price", async () => {
  assert.deepEqual(await fakeSite().shop.delivery(), { price: 5, freeFrom: 60 });
  assert.equal(await fakeSite({ address: false }).shop.delivery(), null);
  const free = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: 0 }, current_free_delivery_min_total: 60 }) : undefined) });
  assert.deepEqual(await free.shop.delivery(), { price: undefined, freeFrom: 60 });
  const known = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: 0 }, current_free_delivery_min_total: 60, regular_delivery_cost: 5 }) : undefined) });
  assert.deepEqual(await known.shop.delivery(), { price: 5, freeFrom: 60 });
  // No level is not a level of zero, or every delivery would be free.
  for (const level of [null, 0]) {
    const none = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: 5 }, current_free_delivery_min_total: level }) : undefined) });
    assert.deepEqual([await none.shop.delivery(), (await none.shop.cart()).delivery], [{ price: 5, freeFrom: undefined }, { price: 5, freeFrom: undefined }]);
  }
});

test("a product is found by barcode only if the code is equal", async () => {
  const hits = [product("a", {}, { barcode: "4810000000011" }), product("b", {}, { barcode: "4810000000028" })];
  const { shop, seen } = fakeSite({ intercept: (r) => (r === "GET guest/shop/products" ? json({ data: hits }) : undefined) });
  const outcomes = await shop.byBarcode([["4810000000028"], ["4810000000035"]]);
  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["b", undefined]);
  assert.deepEqual(seen.filter((s) => s.request === "GET guest/shop/products").map((s) => s.query.get("search")), ["4810000000028", "4810000000035"]);
});

test("a new product is added first, then gets its amount in the site's units", async () => {
  const site = fakeSite({ cart: { a: 1 } });
  const outcomes = await site.shop.put([{ id: "banana", quantity: 3, packKg: 1.1 }, { id: "a", quantity: 4 }], await site.shop.cart());
  assert.ok(outcomes.every((o) => !("error" in o)));
  // 3 * 1.1 is not exact in floating point.
  assert.deepEqual(site.cart, { a: 4, banana: 3.3 });
  assert.deepEqual(site.writes(), ["POST shop/basket/products", "POST shop/basket/products/banana", "POST shop/basket/products/a"]);
});

test("one new pack needs one request, if the site shows that it is in the cart", async () => {
  const site = fakeSite({ cart: {} });
  await site.shop.put([{ id: "banana", quantity: 1, packKg: 1.1 }, { id: "few", quantity: 1 }], await site.shop.cart());
  assert.deepEqual([site.cart, site.writes().length], [{ banana: 1.1, few: 1 }, 2]);
  // Another product with the same amount proves nothing, and neither does an answer without the cart.
  const other = fakeSite({ cart: { banana: 3 } });
  await other.shop.put([{ id: "few", quantity: 3 }], await other.shop.cart());
  assert.deepEqual([other.cart, other.writes().length], [{ banana: 3, few: 3 }, 2]);
  const silent = fakeSite({ cart: {}, intercept: (r) => (r === "POST shop/basket/products" ? (silent.cart.few = 1, json({})) : undefined) });
  await silent.shop.put([{ id: "few", quantity: 1 }], await silent.shop.cart());
  assert.deepEqual(silent.writes(), ["POST shop/basket/products", "POST shop/basket/products/few"]);
});

test("a refused product does not stop the others, a lost answer does", async () => {
  const refused = fakeSite({ intercept: (r) => (r === "POST shop/basket/products/few" ? json({ message: "Нельзя" }, 422) : undefined) });
  const first = await refused.shop.put([{ id: "few", quantity: 3 }, { id: "banana", quantity: 1, packKg: 1.1 }], await refused.shop.cart());
  assert.deepEqual(first.map((o) => ("error" in o ? o.error.siteMessage : "ok")), ["Нельзя", "ok"]);

  const lost = fakeSite({ intercept: (r) => { if (r === "POST shop/basket/products") throw new Error("reset"); return undefined; } });
  const second = await lost.shop.put([{ id: "few", quantity: 3 }, { id: "a", quantity: 2 }], await lost.shop.cart());
  assert.deepEqual(second.map((o) => ("error" in o ? o.error.constructor.name : "ok")), ["Unreachable", "NotAttempted"]);
  assert.deepEqual(lost.writes(), ["POST shop/basket/products"]);
});

test("goods in the cart and goods set aside are removed where they are", async () => {
  const site = fakeSite({ cart: { a: 1, card: 2 }, setAside: ["gone"] });
  await site.shop.remove(["a", "gone"], await site.shop.cart());
  assert.deepEqual([site.cart, site.setAside], [{ card: 2 }, []]);
  assert.deepEqual(site.writes(), ["DELETE shop/basket/products/a", "DELETE shop/basket/unavailable-products/gone"]);
});

test("a cart without a store cannot be filled, bags are marked", async () => {
  assert.equal((await fakeSite({ market: false }).shop.cart()).addressRequired, true);
  assert.equal((await fakeSite().shop.cart()).addressRequired, undefined);
  assert.equal((await fakeSite().shop.product("bag")).product.bag, true);
});

test("an address is chosen by its id and store, as on the site", async () => {
  const { shop, seen, writes } = fakeSite();
  await shop.chooseAddress("work");
  const patch = seen.find((s) => s.request.startsWith("PATCH"))!;
  assert.deepEqual([patch.body, patch.query.get("market_id")], [{ market_id: 25, address_id: "work", payment_method: "online" }, "25"]);
  await assert.rejects(shop.chooseAddress("nope"), /no saved address/);
  await assert.rejects(shop.chooseAddress("bad"), /has no store/);
  assert.equal(writes().length, 1);
});
