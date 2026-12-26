import assert from "node:assert/strict";
import { test } from "node:test";
import { asText, basketText, storesText, updateText } from "../src/text.js";

test("a list is a table, a list inside a list goes below its owner", () => {
  const orders = [
    { date: "2026-11-09", status: undefined, products: [{ id: "1", name: "Хурма", quantity: 2 }, { id: "2", name: "Сыр | 5%\nid|9" }] },
    { date: "2026-11-08", error: "HTTP 500" },
    { date: "2026-11-07", products: [] },
  ];
  assert.equal(storesText({ green: { status: "ok", orders }, gippo: { status: "ok", orders: [], delivery: null, note: undefined } }), `# green
status: ok
orders, each with its products (id|name|quantity):
- date: 2026-11-09
1|Хурма|2
2|Сыр / 5% id/9
- date: 2026-11-08, error: HTTP 500
- date: 2026-11-07, products: none
# gippo
status: ok
orders: none
delivery: null`);
  assert.equal(asText({ items: [{ id: "1", approx: undefined, sum: 0 }, { id: "2", available: false }], delivery: { price: 5 }, names: ["a", "b; c"] }), `items:
id|sum|available
1|0
2||false
delivery: {"price":5}
names: a; b, c`);
});

test("a changed cart names what is in it, and only the ids of the rest", () => {
  const late = { status: "not_attempted", requested: 1, quantity: 0, reason: "Out of time." };
  assert.equal(updateText({
    store: "gippo",
    done: [{ id: "a", name: "Соль", quantity: 1, was: 3, sum: 1.2 }, { id: "b", name: "Мыло", quantity: 0, was: 2 }, { id: "x", quantity: 0, was: 0 }],
    problems: [{ id: "c", status: "failed", reason: "out of stock" }, { id: "d", name: "Сыр", ...late }, { id: "e", name: "Чай", ...late }],
    otherItems: undefined,
    goodsTotal: 1.2,
  } as Parameters<typeof updateText>[0]), `store: gippo
done:
id|name|quantity|was|sum
a|Соль|1|3|1.2
removed: b Мыло
notInCart: x
problems:
id|status|reason
c|failed|out of stock
not_attempted:
reason|ids
Out of time.|d e
goodsTotal: 1.2`);
});

test("a comparison lists together what was not found", () => {
  const notPicked = [{ item: "сыр", candidates: [{ id: "1", name: "Сыр" }] }, { item: "хлеб", candidates: [] }, { item: "чай", candidates: [] }, { item: "бананы", reason: "by weight" }];
  assert.equal(basketText({ stores: { green: { status: "ok", notPicked } } }), `# green
status: ok
notPicked, each with its candidates (id|name):
- item: сыр
1|Сыр
- item: бананы, reason: by weight
nothingSimilar: хлеб; чай`);
  assert.match(basketText({ stores: {}, compared: [{ stores: "gippo, green", items: 1 }], split: { goodsTotal: 2 } }), /# all stores\ncompared:\nstores\|items\ngippo, green\|1\nsplit: /);
});
