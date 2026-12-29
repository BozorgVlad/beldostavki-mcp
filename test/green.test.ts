import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBasket } from "../src/basket.js";
import { SiteApi } from "../src/stores/site-api.js";
import { LoginRequired, SiteChanged, Unreachable } from "../src/errors.js";
import { GREEN, Green } from "../src/stores/green.js";
import { searchView } from "../src/stores/view.js";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const product = (id: number, extra: object = {}) => ({
  id,
  title: `Товар ${id} `,
  unit: "piece",
  weightStep: null,
  limitInOrder: null,
  storeProduct: { price: 300, priceWithSale: 250, isActive: true },
  ...extra,
});

/** Imitates what the live site was seen doing on 2026-12-23. */
interface Options {
  address?: boolean;
  signedIn?: boolean;
  zoneStore?: number | null;
  user?: object;
  /** Return a response, or throw, to replace the normal answer. `site.cart` may be changed meanwhile. */
  intercept?: (request: string, site: { cart: { productId: number; quantity: number }[] }, body: any) => Response | undefined;
}
function fakeSite({ address = true, signedIn = true, zoneStore = 21, user = {}, intercept }: Options = {}) {
  const catalog: Record<number, any> = {
    1: product(1),
    2: product(2, { unit: "weight", weightStep: 900, storeProduct: { price: 899, priceWithSale: 899, isActive: true } }),
    6: product(6, { storeProduct: { price: 1839, priceWithSale: 1839, isActive: true, bonusCardDiscountPrice: 1287, bonusCardDiscountSale: 30 }, filters: [{ key: "discount" }] }),
    7: product(7, { title: undefined, storeProduct: { isActive: true } }),
    4: product(4, { storeProduct: { price: 1, priceWithSale: 1, isActive: false } }),
    99: product(99, { title: "Пакет-майка (39/9,5-60,23мкм) белый", categoriesIds: [905], storeProduct: { price: 29, priceWithSale: 29, isActive: true } }),
  };
  // The site adds a bag by itself.
  const site = { cart: [{ productId: 1, quantity: 1 }, { productId: 99, quantity: 1 }] };
  const seen: { method: string; path: string; query: URLSearchParams; cookie?: string; body: any }[] = [];

  const fetchFn = (async (url: URL, init: RequestInit) => {
    const u = new URL(url);
    const path = u.host === "sort.diginetica.net" ? "SEARCH" : u.pathname.replace("/api/v1/", "");
    const cookie = (init.headers as Record<string, string>).Cookie;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    seen.push({ method: init.method!, path, query: u.searchParams, cookie, body });
    if (!["SEARCH", "stores"].includes(path) && !path.startsWith("products") && !path.startsWith("zones") && !cookie) {
      return json({ status: 401, errors: [{ message: "Unauthorized" }] }, 401);
    }
    const replaced = intercept?.(`${init.method} ${path}`, site, body);
    if (replaced) return replaced;
    switch (`${init.method} ${path}`) {
      case "GET users/me":
        // The store saved with the address is stale: the zone decides.
        return json({ deliveryTypeId: "courier", deliveryAddressId: 7, deliveryAddress: address ? { storeId: 2, locality: "Минск", street: "улица", build: "1", lat: 53.9, lon: 27.5 } : null, ...user });
      case "GET users/me/delivery-addresses":
        return json([{ id: 7, storeId: 2, locality: "Минск", street: "улица", build: "1", apartment: "5", entrance: 2, intercom: "СЕКРЕТ", lat: 53.9, lon: 27.5 }]);
      case "GET zones/by-geo/53.9/27.5":
        return zoneStore ? json({ id: 77, name: "Ближняк", storeId: zoneStore }) : json({ status: 404, errors: [{ field: "lat", message: "ZONE_NOT_FOUND" }] }, 404);
      case "GET stores":
        return json([{ id: 2, name: "Green-2" }, { id: 21, name: "Green-11", additionalAddressInfo: "пр. Партизанский 182" }]);
      case "GET SEARCH":
        // 404 is in the search index but not in the store.
        return json({ totalHits: 9, products: [{ id: "2", price: "0.01" }, { id: "404", price: "1" }, { id: "1", price: "0.01" }] });
      case "GET products":
        return json({ items: u.searchParams.getAll("ids[]").map(Number).filter((id) => catalog[id]).map((id) => catalog[id]) });
      case "GET carts/":
        return json({ id: 5, cartProducts: site.cart });
      case "PUT carts/5/products":
        site.cart = body.products;
        return json({});
      case "PATCH users/me":
        return json({});
      case "GET carts/5/products":
        return json(site.cart.map((l) => catalog[l.productId]).filter(Boolean));
      case "GET orders":
        return json({
          items: [
            { id: 1, isOffline: true, resultSum: 0, submitDateTime: "2026-11-08T22:30:00Z", phoneNumber: "СЕКРЕТ", receiverName: "СЕКРЕТ", shortProducts: [{ ...catalog[2], orderDetail: { quantity: 2 } }] },
          ],
        });
    }
    return json({ status: 404, errors: [{ message: "NOT_FOUND" }] }, 404);
  }) as unknown as typeof fetch;

  const shop = new Green(new SiteApi(GREEN, () => (signedIn ? "Authorization=user" : undefined), fetchFn));
  return { shop, seen, site, writes: () => seen.filter((s) => s.method !== "GET") };
}

