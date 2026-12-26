import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LoginRequired, SiteChanged } from "../src/errors.js";
import { EdostavkaApi } from "../src/stores/edostavka-api.js";
import { Edostavka } from "../src/stores/edostavka.js";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

/** Field formats of the live site on 2026-12-24. */
const sourCream = {
  productId: 1357000, productName: "Сметана Брест-Литовск 20%, 380 г", packagingInfo: "", soldByWeight: false,
  price: { basePrice: 3.81, discountedPrice: 3.81, measurePrice: "10.03" },
  restInformation: { isAvailable: true, deliveryCountMax: 1009 },
  productRating: { productRating: 5, productRatingCount: 97 },
  quantityInfo: { quantityInBasket: 0, startOrderFrom: 1, division: 1, measure: "шт" },
  legalInfo: { trademarkName: "Брест-Литовск" },
};
const potatoes = {
  productId: 2199017, productName: "Картофель 1 кг", packagingInfo: "фасовка 2.5 - 2.6 кг", soldByWeight: false,
  price: { basePrice: 1.11, discountedPrice: 0.99, measurePrice: "" },
  restInformation: { isAvailable: true, deliveryCountMax: 100 },
  quantityInfo: { quantityInBasket: 7.8, quantityInOrder: 5.2, startOrderFrom: 5.2, division: 2.6, measure: "кг" },
};

const profile = { dateRegistration: 1, currentRecipient: { address: "СЕКРЕТ" } };
function shopWith(given: Record<string, unknown>, token: string | null = "user") {
  // The caller may change its answers later.
  const answers = given;
  if (!("user/short-profile" in answers)) answers["user/short-profile"] = profile;
  const seen: { method: string; path: string; body: any }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const path = new URL(url).searchParams.get("path");
    if (!path) return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
    seen.push({ method: init.method!, path, body: init.body ? JSON.parse(init.body as string) : undefined });
    const answer = answers[path];
    if (typeof answer === "string") return new Response(answer);
    return path in answers ? json(answer) : json([{ message: "Нет" }], 404);
  }) as unknown as typeof fetch;
  const api = new EdostavkaApi(() => token ?? undefined, fetchFn, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 });
  return { shop: new Edostavka(api), seen };
}
const options = { limit: 10, page: 1, sort: "rating" as const };
const search = { listing: { products: [sourCream, potatoes], productsAmount: 2 }, correction: "" };

test("search maps pieces and packs to the shared format and sorts by rating", async () => {
  const { shop, seen } = shopWith({ "search/full": search });
  const { results, note, sortApplied } = await shop.search(["сметана"], options);
  assert.equal(seen[0]!.body.sortId, 3);
  assert.equal(note, undefined);
  assert.equal(sortApplied, undefined);
  const [cream, potato] = (results[0] as { products: any[] }).products;
  assert.deepEqual([cream.id, cream.price, cream.unitPrice, cream.rating, cream.ratingCount, cream.byWeight], ["1357000", 3.81, "10.03/kg", 5, 97, false]);
  // `soldByWeight` is false for potatoes: the measure decides.
  assert.deepEqual([potato.byWeight, potato.price, potato.oldPrice, potato.packKg, potato.packMinKg, potato.packPrice], [true, 0.99, 1.11, 2.6, 2.5, 2.57]);
  // 5.2 kg is two packs.
  assert.deepEqual([potato.minQuantity, potato.step, potato.unitPrice], [2, 1, undefined]);
});

test("a price that the site leaves empty is unknown, not a zero", async () => {
  const none = (p: any) => ({ ...p, price: { basePrice: 5, discountedPrice: null } });
  const { shop } = shopWith({
    "search/full": { listing: { products: [none(potatoes)] } },
    basket: { availableItems: [none(potatoes)], unavailableItems: [], basketPrice: { paymentAmount: 1 } },
  });
  const [found] = ((await shop.search(["а"], options)).results[0] as { products: any[] }).products;
  assert.deepEqual([found.price, found.packPrice, found.oldPrice], [undefined, undefined, undefined]);
  assert.equal((await shop.cart(undefined, { delivery: false })).items[0]!.sum, undefined);
});

