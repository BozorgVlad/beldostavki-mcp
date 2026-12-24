import assert from "node:assert/strict";
import { test } from "node:test";
import type { Product } from "../src/stores/types.js";
import { cardView, cartLine, searchView } from "../src/stores/view.js";

const sourCream: Product = {
  id: "1", name: "Сметана Брест-Литовск 20%, 380 г", brand: "Брест-Литовск", price: 3.81, byWeight: false, size: "380 г",
  unitPrice: "10.03/kg", minQuantity: 1, step: 1, maxQuantity: 9, rating: 5, ratingCount: 97, available: true, url: "https://example.by/1",
};
const potatoes: Product = { id: "2", name: "Картофель", price: 0.99, byWeight: true, packKg: 2.6, packMinKg: 2.5, packPrice: 2.57, available: true };

test("search returns only what helps to choose", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(searchView(sourCream))), {
    id: "1", name: "Сметана Брест-Литовск 20%, 380 г", price: 3.81, unitPrice: "10.03/kg", rating: 5, ratingCount: 97,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(searchView(potatoes))), { id: "2", name: "Картофель", price: 0.99, per: "kg", pack: "2.5-2.6 kg", packPrice: 2.57 });
  assert.ok(JSON.stringify(searchView(sourCream)).length < 160);
});

test("a brand, a size or a missing product is named when the name does not tell", () => {
  const view = JSON.parse(JSON.stringify(searchView({ ...sourCream, name: "Сметана 20%", available: false, step: 2, minQuantity: 2 })));
  assert.equal(view.brand, "Брест-Литовск");
  assert.equal(view.size, "380 г");
  assert.equal(view.available, false);
  assert.equal(view.step, 2);
  assert.equal(JSON.parse(JSON.stringify(searchView({ ...potatoes, packKg: undefined, packMinKg: undefined }))).pack, "unknown, cannot be ordered");
});

test("the card adds the link and the stock", () => {
  const view = cardView(sourCream);
  assert.equal(view.url, "https://example.by/1");
  assert.equal(view.maxQuantity, 9);
});

test("a cart line marks sums that depend on weighing", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(cartLine(potatoes, 1, 2.57))), { id: "2", name: "Картофель", quantity: 1, sum: 2.57, approx: true, size: "pack 2.5-2.6 kg" });
});
