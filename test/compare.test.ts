import assert from "node:assert/strict";
import { test } from "node:test";
import { type Choice, type Choices, type Terms, compared, feeFor, lineView, problem, sameAmount, split, totals } from "../src/compare.js";
import type { Delivery, Product } from "../src/stores/types.js";

const piece = (price: number, extra: Partial<Product> = {}): Product => ({ id: "1", name: "Молоко 0.9 л", price, byWeight: false, available: true, ...extra });
const weighed = (price: number, packKg: number, extra: Partial<Product> = {}): Product => ({ id: "2", name: "Банан", price, byWeight: true, packKg, available: true, ...extra });
const choice = (item: string, product: Product, quantity = 1, extra: Partial<Choice> = {}): Choice => ({ item, product, quantity, match: "exact", ...extra });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("goods that cannot be ordered are named with the reason", () => {
  assert.equal(problem(piece(2), 3), undefined);
  assert.equal(problem(piece(2, { available: false }), 1), "out of stock");
  for (const price of [undefined, null as unknown as undefined, 0]) assert.equal(problem(piece(2, { price }), 1), "no price");
  assert.match(problem(weighed(2, 1, { packKg: undefined }), 1)!, /cannot be ordered/);
  assert.equal(problem(piece(2, { maxQuantity: 2 }), 3), "at most 2 can be ordered");
  assert.equal(problem(weighed(2, 1, { minQuantity: 2 }), 1), "sold from 2");
  assert.equal(problem(piece(2, { step: 6 }), 9), "sold by 6");
});

test("a line has the sum, the card sum, the lightest pack and the amount", () => {
  assert.deepEqual(plain(lineView(choice("молоко", piece(2.35, { priceWithCard: 2 }), 2))), {
    item: "молоко", id: "1", quantity: 2, match: "exact", sum: 4.7, sumWithCard: 4, amount: "1.8 l",
  });
  assert.deepEqual(plain(lineView(choice("бананы", weighed(4.99, 1.2, { packMinKg: 1 }), 2, { match: "similar" }))), {
    item: "бананы", id: "2", quantity: 2, match: "similar", sum: 11.98, sumMin: 9.98, approx: true, amount: "2.4 kg",
  });
  // 291.225 is a little less in floating point.
  assert.equal(lineView(choice("рыба", weighed(38.83, 2.5), 3)).sum, 291.23);
  // The agent has not seen what the server found itself.
  assert.equal(lineView(choice("молоко", piece(2), 1, { source: "remembered" })).name, "Молоко 0.9 л");
});

test("totals count kopecks, and card prices or ranges only where there are any", () => {
  assert.deepEqual(plain(totals([choice("a", piece(0.1)), choice("b", piece(0.2))])), { goodsTotal: 0.3 });
  assert.deepEqual(totals([choice("a", piece(5, { priceWithCard: 4 })), choice("b", weighed(10, 1, { packMinKg: 0.5 }))]), { goodsTotal: 15, goodsTotalWithCard: 14, goodsTotalMin: 10 });
  assert.equal(totals([]).goodsTotal, 0);
});

test("a split takes each item where it is cheapest and counts the deliveries", () => {
  const choices: Choices = new Map([
    ["edostavka", [choice("a", piece(3)), choice("same", piece(1)), choice("bananas", weighed(4.99, 1.2))]],
    ["gippo", [choice("same", piece(1)), choice("a", piece(1), 1, { match: "substitute" }), choice("only here", piece(7), 1, { match: "substitute" })]],
    ["green", [choice("same", piece(1)), choice("bananas", weighed(5.2, 1))]],
  ]);
  assert.deepEqual(plain(split(["a", "same", "bananas", "only here", "nowhere"], choices)), {
    // 5.99 for 1.2 kg is cheaper than 5.20 for 1 kg. A substitute wins only if there is nothing else.
    goodsTotal: 16.99,
    deliveryUnknown: ["edostavka", "gippo"],
    deliveries: 2,
    stores: { edostavka: { goodsTotal: 9.99, items: ["a", "same", "bananas"] }, gippo: { goodsTotal: 7, items: ["only here"], substitutes: ["only here"] } },
    missing: ["nowhere"],
    singleStore: { store: "edostavka", goodsTotal: 9.99, deliveryUnknown: ["edostavka"], missing: ["only here", "nowhere"] },
  });
});