test("an empty answer means that the site changed, and spoils only its own product", async () => {
  const { shop } = shopWith({ "search/full": null, "product/1": null, "product/2": { product: { ...sourCream, productId: 2 }, review: null } });
  await assert.rejects(shop.search(["а"], options), SiteChanged);
  await assert.rejects(shop.product("1"), SiteChanged);
  const [none, cream] = (await shop.products(["1", "2"])).products as any[];
  assert.ok(none.error instanceof SiteChanged);
  assert.equal(cream.value.id, "2");
  assert.equal((await shop.product("2")).product.id, "2");
  const gap = shopWith({ "search/full": { listing: { products: [null] } }, "product/2": { product: { ...sourCream, productId: 2 } } }).shop;
  await assert.rejects(gap.search(["а"], options), SiteChanged);
  assert.equal(((await gap.products(["2"])).products[0] as any).value.id, "2");
});

test("only the latest reviews are shown, and goods sold by the box keep their step", async () => {
  const box = { ...sourCream, quantityInfo: { ...sourCream.quantityInfo, startOrderFrom: 6, division: 6 } };
  const { shop } = shopWith({ "product/1357000": { product: box, review: { reviews: Array.from({ length: 30 }, () => ({ rating: 5, review: "Вкусно" })) } } });
  const { product, details } = await shop.product("1357000");
  assert.deepEqual([product.minQuantity, product.step, (details as any).latestReviews.length], [6, 6, 10]);
});

test("search without a login says so", async () => {
  const { shop } = shopWith({ "search/full": search }, null);
  assert.match((await shop.search(["сметана"], options)).note!, /Not signed in/);
  const noAddress = { ...profile, currentRecipient: null };
  const sites = [shop, shopWith({ "search/full": search, "user/short-profile": noAddress }).shop];
  for (const site of sites) {
    for (const { note } of [await site.search(["сметана"], options), await site.products(["1357000"])]) assert.match(note!, /may differ at the user's address/);
  }
});

test("the cart counts packs and shows the delivery terms of the slots", async () => {
  const { shop, seen } = shopWith({
    basket: { availableItems: [{ ...sourCream, quantityInfo: { ...sourCream.quantityInfo, quantityInBasket: 1 } }, potatoes], unavailableItems: [], basketPrice: { paymentAmount: 11.53 }, expressDeliveryPrice: 11.99, currentRecipient: { phone: "СЕКРЕТ", addressFullName: "СЕКРЕТ" } },
    "basket/slots": { standard: [{ minOrderAmount: 89 }, { minOrderAmount: 79 }, { minOrderAmount: 89 }], express: [{ minOrderAmount: 0 }] },
  });
  const cart = await shop.cart();
  // 7.8 / 2.6 is not exact in floating point.
  assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.sum, i.approx]), [["1357000", 1, 3.81, undefined], ["2199017", 3, 7.72, true]]);
  assert.equal(cart.goodsTotal, 11.53);
  assert.match(shop.checkout, /sign in at cartUrl with the same phone number/);
  assert.deepEqual(JSON.parse(JSON.stringify(cart.delivery)), { minOrder: [79, 89], express: { price: 11.99, minOrder: [0] } });
  assert.doesNotMatch(JSON.stringify(cart), /СЕКРЕТ/);
  assert.ok(seen.every((s) => s.path !== "basket/set-slot"));
});

test("a cart read just before a block says why the delivery terms are missing", async () => {
  const { shop } = shopWith({ basket: { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } }, "basket/slots": "<html>" });
  const cart = await shop.cart();
  assert.equal(cart.delivery, null);
  assert.match(cart.note!, /browser check/);
});

test("the card reads the unit price written in words and shows reviews without names", async () => {
  const { shop } = shopWith({
    "product/1357000": {
      product: { ...sourCream, price: { ...sourCream.price, measurePrice: "Цена за 1 кг. 10,03 р." }, description: { composition: "сливки" }, additionalProperties: [{ groupProperty: [{ propertyName: "Тип", propertyValue: null }] }] },
      review: { ratings: { rating5Count: 97 }, reviews: [{ userName: "СЕКРЕТ", rating: 5, reviewDate: 1794700800, review: " Хорошая. " }] },
    },
  });
  const { product, details } = await shop.product("1357000");
  assert.equal(product.unitPrice, "10.03/kg");
  assert.match(JSON.stringify(details), /Хорошая/);
  assert.doesNotMatch(JSON.stringify(details), /СЕКРЕТ/);
});

