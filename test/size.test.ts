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
  assert.equal(parseSize("Сахар 1 000 г"), undefined);
  for (const name of ["Мука в/с №1 500 г", "Barilla № 5 500 г", "Кофе 3 в 1 500 г", "Сыр №5 - 500 г", "Чай 2025 - 0,5 кг"]) assert.deepEqual(parseSize(name), g(500), name);
  // A hostile name must not keep the server busy.
  const began = performance.now();
  for (const parse of [parseSize, parsePercent, parseRange]) parse("1".repeat(100_000));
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