test("equal prices join a store that is needed anyway, whatever the order of the list", () => {
  const choices: Choices = new Map([["edostavka", [choice("same", piece(1))]], ["gippo", [choice("same", piece(1)), choice("only", piece(5))]]]);
  assert.deepEqual(plain(split(["same", "only"], choices)), { goodsTotal: 6, deliveryUnknown: ["gippo"], deliveries: 1, stores: { gippo: { goodsTotal: 6, items: ["same", "only"] } } });
});

test("one store wins over two at the same price", () => {
  const choices: Choices = new Map([["edostavka", [choice("a", piece(1))]], ["gippo", [choice("b", piece(1))]], ["green", [choice("a", piece(1)), choice("b", piece(1))]]]);
  assert.deepEqual(Object.keys(split(["a", "b"], choices).stores), ["green"]);
});

test("a split goes by prices without a card, and by exact prices per kilogram", () => {
  const card: Choices = new Map([["gippo", [choice("a", piece(5, { priceWithCard: 1 }))]], ["green", [choice("a", piece(4))]]]);
  assert.deepEqual(plain(split(["a"], card).stores), { green: { goodsTotal: 4, items: ["a"] } });
  // Rounded to kopecks both packs cost 0.50.
  const weighedOnly: Choices = new Map([["gippo", [choice("a", weighed(4.98, 0.1))]], ["green", [choice("a", weighed(4.96, 0.1))]]]);
  assert.deepEqual(Object.keys(split(["a"], weighedOnly).stores), ["green"]);
  const bag: Choices = new Map([["gippo", [choice("a", weighed(1, 0.5))]], ["green", [choice("a", piece(1.8, { name: "Морковь 2 кг" }))]]]);
  assert.deepEqual(Object.keys(split(["a"], bag).stores), ["green"]);
});

test("the delivery costs its price, nothing from a sum on, or as much as the express one", () => {
  const fee = (goods: number, terms: Parameters<typeof feeFor>[1]) => plain(feeFor(goods, terms));
  assert.deepEqual(fee(10, null), {});
  assert.deepEqual(fee(54.99, { price: 4.99, freeFrom: 55 }), { deliveryPrice: 4.99, toFreeDelivery: 0.01, withDelivery: 59.98 });
  assert.deepEqual(fee(55, { price: 4.99, freeFrom: 55 }), { deliveryPrice: 0, withDelivery: 55 });
  // Unknown is not free.
  assert.deepEqual(fee(10, { freeFrom: 55 }), {});
  const edostavka = { price: 0, minOrder: [79, 99], express: { price: 11.99, minOrder: [0] } };
  assert.deepEqual(fee(79, edostavka), { deliveryPrice: 0, someSlotsNeed: 20, withDelivery: 79 });
  assert.deepEqual(fee(70, edostavka), { deliveryPrice: 11.99, express: true, belowMinOrder: 9, withDelivery: 81.99 });
  assert.deepEqual(fee(70, { price: 0, minOrder: [79] }), { belowMinOrder: 9 });
  assert.deepEqual(fee(70, { price: 0, minOrder: [79], express: { price: 5, minOrder: [75] } }), { belowMinOrder: 9 });
  assert.deepEqual(fee(10, { express: { price: 5, minOrder: [30] } }), { belowMinOrder: 20 });
  assert.deepEqual(fee(85, { price: 0, minOrder: [79, 99] }), { deliveryPrice: 0, someSlotsNeed: 14, withDelivery: 85 });
  assert.deepEqual(fee(53, { price: 4.99, freeFrom: 55 }), { deliveryPrice: 4.99, toFreeDelivery: 2, withDelivery: 57.99 });
  assert.deepEqual(fee(70, { express: { price: 11.99, minOrder: [0] } }), { deliveryPrice: 11.99, express: true, withDelivery: 81.99 });
  assert.deepEqual(fee(90, { minOrder: [79], express: { price: 11.99 } }), {});
});