test("past orders count packs and keep products only", async () => {
  const { shop } = shopWith({
    orders: { orders: [{ id: 1, createdAt: 1794700800 }] },
    "orders/1": { id: 1, createdAt: 1794700800, totalPrice: 9, phone: "СЕКРЕТ", products: [potatoes] },
  });
  const orders = await shop.orders(1);
  assert.deepEqual(orders[0]!.products, [{ id: "2199017", name: "Картофель 1 кг", quantity: 2 }]);
  assert.doesNotMatch(JSON.stringify(orders), /СЕКРЕТ/);
});

test("a missing product is said plainly", async () => {
  await assert.rejects(shopWith({}).shop.product("1"), /no such product/);
});

test("an account without an address is told whose prices these are, and is asked about again only for the cart", async () => {
  const basket = { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } };
  const { shop, seen } = shopWith({ "search/full": search, "product/1": { product: sourCream }, basket, "user/short-profile": { ...profile, currentRecipient: null } });
  assert.match((await shop.search(["сметана"], options)).note!, /address/);
  assert.match((await shop.product("1")).note!, /address/);
  assert.equal(seen.filter((s) => s.path === "user/short-profile").length, 1);
  assert.match((await shop.cart()).note!, /address/);
  assert.equal(seen.filter((s) => s.path === "user/short-profile").length, 2);
});

test("an address set a moment ago counts at once, and old prices are forgotten", async () => {
  const answers: Record<string, unknown> = { "search/full": search, basket: { availableItems: [], unavailableItems: [] }, "user/short-profile": { ...profile, currentRecipient: null } };
  const { shop, seen } = shopWith(answers, "user");
  assert.match((await shop.search(["сметана"], options)).note!, /no delivery address/);
  answers["user/short-profile"] = profile;
  assert.equal((await shop.cart()).addressRequired, undefined);
  assert.equal((await shop.search(["сметана"], options)).note, undefined);
  assert.equal(seen.filter((s) => s.path === "search/full").length, 2);
});

test("a missing quantity is an error for goods in the cart and unknown for goods set aside", async () => {
  const cart = (availableItems: object[], unavailableItems: object[]) => shopWith({ basket: { availableItems, unavailableItems, basketPrice: { paymentAmount: 1 } } }).shop.cart();
  const none = { ...sourCream, quantityInfo: { measure: "шт", division: 1 } };
  await assert.rejects(cart([none], []), SiteChanged);
  await assert.rejects(cart([{ ...potatoes, productId: undefined }], []), SiteChanged);
  const [aside] = (await cart([], [none])).unavailable!;
  assert.deepEqual([aside!.id, aside!.quantity, aside!.sum, aside!.available], ["1357000", undefined, undefined, false]);
  // Kilograms must not pass for packs.
  const [noPack] = (await cart([{ ...potatoes, quantityInfo: { ...potatoes.quantityInfo, division: undefined } }], [])).items;
  assert.equal(noPack!.quantity, undefined);
});

test("a smallest order between two packs is rounded up", async () => {
  const { shop } = shopWith({ "product/1": { product: { ...potatoes, quantityInfo: { measure: "кг", division: 0.7, startOrderFrom: 1 } } } });
  assert.equal((await shop.product("1")).product.minQuantity, 2);
});

test("null is as unknown as a missing field", async () => {
  const none = (p: typeof potatoes | typeof sourCream) => ({ ...p, restInformation: { isAvailable: true, deliveryCountMax: null }, quantityInfo: { ...p.quantityInfo, quantityInBasket: null, quantityInOrder: null } });
  const { shop } = shopWith({
    basket: { availableItems: [], unavailableItems: [none(sourCream), none(potatoes)], basketPrice: { paymentAmount: 0 } },
    "product/1": { product: { ...none(sourCream), customPropertyGroup: [{ propertyValue: ["a"] }] } },
    orders: { orders: [{ id: 3, createdAt: 3 }, { id: 2, createdAt: 2 }, { id: 1, createdAt: 1 }] },
    "orders/3": { products: [none(potatoes)] },
    "orders/2": null,
    "orders/1": { products: [{ ...potatoes, productId: undefined }] },
  });
  assert.deepEqual((await shop.cart()).unavailable!.map((i) => [i.quantity, i.sum]), [[undefined, undefined], [undefined, undefined]]);
  const { product, details } = await shop.product("1");
  assert.equal(product.maxQuantity, undefined);
  assert.deepEqual(details.properties, {});
  const orders = await shop.orders(3);
  assert.equal(orders[0]!.products![0]!.quantity, undefined);
  assert.deepEqual(orders.map((o) => Boolean(o.error)), [false, true, true]);
});