const options = { limit: 5, page: 1, sort: "relevance" as const };
const productsOf = (r: { results: unknown[] }) => (r.results[0] as { products: any[] }).products;

test("search takes the order from the engine, prices from the store of the address", async () => {
  const { shop, seen } = fakeSite();
  const answer = await shop.search(["товар"], options);
  assert.equal(answer.note, undefined);
  const products = productsOf(answer);
  assert.deepEqual(products.map((p) => p.id), ["2", "1"]);
  assert.deepEqual([products[0].byWeight, products[0].price, products[0].packKg, products[0].packPrice], [true, 8.99, 0.9, 8.09]);
  assert.deepEqual([products[1].price, products[1].oldPrice], [2.5, 3]);
  assert.equal(seen.find((s) => s.path === "products")!.query.get("storeId"), "21");
  assert.ok(seen.filter((s) => ["SEARCH", "products"].includes(s.path)).every((s) => !s.cookie));
});

test("price sorts are passed on, rating is admitted as unsupported", async () => {
  const { shop, seen } = fakeSite();
  assert.equal((await shop.search(["товар"], { ...options, sort: "cheap" })).sortApplied, undefined);
  assert.equal(seen.find((s) => s.path === "SEARCH")!.query.get("sort"), "PRICE_ASC");
  assert.equal((await shop.search(["товар"], { ...options, sort: "rating" })).sortApplied, "relevance");
});

test("the card price is always separate, even when a card is linked", async () => {
  for (const bonusCards of [[], [{}]]) {
    const { shop } = fakeSite({
      user: { bonusCards },
      intercept: (r) => (r === "GET SEARCH" ? json({ totalHits: 1, products: [{ id: "6" }] }) : undefined),
    });
    const [p] = productsOf(await shop.search(["товар"], options));
    assert.deepEqual([p.price, p.priceWithCard], [18.39, 12.87]);
  }
});

