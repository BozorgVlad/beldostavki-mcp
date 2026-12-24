import assert from "node:assert/strict";
import { test } from "node:test";
import { type Choice, type Choices, common, lineView, problem, split, totals } from "../src/compare.js";
import type { Product } from "../src/stores/types.js";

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

test("only items priced in every store are compared", () => {
  const choices: Choices = new Map([
    ["gippo", [choice("a", piece(1)), choice("b", piece(10))]],
    ["green", [choice("a", piece(2))]],
  ]);
  assert.deepEqual(plain(common(["a", "b", "c"], choices)), { items: 1, leftOut: ["b", "c"], stores: { gippo: { goodsTotal: 1 }, green: { goodsTotal: 2 } } });
  assert.deepEqual(plain(common(["c"], choices)), { items: 0, leftOut: ["c"] });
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
    deliveries: 2,
    stores: { edostavka: { goodsTotal: 9.99, items: ["a", "bananas", "same"] }, gippo: { goodsTotal: 7, items: ["only here"] } },
    missing: ["nowhere"],
  });
});

test("a weighed pack and a bag of a known weight are compared per kilogram", () => {
  const choices: Choices = new Map([["gippo", [choice("carrots", weighed(1, 0.5))]], ["green", [choice("carrots", piece(0.9, { name: "Морковь 1 кг" }))]]]);
  assert.deepEqual(Object.keys(split(["carrots"], choices).stores), ["green"]);
});

test("equal prices join a store that is needed anyway, whatever the order of the list", () => {
  const choices: Choices = new Map([["edostavka", [choice("same", piece(1))]], ["gippo", [choice("same", piece(1)), choice("only", piece(5))]]]);
  assert.deepEqual(plain(split(["same", "only"], choices)), { goodsTotal: 6, deliveries: 1, stores: { gippo: { goodsTotal: 6, items: ["only", "same"] } } });
});

test("a split goes by prices without a card, and by exact prices per kilogram", () => {
  const card: Choices = new Map([["gippo", [choice("a", piece(5, { priceWithCard: 1 }))]], ["green", [choice("a", piece(4))]]]);
  assert.deepEqual(split(["a"], card).stores, { green: { goodsTotal: 4, items: ["a"] } });
  // Rounded to kopecks both packs cost 0.50.
  const weighedOnly: Choices = new Map([["gippo", [choice("a", weighed(4.98, 0.1))]], ["green", [choice("a", weighed(4.96, 0.1))]]]);
  assert.deepEqual(Object.keys(split(["a"], weighedOnly).stores), ["green"]);
  const bag: Choices = new Map([["gippo", [choice("a", weighed(1, 0.5))]], ["green", [choice("a", piece(1.8, { name: "Морковь 2 кг" }))]]]);
  assert.deepEqual(Object.keys(split(["a"], bag).stores), ["green"]);
});
