import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePercent, parseRange, parseSize, unitPrice } from "../src/size.js";

const g = (amount: number) => ({ amount, unit: "g" });
const ml = (amount: number) => ({ amount, unit: "ml" });

test("sizes are read from real product names", () => {
  const cases: [string, unknown][] = [
    ["Сметана Брест-Литовск 20%, 380 г", g(380)],
    ["Молоко Здравушка, 3.2%, 0.93 л", ml(930)],
    ["Рис Prosto, 8х62.5 г", g(500)],
    ["Вода Aura, 6х1.5 л", ml(9000)],
    ["Сахар бел 5г*50шт", g(250)],
    ["Чай пакетир. 100пак по 2г", g(200)],
    ["Чай пакетированный 25* 2 г", g(50)],
    ["Чай 25пак х 2г", g(50)],
    ["Рис 4пак*100г, 400г", g(400)],
    ["Мука М54-28 ф.2 кг", g(2000)],
    ["Капля 50% 200 г пакет 200г", g(200)],
    ["Кефир 0,5 кг п-п 500г", g(500)],
  ];
  for (const [name, size] of cases) assert.deepEqual(parseSize(name), size, name);
});

test("an unclear size is unknown, not a guess", () => {
  assert.equal(parseSize("Консервы 300г/170г"), undefined);
  assert.equal(parseSize("Банан"), undefined);
  assert.equal(parseSize("Подгузники 9-14 кг, 62 шт"), undefined);
  for (const name of ["Мука в/с №1 500 г", "Barilla № 5 500 г", "Кофе 3 в 1 500 г", "Сыр №5 - 500 г", "Чай 2025 - 0,5 кг"]) assert.deepEqual(parseSize(name), g(500), name);
  // A hostile name must not keep the server busy.
  const began = performance.now();
  for (const parse of [parseSize, parsePercent, parseRange]) for (const part of ["1", " ", "1 ", "1-", "№ ", "1 в "]) parse(part.repeat(50_000));
  assert.ok(performance.now() - began < 500);
  assert.equal(parseSize("Чай 10 грамм"), undefined);
  assert.equal(parseSize(undefined), undefined);
});

test("percentages, pack ranges and unit prices", () => {
  assert.equal(parsePercent("Сметана жир. 2,5%"), 2.5);
  assert.equal(parsePercent("Рис"), undefined);
  assert.deepEqual(parseRange("фасовка 0.6 -0.9 кг"), { min: 0.6, max: 0.9 });
  assert.deepEqual(parseRange("0,8-1,5кг"), { min: 0.8, max: 1.5 });
  assert.equal(parseRange("1 кг"), undefined);
  assert.equal(unitPrice(3.81, parseSize("380 г")), "10.03/kg");
  assert.equal(unitPrice(1.89, parseSize("0.33 л")), "5.73/l");
  assert.equal(unitPrice(3, undefined), undefined);
});

test("a range has no size, whatever the unit, the dash and the spaces", () => {
  for (const name of ["Форель филе 300-400 г", "Сок 1-1,5 л", "Сок 1 – 1,5 л", "Икра 90—100гр", "Вода 250\u00a0-\u00a0330\u00a0мл", "Сыр 0,2‑0,3 кг", "Чай 2025 - 0,5 кг, 300-400 г", "Набор 2х100-150 г"]) assert.equal(parseSize(name), undefined, name);
  for (const name of ["Сметана 10-20% 400 г", "Сыр №5 – 400 г", "Кофе 3 в 1 - 400 г", "Coca-Cola 400 г"]) assert.deepEqual(parseSize(name), g(400), name);
  // Packs are in kilograms.
  assert.equal(parseRange("300-400 г"), undefined);
  assert.deepEqual(parseRange("0,8\u00a0—\u00a01,5\u00a0кг"), { min: 0.8, max: 1.5 });
});

test("a number that may be thousands has no size, and no size is zero", () => {
  for (const name of ["Сахар 1 000 г", "Сахар 1\u00a0000 г", "Сахар 1\u202f000\u00a0г", "Мука 1 500 г", "Вода 1 250 мл", "Мука №1 1 000 г", "Вода 6х1 500 мл", "Сахар 1.000 г", "Мука 1,500 г", "Сахар1 000 г", "Сахар №1 000 г", "Сахар 0 г"]) assert.equal(parseSize(name), undefined, name);
  for (const name of ["Молоко 2,5% 900 г", "Молоко 2,5 900 г", "Кофе 2в1 900 г", "Мёд 2025 900 г", "Мука №15 900 г", "Мука 0.900 кг"]) assert.deepEqual(parseSize(name), g(900), name);
});

test("the end of a code or a grade does not make a size unclear", () => {
  const names = ["Креветки Vici в/м 41/50 330г", "Креветка зам 26/30 500г", "Чай чёрный листовой BOP1 100г", "Сахар белый кристаллич ТС2 250 г", "Мука М54-28 500 г"];
  assert.deepEqual(names.map((name) => parseSize(name)?.amount), [330, 500, 100, 250, 500]);
  assert.equal(parseSize("Мука 1 500 г"), undefined);
});

test("a dash or a slash before thousands is no code", () => {
  for (const name of ["Сахар –1 500 г", "Мука-1 500 г", "Сахар/1 500 г", "Сахар 1\u00a0500 г"]) assert.equal(parseSize(name), undefined, name);
});
