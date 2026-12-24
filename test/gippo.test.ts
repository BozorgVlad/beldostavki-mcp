import assert from "node:assert/strict";
import { test } from "node:test";
import { GIPPO, SiteApi } from "../src/stores/site-api.js";
import { LoginRequired, SiteChanged } from "../src/errors.js";
import { Gippo } from "../src/stores/gippo.js";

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
    sale: product("sale", { price: 4, max_qty: 9, is_loyalty_promo: false, promo_price_before: "5.00" }),
    gone: product("gone", null, { breadcrumbs: [], properties: { grossWeight: { value: 0.52 } } }),
    bag: product("bag", { price: 0.5, max_qty: 9 }, { is_package: true }),
  };
  const state = { cart: { ...cart }, setAside: [...setAside], marketId: 22 };
  const seen: { request: string; query: URLSearchParams; auth?: string; body: any }[] = [];
  // Prices exist only for the store that was asked for.
  const inStore = (id: string, marketId: number) => {
    const { offer, ...p } = catalog[id];
    return { ...p, markets: offer ? [{ id: marketId, proposal: offer }] : [] };
  };
  const basket = () => {
    const products = Object.entries(state.cart).map(([id, qty]) => ({ ...inStore(id, state.marketId), basket: { qty, total_price: Math.round(qty * (catalog[id].offer?.price ?? 0) * 100) / 100 } }));
    return {
      data: {
        market: market ? { id: state.marketId, title: "ГИППО Горецкого", address: "ул. Горецкого, 2" } : null,
        address: market && address ? { id: "home", formatted: "Минск, улица, 1", flat: "5", code: "СЕКРЕТ", phone_number: "СЕКРЕТ" } : null,
        products,
        unavailable_products: state.setAside.map((id) => inStore(id, state.marketId)),
        products_total: 10, total_discount: 0, delivery_cost: 5, package_cost: state.cart.bag ? 0.5 : 0, gross_weight: 2, total: 15,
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
    seen.push({ request, query: u.searchParams, ...(auth ? { auth } : {}), body });
    if (!path.startsWith("guest/") && auth !== "Bearer good") return json({ message: "Unauthenticated." }, 401);
    const replaced = intercept?.(request);
    if (replaced) return replaced;
    const marketId = Number(u.searchParams.get("market_id"));
    switch (request) {
      case "GET guest/initial-data": return json({ market_id: 73 });
      case "GET guest/markets/73": return json({ id: 73, title: "ГИППО  Рокоссовского", address: "пр-т Рокоссовского, 2" });
      case "GET guest/shop/products": return json({ data: ["banana", "card", "sale", "gone"].map((id) => inStore(id, marketId)), meta: { total: 9 } });
      case "GET shop/basket": return json(basket());
      case "POST shop/basket/products":
        state.cart[body.id] = Number(catalog[body.id].pass_scales_step) || 1;
        return json(basket());
      case "GET addresses":
        return json([{ id: "home", formatted: "Минск, улица, 1", flat: "5", code: "СЕКРЕТ", entrance: "СЕКРЕТ", phone_number: "СЕКРЕТ", addressee: "СЕКРЕТ", market_id: "22" }, { id: "work", locality: "Минск", street: "другая", house: "3", market_id: 25 }, { id: "bad", formatted: "Минск", market_id: null }]);
      case "PATCH shop/v2/basket":
        state.marketId = body.market_id;
        return json(basket());
      case "GET shop/v2/orders": return json({ data: [{ id: "o1", is_delivery: true }, { id: "o2", is_delivery: false }] });
      case "GET shop/orders/o1":
        return json({ id: "o1", number: "77", status: "ready", created_at: "2026-11-08T22:30:00Z", basket: { address: { phone_number: "СЕКРЕТ" }, products_total: 12, products: [
          { ...inStore("banana", 22), basket: { qty: 2.13 } }, { ...inStore("a", 22), basket: { qty: 3 } }, { ...inStore("bag", 22), basket: { qty: 1 } }] } });
    }
    const [, method, id] = /^(GET|POST|DELETE) .*\/([^/]+)$/.exec(request) ?? [];
    if (path.startsWith("guest/shop/products/") && id && catalog[id]) return json(inStore(id, marketId));
    if (path.startsWith("shop/basket/products/") && id) {
      if (method === "DELETE") delete state.cart[id];
      else if (!(id in state.cart)) return json({ message: "Нет в корзине" }, 404);
      else state.cart[id] = body.qty;
      return json(basket());
    }
    if (path.startsWith("shop/basket/unavailable-products/")) {
      state.setAside = state.setAside.filter((x) => x !== id);
      return json(basket());
    }
    return json({ message: "No query results for model" }, 404);
  }) as unknown as typeof fetch;

  const shop = new Gippo(new SiteApi(GIPPO, () => (signedIn ? "good" : undefined), fetchFn));
  return { shop, seen, state, writes: () => seen.filter((s) => !s.request.startsWith("GET")).map((s) => s.request) };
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
});

test("the cart counts packs, keeps bags apart and hides the address", async () => {
  const { shop } = fakeSite({ cart: { a: 1, banana: 2.2, bag: 1 }, setAside: ["gone"] });
  const cart = await shop.cart();
  assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.approx]), [["a", 1, undefined], ["banana", 2, true]]);
  assert.deepEqual(cart.bags, [{ name: "Товар bag", quantity: 1, sum: 0.5 }]);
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
  const view = await fakeSite().shop.deliveryAddress!();
  assert.match(JSON.stringify(view), /Минск, улица, 1, кв\. 5/);
  assert.doesNotMatch(JSON.stringify(view), /СЕКРЕТ/);
  await assert.rejects(fakeSite({ signedIn: false }).shop.deliveryAddress!(), LoginRequired);
});

test("a changed answer is an error, not an empty cart", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: {} }) : undefined) });
  await assert.rejects(shop.cart(), SiteChanged);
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
  assert.doesNotMatch(JSON.stringify(await shop.deliveryAddress!()), /\\u001b/);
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