test("a split pays for a second delivery only when that is cheaper", () => {
  const choices = (cheap: number): Choices => new Map([["gippo", [choice("a", piece(50)), choice("b", piece(20))]], ["green", [choice("a", piece(52)), choice("b", piece(cheap))]]]);
  const terms: Terms = new Map([["gippo", { price: 5, freeFrom: 60 }], ["green", { price: 4.99, freeFrom: 55 }]]);
  // 50 + 5 and 17 + 4.99 are more than 70 in one store.
  assert.deepEqual(plain(split(["a", "b"], choices(17), terms)), { goodsTotal: 69, withDelivery: 69, deliveries: 1, stores: { green: { goodsTotal: 69, deliveryPrice: 0, items: ["a", "b"] } } });
  const two = split(["a", "b"], new Map([["gippo", [choice("a", piece(60)), choice("b", piece(20))]], ["green", [choice("a", piece(90)), choice("b", piece(5))]]]), terms);
  assert.deepEqual([two.goodsTotal, two.withDelivery, two.deliveries], [65, 69.99, 2]);
});

test("a split avoids a store where so little cannot be ordered, unless there is no other way", () => {
  const choices: Choices = new Map([["edostavka", [choice("a", piece(1))]], ["green", [choice("a", piece(3))]]]);
  const terms: Terms = new Map([["edostavka", { price: 0, minOrder: [79] }], ["green", { price: 4.99 }]]);
  assert.deepEqual(Object.keys(split(["a"], choices, terms).stores), ["green"]);
  choices.delete("green");
  assert.deepEqual(plain(split(["a"], choices, terms)), { goodsTotal: 1, deliveryUnknown: ["edostavka"], deliveries: 1, stores: { edostavka: { goodsTotal: 1, belowMinOrder: 78, items: ["a"] } } });
});

test("stores are compared over what they share, by equal amounts, the same goods first", () => {
  const nuts = (price: number, size: string) => piece(price, { name: `Кешью ${size}` });
  const choices: Choices = new Map([
    ["edostavka", [choice("молоко", piece(2)), choice("кешью", nuts(36, "500 г")), choice("тайна", piece(3, { name: "Тайна" })), choice("only here", piece(9))]],
    ["gippo", [choice("молоко", piece(1.5)), choice("кешью", nuts(12, "300 г"), 2, { match: "substitute" }), choice("тайна", piece(2), 1, { match: "similar" })]],
    ["green", [choice("молоко", piece(1))]],
  ]);
  const wanted = new Map(choices.get("edostavka")!.map((c) => [c.item, c]));
  assert.deepEqual(plain(compared(["молоко", "кешью", "тайна", "only here"], choices, wanted)), [
    { stores: "edostavka, gippo", goods: "same", items: 1, edostavka: 2, gippo: 1.5 },
    // 24 for 600 g is 20 for 500 g. An unknown size is left as it is.
    { stores: "edostavka, gippo", goods: "with substitutes", items: 3, edostavka: 41, gippo: 23.5, amountsUnknown: "тайна" },
    { stores: "edostavka, green", goods: "same", items: 1, edostavka: 2, green: 1 },
    { stores: "gippo, green", goods: "same", items: 1, gippo: 1.5, green: 1 },
    { stores: "edostavka, gippo, green", goods: "same", items: 1, edostavka: 2, gippo: 1.5, green: 1 },
  ]);
});

test("the same amount in other packs", () => {
  const wanted = choice("пломбир", piece(1, { name: "Пломбир 250 г" }), 3);
  assert.equal(sameAmount(piece(1, { name: "Пломбир 100 г" }), wanted), 8);
  assert.equal(sameAmount(piece(1, { name: "Пломбир 5 кг" }), wanted), 1);
  assert.equal(sameAmount(weighed(1, 0.25), wanted), 3);
  assert.equal(sameAmount(piece(1, { name: "Пломбир" }), wanted), 3);
  assert.equal(sameAmount(weighed(1, 0.5), choice("пломбир", piece(1, { name: "Пломбир" }))), undefined);
});

