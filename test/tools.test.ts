import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer } from "../src/server.js";
import { STORES } from "../src/stores/types.js";

// The remembered pairs of the user are not for tests.
process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), "beldostavki-tools-"));
after(() => rmSync(process.env.HOME!, { recursive: true, force: true }));

const product = { id: "1", name: "Молоко", price: 2, byWeight: false, available: true, barcodes: ["4810000000000"] };
/** Calls one tool of a server whose stores answer from memory. */
async function call(name: string, args: object) {
  const asked: unknown[][] = [];
  const shop = {
    isId: () => true,
    signedIn: async () => true,
    forgetSearches: () => asked.push(["forget"]),
    search: async (queries: string[]) => (asked.push(["search", ...queries]), { results: queries.map((query) => ({ query, products: [product] })) }),
    product: async () => ({ product, details: {} }),
    products: async (ids: string[]) => ({ products: ids.map(() => ({ value: product })) }),
    delivery: async () => null,
    orders: async (last: number) => (asked.push(["orders", last]), []),
    cart: async () => ({ items: [{ id: "1", name: "Молоко", quantity: 1 }], cartUrl: "" }),
  } as any;
  const attempt = { signIn: async (_: unknown, switching: boolean) => (asked.push(["signIn", switching]), "new") } as any;
  const [client, side] = InMemoryTransport.createLinkedPair();
  await createServer([...STORES], { edostavka: shop, gippo: shop, green: shop }, { edostavka: attempt, gippo: attempt, green: attempt }).connect(side);
  const reply = (id: number) => new Promise<any>((resolve) => (client.onmessage = (m: any) => m.id === id && resolve(m.result)));
  await client.start();
  const ready = reply(1);
  await client.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  await ready;
  await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const result = reply(2);
  await client.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  return { text: (await result).content[0].text as string, asked };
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