test("without a login or an address, search says whose prices these are", async () => {
  assert.match((await fakeSite({ signedIn: false }).shop.search(["товар"], options)).note!, /default store/);
  assert.match((await fakeSite({ address: false }).shop.search(["товар"], options)).note!, /address/);
  for (const site of [{ signedIn: false }, { address: false }]) {
    const { shop } = fakeSite(site);
    for (const { note } of [await shop.search(["товар"], options), await shop.products(["1"])]) assert.match(note!, /may differ at the user's address/);
  }
  assert.equal((await fakeSite().shop.products(["1"])).note, undefined);
});

test("the cart keeps bags apart and hides the address", async () => {
  const cart = await fakeSite().shop.cart();
  assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.sum]), [["1", 1, 2.5]]);
  assert.deepEqual(cart.bags, [{ id: "99", name: "Пакет-майка (39/9,5-60,23мкм) белый", quantity: 1, sum: 0.29 }]);
  assert.equal(cart.goodsTotal, 2.5);
  assert.equal(cart.delivery, null);
  assert.match(fakeSite().shop.checkout, /same phone number.*header.*browser is not empty.*private window/);
  assert.doesNotMatch(JSON.stringify(cart), /улица/);
  await assert.rejects(fakeSite({ signedIn: false }).shop.cart(), LoginRequired);
});

test("orders mark in-store purchases and never show the receiver", async () => {
  const orders = await fakeSite().shop.orders(3);
  assert.deepEqual(orders[0], { date: "2026-11-09", kind: "in-store purchase", status: undefined, goodsTotal: undefined, products: [{ id: "2", name: "Товар 2", quantity: 2 }] });
  assert.doesNotMatch(JSON.stringify(orders), /СЕКРЕТ/);
});

test("the address tool hides the intercom code", async () => {
  const view = await fakeSite().shop.deliveryAddress();
  assert.match(JSON.stringify(view), /Минск, улица, 1, кв\. 5/);
  assert.doesNotMatch(JSON.stringify(view), /СЕКРЕТ/);
});

test("a failed zone lookup is an error, not a quiet switch to another store", async () => {
  const { shop } = fakeSite({ intercept: (r) => { if (r.startsWith("GET zones")) throw new Error("reset"); return undefined; } });
  await assert.rejects(shop.search(["товар"], options), Unreachable);
});

test("a cart with an unknown price has no total", async () => {
  const { shop } = fakeSite({ intercept: (r, site) => { if (r === "GET carts/") site.cart = [{ productId: 1, quantity: 1 }, { productId: 7, quantity: 1 }]; return undefined; } });
  const cart = await shop.cart();
  assert.equal(cart.goodsTotal, undefined);
  assert.match(cart.note!, /no total/);
});

test("a card gives the limit in packs, and a missing product is said plainly", async () => {
  const { shop } = fakeSite({
    intercept: (r) =>
      r === "GET products/5" ? json(product(5, { unit: "weight", weightStep: 1500, limitInOrder: 4500 })) : r === "GET products/3" ? json(product(3, { limitInOrder: 5 })) : undefined,
  });
  assert.equal((await shop.product("5")).product.maxQuantity, 3);
  assert.equal((await shop.product("3")).product.maxQuantity, 5);
  await assert.rejects(shop.product("404"), /no such product/);
});

test("pickup uses its own store, an address outside the zones keeps the saved one", async () => {
  const pickup = fakeSite({ user: { deliveryTypeId: "take_away", pickUpStoreId: 21 }, zoneStore: 2 });
  const view = await pickup.shop.deliveryAddress();
  assert.deepEqual([view.type, view.active, view.branch], ["pickup", null, "пр. Партизанский 182"]);
  await pickup.shop.search(["товар"], options);
  assert.equal(pickup.seen.find((s) => s.path === "products")!.query.get("storeId"), "21");

  const outside = fakeSite({ zoneStore: null });
  await outside.shop.search(["товар"], options);
  assert.equal(outside.seen.find((s) => s.path === "products")!.query.get("storeId"), "2");
});

test("an active address missing from the saved list still has its id", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET users/me/delivery-addresses" ? json([]) : undefined) });
  assert.equal((await shop.deliveryAddress()).active!.id, "7");
});

test("a pack range is said once", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET products/2" ? json(product(2, { unit: "weight", weightStep: 2000, volume: "фасовка:1,5-2кг" })) : undefined) });
  const view = searchView((await shop.product("2")).product);
  assert.deepEqual([view.pack, view.size], ["1.5-2 kg", undefined]);
});

