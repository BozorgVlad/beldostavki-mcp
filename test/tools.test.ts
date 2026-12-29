import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { STORES } from "../src/stores/types.js";

// The remembered pairs of the user are not for tests.
process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), "beldostavki-tools-"));
after(() => rmSync(process.env.HOME!, { recursive: true, force: true }));
// After that, because the places of the logins are fixed when their file is loaded.
const { createServer } = await import("../src/server.js");
const { SiteApi } = await import("../src/stores/site-api.js");
const { EdostavkaApi } = await import("../src/stores/edostavka-api.js");
const { Edostavka } = await import("../src/stores/edostavka.js");
const { GIPPO, Gippo } = await import("../src/stores/gippo.js");
const { GREEN, Green } = await import("../src/stores/green.js");
/** The real one is shared with the server that the user may be running. */
const lock = ((_store: unknown, work: () => unknown) => work()) as any;

const product = { id: "1", name: "Молоко", price: 2, byWeight: false, available: true, barcodes: ["4810000000000"] };
/** Calls one tool of a server whose stores answer from memory. */
async function call(name: string, args: object, cart: Record<string, number> = { 1: 1 }, shops?: any, confirm?: () => boolean) {
  const asked: unknown[][] = [];
  const shop = {
    checkout: "Sign in.",
    isId: () => true,
    signedIn: async () => true,
    forgetSearches: () => asked.push(["forget"]),
    search: async (queries: string[]) => (asked.push(["search", ...queries]), { results: queries.map((query) => ({ query, products: [product] })) }),
    product: async () => ({ product, details: {} }),
    products: async (ids: string[]) => ({ products: ids.map(() => ({ value: product })) }),
    delivery: async () => null,
    orders: async (last: number) => (asked.push(["orders", last]), []),
    cart: async () => ({ items: Object.entries(cart).map(([id, quantity]) => ({ id, name: "Молоко", quantity })), goodsTotal: 40, delivery: { price: 5, freeFrom: 60 }, cartUrl: "" }),
    put: async (amounts: { id: string; quantity: number }[]) => amounts.map((a) => ({ value: (cart[a.id] = a.quantity) })),
    remove: async (ids: string[]) => ids.map((id) => ({ value: delete cart[id] })),
  } as any;
  const attempt = { signIn: async (_: unknown, switching: boolean) => (asked.push(["signIn", switching]), "new") } as any;
  const [client, side] = InMemoryTransport.createLinkedPair();
  await createServer([...STORES], shops ?? { edostavka: shop, gippo: shop, green: shop }, { edostavka: attempt, gippo: attempt, green: attempt }, lock).connect(side);
  const reply = (id: number) => new Promise<any>((resolve) => (client.onmessage = (m: any) => {
    if (m.method === "elicitation/create" && confirm) {
      void client.send({ jsonrpc: "2.0", id: m.id, result: { action: "accept", content: { remove: confirm() } } });
    } else if (m.id === id) resolve(m.result);
  }));
  await client.start();
  const ready = reply(1);
  await client.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: confirm ? { elicitation: { form: {} } } : {}, clientInfo: { name: "t", version: "1" } } });
  await ready;
  await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const result = reply(2);
  await client.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  const { content, isError } = await result;
  return { text: content[0].text as string, isError: Boolean(isError), asked, cart };
}

test("each tool passes its options on and shows its own view", async () => {
  assert.match((await call("search_products", { queries: ["молоко"], stores: ["green"] })).text, /^# green\nid\|name\|price\n## молоко/);
  assert.doesNotMatch((await call("get_product", { store: "green", id: "1" })).text, /barcodes|byWeight/);
  assert.match((await call("update_cart", { store: "green", items: [{ id: "1", quantity: 1 }] })).text, /^store: green\ndone:/);
  assert.deepEqual((await call("get_orders", { stores: ["green"], last: 2 })).asked, [["orders", 2]]);
  assert.deepEqual((await call("login", { store: "edostavka", switchAccount: true })).asked, [["signIn", true], ["forget"]]);
  const items = [{ name: "молоко", picks: [{ store: "green", id: "1", quantity: 1, match: "exact" }] }];
  const basket = await call("compare_basket", { items, stores: ["green", "gippo"], find: false });
  assert.match(basket.text, /^# (green|gippo)\nstatus: ok/);
  assert.deepEqual(basket.asked, []);
});

/** The real stores on fake sites that nobody is signed in to. Each sells one product. */
function guestShops() {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
  const title = "Сметана 20%, 380 г";
  const answers: Record<string, unknown> = {
    "search/full": { listing: { products: [{ productId: 1, productName: title, price: { discountedPrice: 3 }, restInformation: { isAvailable: true } }] } },
    "/api/guest/initial-data": { market_id: 73 },
    "/api/guest/markets/73": { id: 73 },
    "/api/guest/shop/products": { data: [{ id: "a", title, markets: [{ id: 73, proposal: { price: 3 } }] }] },
    "/search": { products: [{ id: "1" }] },
    "/api/v1/products": { items: [{ id: 1, title, storeProduct: { price: 300, isActive: true } }] },
    "/api/v1/products/1": { id: 1, title },
  };
  const fetchFn = (async (url: string | URL) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/") return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
    const answer = answers[searchParams.get("path") ?? pathname];
    return answer ? json(answer) : json({}, 401);
  }) as unknown as typeof fetch;
  const nobody = () => undefined;
  return {
    edostavka: new Edostavka(new EdostavkaApi(nobody, fetchFn, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 })),
    gippo: new Gippo(new SiteApi(GIPPO, nobody, fetchFn), { short: (id: string) => id, full: (id: string) => id }),
    green: new Green(new SiteApi(GREEN, nobody, fetchFn)),
  };
}

