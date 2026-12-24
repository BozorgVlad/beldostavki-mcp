import assert from "node:assert/strict";
import { test } from "node:test";
import { closest, isCandidate, mayBeSame, queryFor } from "../src/match.js";
import type { Product } from "../src/stores/types.js";

const product = (name: string, brand?: string, extra: Partial<Product> = {}): Product => ({ id: "1", name, brand, byWeight: false, available: true, ...extra });

test("candidates share the brand in any alphabet, the size and the percentage", () => {
  const wanted = product("Майонез Махеевъ Провансаль 50,5%, 770 г", "Махеевъ");
  assert.ok(isCandidate(wanted, product("Майонез провансаль 50.5% 770г", "Maheev")));
  // The size may be apart from the name, and differ by a rounding.
  assert.ok(isCandidate(wanted, product("Майонез", "МАХЕЕВ", { size: "767 г" })));
  assert.ok(!isCandidate(wanted, product("Майонез", "МАХЕЕВ", { size: "750 г" })));
  assert.ok(!isCandidate(wanted, product("Майонез 67% 770г", "Maheev")));
  assert.ok(!isCandidate(wanted, product("Майонез 50.5% 380г", "Maheev")));
  assert.ok(!isCandidate(wanted, product("Майонез 50.5% 770г", "Слобода")));
  assert.ok(!isCandidate(wanted, product("Майонез 50.5% 770 мл", "Maheev")));
});

test("no candidate without a brand or a size, out of stock or sold by weight", () => {
  const wanted = product("Рис Prosto, 8х62.5 г", "Prosto");
  assert.ok(isCandidate(wanted, product("Рис 500 г", "PROSTO")));
  assert.ok(!isCandidate(wanted, product("Рис 500 г")));
  assert.ok(!isCandidate(wanted, product("Рис", "Prosto")));
  assert.ok(!isCandidate(wanted, product("Рис 500 г", "Prosto", { available: false })));
  assert.ok(!isCandidate(wanted, product("Рис 500 г", "Prosto", { byWeight: true })));
});

test("a short brand must be equal, a longer one may be part of the other", () => {
  assert.ok(isCandidate(product("Творог 200 г", "Савушкин"), product("Творог 200 г", "Савушкин продукт")));
  assert.ok(!isCandidate(product("Чай 100 г", "Як"), product("Чай 100 г", "Маяк")));
});

test("the query is the first word, the brand and the percentage", () => {
  assert.equal(queryFor(product("Сметана Брест-Литовск 20%, 380 г", "Брест-Литовск")), "Сметана Брест-Литовск 20%");
  assert.equal(queryFor(product("Coca-Cola, 1 л", "Coca-Cola")), "Coca-Cola");
  assert.equal(queryFor(product("Сыр плавленый, 200 г", "Сыробогатов")), "Сыр Сыробогатов");
  assert.equal(queryFor(product("Сметана 20%, 380 г")), undefined);
  assert.equal(queryFor(product("Сметана", "Брест-Литовск")), undefined);
});

test("the candidate with the same variety comes first", () => {
  const names = ["Кетчуп Heinz острый", "Кетчуп Heinz томатный", "Крупа"];
  assert.deepEqual(closest(product("Хайнц кетчуп томатная классика"), names.map((n) => product(n))).map((p) => p.name), [names[1], names[0], names[2]]);
});

test("unknown sizes do not contradict, different ones do", () => {
  assert.ok(mayBeSame(product("Яйца куриные С1"), product("Яйца 10 шт")));
  assert.ok(!mayBeSame(product("Молоко 0.9 л"), product("Молоко 1 л")));
});