test("goods the store ran out of are apart from the cart", async () => {
  const { shop } = fakeSite({ intercept: (r, site) => { if (r === "GET carts/") site.cart = [{ productId: 1, quantity: 1 }, { productId: 4, quantity: 2 }, { productId: 404, quantity: 1 }]; return undefined; } });
  const cart = await shop.cart();
  assert.deepEqual(cart.items.map((i) => i.id), ["1"]);
  assert.deepEqual(cart.unavailable!.map((i) => [i.id, i.quantity, i.available]), [["4", 2, false], ["404", 1, false]]);
  assert.equal(cart.goodsTotal, 2.5);
});

test("a cart line without a quantity is an error, not a null", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET carts/" ? json({ id: 5, cartProducts: [{ productId: 1 }] }) : undefined) });
  await assert.rejects(shop.cart(), SiteChanged);
});

test("one broken order keeps the others, bags are left out", async () => {
  const bag = product(99, { title: "Пакет-майка", categoriesIds: [905] });
  const { shop } = fakeSite({ intercept: (r) => (r === "GET orders" ? json({ items: [{ id: 1, submitDateTime: "2026-11-08T22:30:00Z" }, { id: 2, shortProducts: [product(1), bag] }] }) : undefined) });
  const orders = await shop.orders(2);
  assert.deepEqual([orders[0]!.date, orders[0]!.status, orders[0]!.products], ["2026-11-09", undefined, undefined]);
  assert.match(orders[0]!.error!, /no shortProducts/);
  assert.deepEqual(orders[1]!.products!.map((p) => p.id), ["1"]);
});

test("control characters never leave an address", async () => {
  const { shop } = fakeSite({ intercept: (r) => (r === "GET users/me/delivery-addresses" ? json([{ id: 7, locality: "Минск\u001b[31m" }]) : undefined) });
  assert.doesNotMatch(JSON.stringify(await shop.deliveryAddress()), /\\u001b/);
});

test("ids and quantities are checked, not passed on as they are", async () => {
  const { shop } = fakeSite({
    intercept: (r) =>
      r === "GET carts/" ? json({ id: 5, cartProducts: [{ productId: "1", quantity: 1 }] })
      : r === "GET carts/5/products" ? json([product(1)])
      : r === "GET products/5" ? json(product(5, { unit: "weight", limitInOrder: 4500 }))
      : r === "GET orders" ? json({ items: [{ shortProducts: [{ ...product(1), orderDetail: { quantity: null } }] }, { shortProducts: [{ title: "A" }] }] })
      : undefined,
  });
  assert.equal((await shop.cart()).goodsTotal, 2.5);
  // Grams must not pass for packs.
  assert.equal((await shop.product("5")).product.maxQuantity, undefined);
  const orders = await shop.orders(2);
  assert.equal(orders[0]!.products![0]!.quantity, undefined);
  assert.match(orders[1]!.error!, /no product id/);
});

test("prices of many products take one request, a missing one is named", async () => {
  const { shop, seen } = fakeSite();
  const { products } = await shop.products(["2", "404", "1"]);
  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.id)), ["2", 404, "1"]);
  assert.equal(seen.filter((s) => s.path.startsWith("products")).length, 1);
  assert.equal(seen.find((s) => s.path === "products")!.query.get("storeId"), "21");
  assert.equal(await shop.delivery(), null);
});

test("barcodes come from the card, and only an equal one counts", async () => {
  const card = product(1, { gtin: "4810000000011", barcodes: [{ code: "4810000000028" }, { code: "2200000000019" }] });
  const { shop, seen } = fakeSite({
    intercept: (r) => (r === "GET SEARCH" ? json({ products: [{ id: "1" }] }) : r === "GET products/1" ? json(card) : undefined),
  });
  for (let i = 0; i < 2; i++) assert.deepEqual(await shop.barcodes(["1"]), [{ value: ["4810000000011", "4810000000028"] }]);
  assert.equal(seen.filter((r) => r.path === "products/1").length, 1);
  const outcomes = await shop.byBarcode([["4810000000028"], ["4810000000035"]]);
  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["1", undefined]);
});