test("stores that share nothing are not compared", () => {
  assert.deepEqual(compared(["a", "b"], new Map([["gippo", [choice("a", piece(1))]], ["green", [choice("b", piece(1))]]]), new Map()), []);
});

test("a large pack does not make a second delivery look worth it, whatever the order of the stores", () => {
  const rice = (price: number, size: string) => piece(price, { name: `Рис ${size}` });
  const green = [choice("rice", rice(6.5, "1 кг")), choice("meat", piece(60))];
  const gippo = [choice("rice", rice(25, "5 кг"), 1, { match: "similar", approved: true })];
  const terms: Terms = new Map([["gippo", { price: 5, freeFrom: 60 }], ["green", { price: 4.99, freeFrom: 55 }]]);
  for (const choices of [new Map([["gippo", gippo], ["green", green]]), new Map([["green", green], ["gippo", gippo]])] as Choices[]) {
    assert.deepEqual(plain(split(["rice", "meat"], choices, terms, new Map([["rice", green[0]!]]))).withDelivery, 66.5);
  }
});

const flat = (price: number, freeFrom?: number): Delivery => ({ price, freeFrom });

test("an approved substitute competes with the exact goods, and a split names it", () => {
  const plan = (extra: Partial<Choice>) => {
    const choices: Choices = new Map([["edostavka", [choice("A", piece(50)), choice("B", piece(30))]], ["green", [choice("A", piece(36)), choice("B", piece(20), 1, { match: "substitute", ...extra })]]]);
    return plain(split(["A", "B"], choices, new Map([["edostavka", flat(5, 200)], ["green", flat(5, 50)]])));
  };
  for (const extra of [{ source: "approved" }, { approved: true }] as const) {
    assert.deepEqual(plan(extra), { goodsTotal: 56, withDelivery: 56, deliveries: 1, stores: { green: { goodsTotal: 56, deliveryPrice: 0, items: ["A", "B"], substitutes: ["B"] } } });
  }
  assert.deepEqual([plan({}).withDelivery, plan({}).deliveries], [76, 2]);
});

test("at the same price a split takes the exact goods", () => {
  const same = choice("A", piece(5), 1, { match: "substitute", approved: true });
  const stores = (...more: Choice[]) => Object.keys(split(["A", "B"], new Map([["edostavka", [same]], ["green", [choice("A", piece(5))]], ["gippo", more]])).stores);
  assert.deepEqual(stores(), ["green"]);
  assert.deepEqual(stores(choice("B", piece(5))), ["green", "gippo"]);
});

test("an approved substitute of an unknown size does not hide that the other packs differ", () => {
  const bananas = choice("bananas", weighed(4.99, 1.2));
  const choices: Choices = new Map([["edostavka", [bananas]], ["gippo", [choice("bananas", piece(9, { name: "Бананы мини" }), 1, { match: "substitute", approved: true })]], ["green", [choice("bananas", weighed(5.2, 1))]]]);
  assert.deepEqual(Object.keys(split(["bananas"], choices, undefined, new Map([["bananas", bananas]])).stores), ["edostavka"]);
});

test("a second delivery for a trifle comes with the best single store and what it lacks", () => {
  const choices: Choices = new Map([
    ["edostavka", [choice("meat", piece(65)), choice("tea", piece(9), 1, { match: "similar" })]],
    ["gippo", [choice("meat", piece(60)), choice("tea", piece(10))]],
    ["green", [choice("bag", piece(0.5))]],
  ]);
  const terms: Terms = new Map([["edostavka", { price: 0, minOrder: [79] }], ["gippo", flat(5, 60)], ["green", flat(4.99)]]);
  const { withDelivery, deliveries, singleStore } = plain(split(["meat", "tea", "bag", "nowhere"], choices, terms));
  assert.deepEqual([withDelivery, deliveries], [75.49, 2]);
  assert.deepEqual(singleStore, { store: "gippo", goodsTotal: 70, deliveryPrice: 0, withDelivery: 70, missing: ["bag", "nowhere"] });
  // As elsewhere, an order that is too small or an unknown price is said.
  choices.delete("gippo");
  assert.deepEqual(plain(split(["meat", "tea", "bag"], choices, terms)).singleStore, { store: "edostavka", goodsTotal: 74, belowMinOrder: 5, deliveryUnknown: ["edostavka"], substitutes: ["tea"], missing: ["bag"] });
  // A store with everything lacks nothing.
  const both: Choices = new Map([["gippo", [choice("a", piece(60)), choice("b", piece(20))]], ["green", [choice("a", piece(90)), choice("b", piece(5))]]]);
  assert.deepEqual(plain(split(["a", "b"], both, new Map([["gippo", flat(5, 60)], ["green", flat(4.99, 55)]]))).singleStore, { store: "gippo", goodsTotal: 80, deliveryPrice: 0, withDelivery: 80 });
});

