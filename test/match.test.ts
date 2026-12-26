import assert from "node:assert/strict";
import { test } from "node:test";
import { closest, isCandidate, isOtherBrand, mayBeSame, queryFor } from "../src/match.js";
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

test("no candidate of another brand or out of stock; an unknown size is for the agent to check", () => {
  const wanted = product("Рис Prosto, 8х62.5 г", "Prosto");
  assert.ok(isCandidate(wanted, product("Рис 500 г", "PROSTO")));
  assert.ok(!isCandidate(wanted, product("Рис 500 г")));
  assert.ok(isCandidate(wanted, product("Рис", "Prosto")));
  assert.ok(!isCandidate(wanted, product("Рис 500 г", "Prosto", { available: false })));
});

test("weighed goods are found by their main word, also in bags", () => {
  const onion = product("Лук репчатый", undefined, { byWeight: true });
  assert.ok(isCandidate(onion, product("Лук белый 1 кг")));
  assert.ok(isCandidate(onion, product("Свежий лук", undefined, { byWeight: true })));
  assert.ok(!isCandidate(onion, product("Морковь", undefined, { byWeight: true })));
  assert.ok(!isCandidate(onion, product("Лук", undefined, { byWeight: true, available: false })));
  assert.ok(mayBeSame(product("Картофель 1 кг", undefined, { byWeight: true }), product("Картофель 2 кг", undefined, { byWeight: true })));
});

test("a brand is another one only when both are known and no name has the other's", () => {
  assert.ok(isOtherBrand(product("Палочки", "Любава"), product("Палочки", "KOTAS")));
  assert.ok(!isOtherBrand(product("Палочки", "Любава"), product("Палочки")));
  assert.ok(!isOtherBrand(product("Сыр", "Ласковое лето"), product("Сыр Ласковое Лето", "Савушкин")));
  assert.ok(!isOtherBrand(product("Сыр Ласковое Лето", "Савушкин"), product("Сыр", "Ласковое лето")));
});

test("a brand may be only in the name, under the name of the factory, or spelled in Belarusian", () => {
  assert.ok(isCandidate(product("Сыр плавленый Ласковое лето, 170 г", "Ласковое лето"), product("Сыр плав Ласковое Лето Слив 170г п/ст", "Савушкин")));
  assert.ok(isCandidate(product("Хлеб Фитнес нарезанный, 250 г", "Слуцкий каравай"), product("Хлеб форм Фитнес стер нарез 250г уп", "Слуцкi Каравай")));
  // Too short to be looked for inside a name.
  assert.ok(!isCandidate(product("Чай Лис, 100 г", "Лис"), product("Чай листовой 100 г")));
});

test("goods without a brand are compared by their words", () => {
  const wanted = product("Лепешка Roti замороженная, 450 г");
  assert.ok(isCandidate(wanted, product("Лепешка Roti", "Ризык")));
  assert.ok(!isCandidate(wanted, product("Лепешка тонкая 450 г", "Ризык")));
  assert.ok(isCandidate(product("Сметана, 400 г"), product("Сметана 400 г", "Минская марка")));
  assert.ok(!isCandidate(product("Сметана, 400 г"), product("Кефир 400 г", "Минская марка")));
  assert.ok(isCandidate(product("Чай, 100 г"), product("Чай чёрный 100 г", "Greenfield")));
  assert.ok(!isCandidate(product("Чай, 100 г"), product("Печенье 100 г", "Витьба")));
});

test("a short brand must be equal, a longer one may be part of the other", () => {
  assert.ok(isCandidate(product("Творог 200 г", "Савушкин"), product("Творог 200 г", "Савушкин продукт")));
  assert.ok(!isCandidate(product("Чай 100 г", "Як"), product("Чай 100 г", "Маяк")));
});

test("the query is the first word, the brand and the percentage", () => {
  assert.equal(queryFor(product("Сметана Брест-Литовск 20%, 380 г", "Брест-Литовск")), "Сметана Брест-Литовск 20%");
  assert.equal(queryFor(product("Coca-Cola, 1 л", "Coca-Cola")), "Coca-Cola");
  assert.equal(queryFor(product("Сыр плавленый, 200 г", "Сыробогатов")), "Сыр Сыробогатов");
  assert.equal(queryFor(product("Лепешка Roti замороженная, 450 г")), "Лепешка Roti");
  assert.equal(queryFor(product("Сметана")), "Сметана");
  assert.equal(queryFor(product("Молоко, 1 л")), "Молоко");
  assert.equal(queryFor(product("Кефир 2,5% 950 г")), "Кефир 2,5%");
  assert.equal(queryFor(product("Рис,900 гр")), "Рис");
  assert.equal(queryFor(product("7Up, 1 л")), "7Up");
  assert.equal(queryFor(product("Продукт копчено-вареный из мяса Рулет ароматный 1 кг", "Ганна")), "Рулет Ганна");
  assert.equal(queryFor(product("П/ф в тесте Подушечки Потешные зам 430г")), "Подушечки Потешные");
  assert.equal(queryFor(product("Продукт творожный 5%")), "Продукт творожный");
});

test("the candidate with the same variety comes first", () => {
  const names = ["Кетчуп Heinz острый", "Кетчуп Heinz томатный", "Крупа"];
  assert.deepEqual(closest(product("Хайнц кетчуп томатная классика"), names.map((n) => product(n))).map((p) => p.name), [names[1], names[0], names[2]]);
});

test("goods by weight are offered for a piece only when the brand matches, after the pieces", () => {
  const wanted = product("Сулугуни Sveza, 200 г", "Sveza");
  const [piece, weighed] = [product("Сулугуни", "Sveza"), product("Сулугуни", "Sveza", { byWeight: true })];
  assert.ok(isCandidate(wanted, weighed));
  assert.ok(isCandidate(wanted, product("Сулугуни Sveza вес", undefined, { byWeight: true })));
  assert.ok(!isCandidate(wanted, product("Сулугуни", "Савушкин", { byWeight: true })));
  assert.ok(!isCandidate(product("Сулугуни, 200 г"), weighed));
  assert.deepEqual(closest(wanted, [weighed, piece]), [piece, weighed]);
});

test("another number of pieces is not the same product, but is offered", () => {
  const eggs = (count: string) => product(`Яйца куриные ${count}`);
  assert.deepEqual([mayBeSame(eggs("10 шт"), eggs("20 шт")), mayBeSame(eggs("10 шт"), eggs("10 шт")), mayBeSame(eggs("10 шт"), eggs("")), mayBeSame(eggs("10 шт"), eggs("600 г"))], [false, true, true, true]);
  assert.ok(isCandidate(eggs("10 шт"), eggs("20 шт")));
});
