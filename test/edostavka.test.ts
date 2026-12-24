import assert from "node:assert/strict";
import { test } from "node:test";
import { SiteChanged } from "../src/errors.js";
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
  const answers: Record<string, unknown> = { "user/short-profile": profile, ...given };
  const seen: { path: string; body: any }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const path = new URL(url).searchParams.get("path");
    if (!path) return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
    seen.push({ path, body: init.body ? JSON.parse(init.body as string) : undefined });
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

test("search without a login says so", async () => {
  const { shop } = shopWith({ "search/full": search }, null);
  assert.match((await shop.search(["сметана"], options)).note!, /Not signed in/);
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
  assert.deepEqual(cart.delivery, { standard: { minOrder: [79, 89] }, express: { price: 11.99, minOrder: [0] } });
  assert.doesNotMatch(JSON.stringify(cart), /СЕКРЕТ/);
  assert.ok(seen.every((s) => s.path !== "basket/set-slot"));
});

test("unknown delivery terms are null, and do not hide the cart", async () => {
  const { shop } = shopWith({ basket: { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } } });
  assert.equal((await shop.cart()).delivery, null);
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

test("an account without an address is told whose prices these are, and is asked about once", async () => {
  const basket = { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } };
  const { shop, seen } = shopWith({ "search/full": search, "product/1": { product: sourCream }, basket, "user/short-profile": { ...profile, currentRecipient: null } });
  assert.match((await shop.search(["сметана"], options)).note!, /address/);
  assert.match((await shop.product("1")).note!, /address/);
  assert.match((await shop.cart()).note!, /address/);
  assert.equal(seen.filter((s) => s.path === "user/short-profile").length, 1);
});

test("a failed address check does not hide the results", async () => {
  const { shop } = shopWith({ "search/full": search, "user/short-profile": "oops" });
  const { results, note } = await shop.search(["сметана"], options);
  assert.equal((results[0] as { products: any[] }).products.length, 2);
  assert.match(note!, /could not be checked/);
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
  assert.equal(orders[0]!.products[0]!.quantity, undefined);
  assert.deepEqual(orders.map((o) => o.status), [undefined, "could not be read", "could not be read"]);
});

test("an unexpected profile neither hides the results nor means signed out", async () => {
  for (const answer of [null, []]) {
    const { note } = await shopWith({ "search/full": search, "user/short-profile": answer }).shop.search(["сметана"], options);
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
  assert.equal((await shop.orders(1))[0]!.products[0]!.name, "Яйца куриные Omegga3 С1, 10 шт");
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