test("one store with everything is compared only with a cheaper one that lacks something", () => {
  const plan = (meat: number) => plain(split(["meat", "bag"], new Map([["gippo", [choice("meat", piece(meat))]], ["green", [choice("meat", piece(90)), choice("bag", piece(12))]]]), new Map([["gippo", flat(5)], ["green", flat(5)]])));
  assert.deepEqual([plan(88).withDelivery, plan(88).deliveries, plan(88).singleStore], [107, 1, { store: "gippo", goodsTotal: 88, deliveryPrice: 5, withDelivery: 93, missing: ["bag"] }]);
  // Cheaper only because the bag is not in it.
  assert.equal(plan(91).singleStore, undefined);
});

test("goods move between stores when that saves more on the delivery", () => {
  const plan = (offers: Record<string, Record<string, number>>, terms: Record<string, Delivery>) => {
    const items = [...new Set(Object.values(offers).flatMap((o) => Object.keys(o)))];
    const choices: Choices = new Map(Object.entries(offers).map(([store, o]) => [store as "gippo", Object.entries(o).map(([name, price]) => choice(name, piece(price)))]));
    return split(items, choices, new Map(Object.entries(terms)) as Terms);
  };
  const [gippo, green] = [{ price: 5, freeFrom: 60 }, { price: 4.99, freeFrom: 55 }];
  // Up to the minimum order, with an express delivery and without one.
  const goods = { edostavka: { a: 75, b: 5.1 }, green: { b: 5, c: 60 } };
  assert.equal(plan(goods, { edostavka: { price: 0, minOrder: [79], express: { price: 11.99, minOrder: [0] } }, green }).withDelivery, 140.1);
  assert.equal(plan(goods, { edostavka: { price: 0, minOrder: [79] }, green }).withDelivery, 140.1);
  // Up to a free delivery, though b costs the same in both.
  assert.equal(plan({ gippo: { a: 70, b: 5 }, green: { b: 5, c: 52 } }, { gippo, green }).withDelivery, 127);
  // Several at once, and none that is not needed.
  const several = plan({ gippo: { a: 50, b: 6.1, c: 6.2, d: 30 }, green: { b: 6, c: 6, d: 20, e: 60 } }, { gippo, green });
  assert.deepEqual([several.withDelivery, several.stores.gippo!.items], [142.3, ["a", "b", "c"]]);
  // Not when it costs more than the delivery.
  assert.equal(plan({ gippo: { a: 55, b: 15 }, green: { b: 5, c: 52 } }, { gippo, green }).withDelivery, 117);
});

test("a single store tells apart what it does not have and what nobody approved", () => {
  const choices: Choices = new Map([
    ["gippo", [choice("meat", piece(60)), choice("milk", piece(5)), choice("eggs", piece(4)), choice("tea", piece(10), 1, { match: "substitute" })]],
    ["green", [choice("tea", piece(12)), choice("bag", piece(1))]],
  ]);
  const { singleStore } = plain(split(["meat", "milk", "eggs", "tea", "bag"], choices, new Map([["gippo", { price: 5, freeFrom: 60 }], ["green", { price: 4.99, freeFrom: 55 }]])));
  assert.deepEqual([singleStore.store, singleStore.missing, singleStore.onlySubstitute], ["gippo", ["bag"], ["tea"]]);
});