test("an unexpected profile neither hides the results nor means signed out", async () => {
  for (const answer of [null, [], "oops"]) {
    const { results, note } = await shopWith({ "search/full": search, "user/short-profile": answer }).shop.search(["сметана"], options);
    assert.equal((results[0] as { products: any[] }).products.length, 2);
    assert.match(note!, /could not be checked/);
  }
});

test("a size the site keeps apart from the name is put back", async () => {
  const { shop } = shopWith({
    "search/full": { listing: { products: [
      { ...sourCream, productName: "Сыр полутвердый Брест-Литовск Классический, 45%, ", packagingInfo: "200 г", price: { discountedPrice: 5.39, measurePrice: "26.95" } },
      { ...sourCream, productName: "Яйца перепелиные вареные в маринаде, 150 г", packagingInfo: " шт", isAdult: true },
      potatoes,
    ] } },
    orders: { orders: [{ id: 1 }] },
    "orders/1": { products: [{ ...sourCream, productName: "Яйца куриные Omegga3 С1, ", packagingInfo: "10 шт" }] },
  });
  const [cheese, eggs, potato] = ((await shop.search(["сыр"], options)).results[0] as { products: any[] }).products;
  assert.deepEqual([cheese.name, cheese.unitPrice, cheese.adultsOnly], ["Сыр полутвердый Брест-Литовск Классический, 45%, 200 г", "26.95/kg", undefined]);
  assert.deepEqual([eggs.name, eggs.adultsOnly], ["Яйца перепелиные вареные в маринаде, 150 г", true]);
  assert.equal(potato.name, "Картофель 1 кг");
  assert.equal((await shop.orders(1))[0]!.products![0]!.name, "Яйца куриные Omegga3 С1, 10 шт");
});

test("a unit price counted per gram is not shown as one per kilogram", async () => {
  const priced = (productName: string, discountedPrice: number, measurePrice: string) => ({ ...sourCream, productName, price: { discountedPrice, measurePrice } });
  const { shop } = shopWith({
    "search/full": { listing: { products: [
      priced("Набор чая Greenfield, 30 штук, 50.5 г", 12.99, "0.26"),
      // The site leaves out the brine, which the name does not tell.
      priced("Сыр мягкий Bonfesto моцарелла, 250 г", 3.79, "37.9"),
      priced("Масло Сваё, 180 г", 4.5, "0"),
    ] } },
  });
  const products = ((await shop.search(["чай"], options)).results[0] as { products: any[] }).products;
  assert.deepEqual(products.map((p) => p.unitPrice), ["257.23/kg", "37.9/kg", "25/kg"]);
});

test("prices of products just found need no request, others are read one by one", async () => {
  const other = { ...sourCream, productId: 7, price: { discountedPrice: 9 } };
  const { shop, seen } = shopWith({ "search/full": search, "product/7": { product: other } });
  await shop.search(["сметана"], options);
  const { products } = await shop.products(["1357000", "7", "8"]);
  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.price)), [3.81, 9, 404]);
  const cards = () => seen.map((s) => s.path).filter((p) => p.startsWith("product/"));
  assert.deepEqual(cards(), ["product/7", "product/8"]);
  // A repeated call goes on where the first one stopped; a card asked for by itself is always fresh.
  await shop.products(["7"]);
  assert.equal(cards().length, 2);
  await shop.product("7");
  assert.equal(cards().length, 3);
  // After a login the prices may be those of another address.
  shop.forgetSearches();
  await shop.products(["1357000"]);
  assert.equal(seen.at(-2)!.path, "product/1357000");
});