test("a guest gets prices, and each store says once that they may differ at the user's address", async () => {
  const items = ["сметана", "сметана 2"].map((name) => ({ name, picks: [{ store: "green", id: "1", quantity: 1, match: "exact" }] }));
  const answers = [
    await call("search_products", { queries: ["сметана", "сметана 20%"] }, {}, guestShops()),
    await call("compare_basket", { items }, {}, guestShops()),
  ];
  assert.equal(answers[0]!.text.match(/Сметана 20%, 380 г\|3/g)!.length, 3);
  assert.match(answers[1]!.text, /^goodsTotal: 6$/m);
  for (const { text } of answers) {
    const parts = text.split(/^# /m).filter((part) => /^(edostavka|gippo|green)\n/.test(part));
    assert.equal(parts.length, 3, text);
    for (const part of parts) {
      assert.match(part, /^note: Not signed in.* may differ at the user's address.* offer to sign in or choose an address.* optional/m);
      assert.equal(part.match(/user's address/g)!.length, 1);
    }
  }
});

test("a cart can be replaced and brought back in a later call", async () => {
  const cart = { 1: 2, 2: 5 };
  const change = await call("update_cart", { store: "green", items: [{ id: "3", quantity: 1 }], replace: true }, cart, undefined, () => true);
  assert.deepEqual(cart, { 3: 1 });
  const undo = /^undo: (\w+)$/m.exec(change.text)![1]!;
  const { text } = await call("get_cart", { stores: ["green"], earlier: true }, cart);
  assert.match(text, new RegExp(`^earlier:\nid\\|time\\|products\\|goodsTotal\n\\w+\\|[-\\d: ]+\\|1\\|40\n${undo}\\|\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\\|2\\|40$`, "m"));
  assert.doesNotMatch((await call("get_cart", { stores: ["green"] }, cart)).text, /earlier/);
  // Both ways to see a cart say what it costs and how to get to it.
  for (const shown of [text, change.text]) assert.match(shown, /^deliveryPrice: 5\ntoFreeDelivery: 20\nwithDelivery: 45\n(cartUrl: \n)?checkout: Sign in\.$/m);
  assert.doesNotMatch((await call("get_cart", { stores: ["green"] }, {})).text, /checkout|withDelivery/);
  const back = await call("update_cart", { store: "green", restore: undo }, cart, undefined, () => true);
  assert.deepEqual(cart, { 1: 2, 2: 5 });
  assert.match(back.text, /^removed: 3 Молоко$/m);
  // Of another store, together with items, and nothing at all.
  for (const args of [{ store: "gippo", restore: undo }, { store: "green", restore: undo, items: [{ id: "1", quantity: 1 }] }, { store: "green", restore: undo, replace: true }, { store: "green" }]) {
    assert.ok((await call("update_cart", args, cart)).isError, JSON.stringify(args));
  }
  assert.deepEqual(cart, { 1: 2, 2: 5 });
  assert.equal((await call("update_cart", { store: "green", replace: true }, {})).isError, false);
});

test("rules of the user stand above what is found, until they are removed", async () => {
  assert.doesNotMatch((await call("search_products", { queries: ["кешью"], stores: ["green"] })).text, /rules/);
  assert.equal((await call("shopping_rules", { add: ["кешью только\nжареный"] })).text, '{"rules":["кешью только жареный"]}');
  assert.match((await call("search_products", { queries: ["кешью"], stores: ["green"] })).text, /^rules of the user: кешью только жареный\n# green/);
  const items = [{ name: "молоко", picks: [{ store: "green", id: "1", quantity: 1, match: "exact" }] }];
  assert.match((await call("compare_basket", { items })).text, /^rules of the user: кешью/);
  assert.match((await call("get_orders", { stores: ["green"] })).text, /^rules of the user: кешью только жареный\n# green/);
  const wrong = await call("shopping_rules", { remove: ["кешью"] });
  assert.ok(wrong.isError && /exactly as in the list: кешью только жареный/.test(wrong.text));
  assert.equal((await call("shopping_rules", { remove: ["кешью только жареный"] })).text, '{"rules":[]}');
  assert.equal((await call("shopping_rules", {})).text, '{"rules":[]}');
});

test("without an interactive client a full clear needs confirmation", async () => {
  for (const change of [{ replace: true }, { items: [{ id: "1", quantity: 0 }] }]) {
    const result = await call("update_cart", { store: "green", ...change });
    assert.equal(result.isError, true);
    assert.deepEqual(result.cart, { 1: 1 });
  }
});

test("declining or editing during confirmation prevents all writes", async () => {
  for (const accept of [false, true]) {
    const cart = { 1: 1 };
    const result = await call("update_cart", { store: "green", replace: true, items: [{ id: "2", quantity: 1 }] }, cart, undefined, () => {
      if (accept) cart[1] = 3;
      return accept;
    });
    assert.ok(result.isError);
    assert.deepEqual(cart, { 1: accept ? 3 : 1 });
  }
});