test("a write sends the whole cart with bags, read just before it", async () => {
  // Another device adds a product after the cart was shown.
  const { shop, seen, site } = fakeSite();
  const before = await shop.cart();
  site.cart.push({ productId: 6, quantity: 3 });
  const outcomes = await shop.put([{ id: "2", quantity: 2, packKg: 0.9 }, { id: "1", quantity: 5 }], before);
  assert.deepEqual(outcomes.map((o) => "error" in o), [false, false]);
  // Packs, not kilograms.
  assert.deepEqual(site.cart, [{ productId: 1, quantity: 5 }, { productId: 99, quantity: 1 }, { productId: 6, quantity: 3 }, { productId: 2, quantity: 2 }]);
  assert.deepEqual(seen.slice(-2).map((s) => `${s.method} ${s.path}`), ["GET carts/", "PUT carts/5/products"]);
  await shop.remove(["1", "6"], await shop.cart());
  assert.deepEqual(site.cart.map((l) => l.productId), [99, 2]);
});

test("a cart that cannot be read whole, or belongs to a placed order, is never written", async () => {
  for (const answer of [{ id: 5, status: "edit", cartProducts: [] }, { id: 5 }, { id: 5, cartProducts: [{ productId: 1 }] }, { cartProducts: [] }]) {
    const { shop, writes } = fakeSite({ intercept: (r) => (r === "GET carts/" ? json(answer) : undefined) });
    const outcomes = await shop.put([{ id: "2", quantity: 1 }, { id: "1", quantity: 1 }], { items: [], cartUrl: "" });
    assert.deepEqual(outcomes.map((o) => "error" in o), [true, true]);
    assert.equal(writes().length, 0);
  }
});

test("a cart without an address cannot be filled, bags are marked", async () => {
  assert.equal((await fakeSite({ address: false }).shop.cart()).addressRequired, true);
  assert.equal((await fakeSite().shop.cart()).addressRequired, undefined);
  const { products } = await fakeSite().shop.products(["99", "1"]);
  assert.deepEqual(products.map((o) => "value" in o && o.value.bag), [true, undefined]);
});

test("an address is chosen with the store of its zone, pickup becomes delivery", async () => {
  const { shop, writes } = fakeSite({ user: { deliveryTypeId: "take_away", pickUpStoreId: 2 } });
  await shop.chooseAddress("7");
  assert.deepEqual(writes().map((s) => [s.path, s.body]), [["users/me", { deliveryAddressId: 7, deliveryTypeId: "courier", pickUpStoreId: 21 }]]);
  await assert.rejects(shop.chooseAddress("8"), /no saved address/);
  const express = fakeSite({ user: { deliveryTypeId: "express" } });
  await express.shop.chooseAddress("7");
  assert.equal(express.writes()[0]!.body.deliveryTypeId, "express");
});

test("the next page starts after the products of this one", async () => {
  const { shop, seen } = fakeSite();
  await shop.search(["а"], { ...options, page: 3 });
  assert.equal(seen.find((s) => s.path === "SEARCH")!.query.get("offset"), "10");
});