test("a store whose delivery price is unknown does not win because of that", () => {
  const coffee = (gippo: number, green: number): Choices => new Map([["gippo", [choice("кофе", piece(gippo))]], ["green", [choice("кофе", piece(green))]]]);
  const known: Terms = new Map([["gippo", flat(5)], ["green", null]]);
  assert.deepEqual(plain(split(["кофе"], coffee(40, 41), known)), {
    goodsTotal: 40, withDelivery: 45, deliveries: 1, stores: { gippo: { goodsTotal: 40, deliveryPrice: 5, items: ["кофе"] } },
    singleStore: { store: "green", goodsTotal: 41, deliveryUnknown: ["green"] },
  });
  // Dearer whatever the delivery costs.
  assert.equal(split(["кофе"], coffee(40, 46), known).singleStore, undefined);
});

test("with no delivery price known a list is not torn apart for kopecks", () => {
  const three = (a: number, b: number, c: number) => [choice("a", piece(a)), choice("b", piece(b)), choice("c", piece(c))];
  const choices: Choices = new Map([["edostavka", three(3, 6.05, 5.05)], ["gippo", three(3.05, 6, 5.05)], ["green", three(3.05, 6.05, 5.01)]]);
  const { deliveries, goodsTotal, deliveryUnknown } = split(["a", "b", "c"], choices);
  assert.deepEqual([deliveries, goodsTotal, deliveryUnknown], [1, 14.1, ["edostavka"]]);
});

test("ten eggs do not look cheaper than twenty", () => {
  const eggs = (price: number, count: string) => piece(price, { name: `Яйца ${count}` });
  const twenty = choice("яйца", eggs(6, "20 шт"));
  const ten = choice("яйца", eggs(3.4, "10 шт"), 1, { match: "similar", approved: true });
  const choices: Choices = new Map([["gippo", [twenty]], ["green", [ten]]]);
  const wanted = new Map([["яйца", twenty]]);
  const plan = split(["яйца"], choices, new Map([["gippo", flat(5)], ["green", flat(5)]]), wanted);
  assert.deepEqual([Object.keys(plan.stores), plan.amountsUnknown], [["gippo"], undefined]);
  assert.equal(plain(compared(["яйца"], choices, wanted))[0].green, 6.8);
  assert.deepEqual(plain(lineView(ten, twenty)), { item: "яйца", id: "1", quantity: 1, match: "similar", sum: 3.4, amount: "10 pcs", differs: "10 pcs, wanted 20 pcs", sumSameAmount: 6.8 });
});

test("a split names the goods whose amounts could not be compared", () => {
  const choices: Choices = new Map([["gippo", [choice("сыр", piece(6, { name: "Сыр 300 г" })), choice("чай", piece(2))]], ["green", [choice("сыр", piece(3, { name: "Сыр" }))]]]);
  assert.deepEqual(split(["сыр", "чай"], choices, new Map([["gippo", flat(0)], ["green", flat(0)]])).amountsUnknown, ["сыр"]);
});

test("whatever is not exact needs the approval of the user", () => {
  const stores = (match: "similar" | "substitute", approved?: boolean) => {
    const choices: Choices = new Map([["gippo", [choice("сметана", piece(4))]], ["green", [choice("сметана", piece(2.5), 1, { match, approved })]]]);
    return Object.keys(split(["сметана"], choices, new Map([["gippo", flat(5)], ["green", flat(5)]])).stores);
  };
  assert.deepEqual([stores("similar"), stores("substitute"), stores("similar", true)], [["gippo"], ["gippo"], ["green"]]);
});

test("reassigning three items reaches free delivery without losing the other minimum", () => {
  const items = ["A", "B", "C", "D", "E"];
  const row = (prices: number[]) => prices.flatMap((p, i) => p ? [choice(items[i]!, piece(p, { id: items[i]! }))] : []);
  const choices: Choices = new Map([["green", row([0, 15, 15, 8, 6])], ["edostavka", row([8, 0, 19, 10, 8])]]);
  const terms: Terms = new Map([["green", { price: 8, freeFrom: 30 }], ["edostavka", { price: 5, minOrder: [25] }]]);
  assert.equal(split(items, choices, terms).withDelivery, 61);
});