test("prices found as a guest are not passed off as those of the user", async () => {
  let token: string | undefined = "refused";
  let now = 1_000_000;
  const clock = mock.method(Date, "now", () => now);
  try {
    const price = (n: number) => ({ ...sourCream, price: { discountedPrice: n } });
    let works = false;
    const fetchFn = (async (url: string, init: RequestInit) => {
      const path = new URL(url).searchParams.get("path");
      if (!path) return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
      const own = (init.headers as Record<string, string>).Cookie !== "apiToken=guest";
      if (own && !works) return json([], 401);
      if (path === "search/full") return json({ listing: { products: [price(10)] } });
      return json(path === "user/short-profile" ? profile : { product: { ...price(20), productId: 7 } });
    }) as unknown as typeof fetch;
    const shop = new Edostavka(new EdostavkaApi(() => token, fetchFn, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 }));
    const prices = async (...ids: string[]) => {
      const { products, note } = await shop.products(ids);
      return [products.map((o) => ("value" in o ? o.value.price : o.error.message)), Boolean(note)];
    };
    await shop.search(["творог"], options);
    now += 1_000;
    await shop.search(["сметана"], options);
    // The refusal is forgotten a second before the search that followed it.
    now += 5 * 60_000 - 1_000;
    works = true;
    assert.deepEqual(await prices("1357000", "7"), [[10, 20], true]);
    // Now the login works, and nothing found as a guest is left.
    assert.deepEqual(await prices("7"), [[20], false]);
    // Another login never sees these answers, nor does anybody after five minutes.
    await shop.search(["сметана"], options);
    token = "other";
    assert.deepEqual(await prices("1357000"), [[20], false]);
    token = "refused";
    assert.deepEqual(await prices("1357000"), [[10], false]);
    now += 5 * 60_000;
    assert.deepEqual(await prices("1357000"), [[20], false]);
  } finally {
    clock.mock.restore();
  }
});

test("delivery terms come without the cart", async () => {
  const { shop } = shopWith({ basket: { expressDeliveryPrice: 11.99 }, "basket/slots": { standard: [{ minOrderAmount: 79 }], express: [{ minOrderAmount: 0 }] }, "user/short-profile": { ...profile, earliestDelivery: { deliveryPrice: 0 } } });
  assert.deepEqual(await shop.delivery(), { price: 0, minOrder: [79], express: { price: 11.99, minOrder: [0] } });
  // The price belongs to the slots that are not there.
  const express = shopWith({ basket: { expressDeliveryPrice: 11.99 }, "basket/slots": { express: [{ minOrderAmount: 0 }] }, "user/short-profile": { ...profile, earliestDelivery: { deliveryPrice: 0 } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await express.shop.delivery())), { express: { price: 11.99, minOrder: [0] } });
  assert.equal(await shopWith({ basket: {}, "basket/slots": {} }).shop.delivery(), null);
});

const emptyBasket = { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } };

test("amounts are sent in pieces or kilograms, removals in one request", async () => {
  const { shop, seen } = shopWith({ basket: emptyBasket });
  const before = await shop.cart(undefined, { delivery: false });
  seen.length = 0;
  await shop.put([{ id: "2199017", quantity: 3, packKg: 2.6 }, { id: "1357000", quantity: 2 }], before);
  await shop.remove(["1", "2"], before);
  assert.deepEqual(seen.map((s) => [s.method, s.path, s.body.productId ?? s.body.productIds, s.body.quantityInBasket]), [
    // 3 * 2.6 is not exact in floating point.
    ["POST", "basket", 2199017, 7.8],
    ["POST", "basket", 1357000, 2],
    ["DELETE", "basket", [1, 2], undefined],
  ]);
});

test("the cart says when it cannot be filled, and asks for the slots only when told to", async () => {
  const noAddress = shopWith({ basket: emptyBasket, "user/short-profile": { dateRegistration: 1 } });
  const cart = await noAddress.shop.cart(undefined, { delivery: false });
  assert.deepEqual([cart.addressRequired, "delivery" in JSON.parse(JSON.stringify(cart))], [true, false]);
  assert.match(cart.note!, /no delivery address/);
  assert.ok(noAddress.seen.every((s) => s.path !== "basket/slots"));
  assert.equal((await shopWith({ basket: emptyBasket }).shop.cart()).addressRequired, undefined);
  await assert.rejects(shopWith({ basket: emptyBasket, "user/short-profile": {} }).shop.cart(), LoginRequired);
});

test("before a change the account is asked for again, and must answer", async () => {
  const answers: Record<string, unknown> = { basket: emptyBasket };
  const { shop } = shopWith(answers);
  // Known from the cache now.
  assert.equal((await shop.cart(undefined, { delivery: false })).note, undefined);
  answers["user/short-profile"] = "oops";
  assert.equal((await shop.cart(undefined, { delivery: false })).note, undefined);
  await assert.rejects(shop.cart(undefined, { beforeChange: true }), SiteChanged);
  answers["user/short-profile"] = {};
  await assert.rejects(shop.cart(undefined, { beforeChange: true }), LoginRequired);
});