test("the delivery terms come from the profile, in roubles", async () => {
  const terms = (deliveryType: object, user = {}) => fakeSite({ user: { deliveryType, ...user } }).shop.delivery();
  const live = { deliveryCost: 499, reducedCost: 0, reducedCostLevel: 5500, freeDeliveryLevel: 0 };
  assert.deepEqual(await terms(live), { price: 4.99, freeFrom: 55 });
  assert.deepEqual((await fakeSite({ user: { deliveryType: live } }).shop.cart()).delivery, { price: 4.99, freeFrom: 55 });
  assert.deepEqual(await terms({ ...live, freeDeliveryLevel: 4000 }), { price: 4.99, freeFrom: 40 });
  assert.deepEqual(await terms({ ...live, reducedCostLevel: 0 }), { price: 4.99, freeFrom: undefined });
  // A reduced price is not a free delivery, and one price would be wrong.
  assert.equal(await terms({ ...live, reducedCost: 199 }), null);
  assert.equal(await terms(live, { deliveryTypeId: "take_away", pickUpStoreId: 2 }), null);
  assert.equal(await terms(live, { deliveryAddress: null }), null);
});

test("Green refuses a stale change to a line edited by another device", async () => {
  const { shop, site, writes } = fakeSite();
  const before = await shop.cart();
  site.cart[0]!.quantity = 4;
  for (const result of [await shop.remove(["1"], before), await shop.put([{ id: "1", quantity: 2 }], before)]) {
    assert.ok("error" in result[0]!);
  }
  assert.equal(writes().length, 0);
});

test("a product found by its barcode is not searched for again, but its price is read again", async () => {
  let price = 250;
  let sold = true;
  const card = () => product(1, { gtin: "4810000000011", storeProduct: { price, priceWithSale: price, isActive: true } });
  const { shop, seen } = fakeSite({
    intercept: (r) => {
      if (r === "GET SEARCH") return json({ products: [{ id: "1" }] });
      if (r === "GET products/1") return json(card());
      return r === "GET products" ? json({ items: sold ? [card()] : [] }) : undefined;
    },
  });
  const ask = async () => {
    const from = seen.length;
    const [outcome] = await shop.byBarcode([["4810000000011"]]);
    return { price: outcome && "value" in outcome ? outcome.value?.price : outcome, paths: seen.slice(from).map((r) => r.path).filter((path) => /^(SEARCH|products)/.test(path)) };
  };
  assert.deepEqual(await ask(), { price: 2.5, paths: ["SEARCH", "products/1"] });
  price = 300;
  assert.deepEqual(await ask(), { price: 3, paths: ["products"] });
  // The product may have got another id.
  sold = false;
  assert.deepEqual(await ask(), { price: 3, paths: ["products", "SEARCH", "products/1"] });
});

test("one comparison reads the account once, the next one reads it again", async () => {
  const { shop, seen } = fakeSite();
  const profiles = () => seen.filter((r) => r.path === "users/me").length;
  for (const expected of [1, 2]) {
    const once = shop.forOneComparison();
    await once.products(["1"]);
    await once.delivery();
    await once.search(["a"], options);
    assert.equal(profiles(), expected);
  }
  await shop.products(["1"]);
  await shop.products(["1"]);
  assert.equal(profiles(), 4, "without a comparison the account is read every time");
});

test("a failed read of the account is not kept for the comparison", async () => {
  let down = true;
  const { shop } = fakeSite({ intercept: (r) => (down && r === "GET users/me" ? json({}, 500) : undefined) });
  const once = shop.forOneComparison();
  await assert.rejects(once.products(["1"]));
  down = false;
  assert.equal((await once.products(["1"])).products.length, 1);
});

test("compare_basket asks Green for the account and the zone once", async () => {
  const { shop, seen } = fakeSite();
  const items = [{ name: "a", picks: [{ store: "green" as const, id: "1", quantity: 1, match: "exact" as const }] }, { name: "b", picks: [] }];
  const memory = { read: () => [], change: () => {} };
  const preferences = { read: () => ({ rules: [], substitutes: [] }), change: () => {} };
  await compareBasket(new Map([["green", shop]]), items, new AbortController().signal, { memory, preferences } as any);
  assert.deepEqual(seen.map((r) => r.path).filter((path) => /^(users|zones)/.test(path)), ["users/me", "zones/by-geo/53.9/27.5"]);
});
