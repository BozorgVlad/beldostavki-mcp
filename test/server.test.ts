import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { parseFlags } from "../src/flags.js";

const entry = join(import.meta.dirname, "../src/index.js");

/** Runs the real server with an empty home folder, so no saved login is used. No test here may send a request. */
async function withServer(args: string[], work: (request: (method: string, params: object) => Promise<any>, home: string) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "beldostavki-test-"));
  const server = spawn(process.execPath, [entry, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  try {
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const request = async (method: string, params: object) => {
      send({ id: ++id, method, params });
      return JSON.parse((await lines.next()).value!).result;
    };
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    send({ method: "notifications/initialized" });
    await work(request, home);
    server.stdin.end();
    assert.equal(await exited, 0);
  } finally {
    server.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

test("--stores limits the stores and refuses unknown names", () => {
  const parseStores = (args: string[]) => parseFlags(args).stores;
  assert.deepEqual(parseStores([]), ["edostavka", "gippo", "green"]);
  assert.deepEqual(parseStores(["--stores", "green,gippo"]), ["gippo", "green"]);
  assert.deepEqual(parseStores(["--stores=edostavka"]), ["edostavka"]);
  assert.throws(() => parseStores(["--stores", "evroopt"]), /Unknown store "evroopt".*edostavka, gippo, green/);
  assert.throws(() => parseStores(["--stores="]), /needs a list/);
  assert.throws(() => parseStores(["--store", "green"]), /Unknown option '--store'/);
  assert.throws(() => parseStores(["--stores"]), /argument missing/);
});

test("the server offers its tools with plain schemas", { timeout: 20_000 }, () =>
  withServer([], async (request, home) => {
    const { tools } = await request("tools/list", {});
    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["compare_basket", "get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products", "set_delivery_address", "shopping_rules", "update_cart"]);
    assert.doesNotMatch(JSON.stringify(tools), /anyOf|oneOf|\$ref|exclusiveM/);
    // So that a client can allow reading without asking, and ask before each change.
    assert.deepEqual(tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => [t.name, t.annotations.destructiveHint]), [["compare_basket", false], ["update_cart", true], ["shopping_rules", false], ["login", false], ["set_delivery_address", true]]);
    // These parts of a definition are in the context of every conversation.
    const size = JSON.stringify(tools.map(({ name, description, inputSchema }: any) => ({ name, description, inputSchema }))).length;
    assert.ok(size < 9_700, `${size} characters`);

    const cart = await request("tools/call", { name: "get_cart", arguments: {} });
    assert.equal(cart.isError, true);
    assert.deepEqual(cart.content[0].text.match(/^(#|status:).*/gm), ["edostavka", "gippo", "green"].flatMap((name) => [`# ${name}`, "status: login_required"]));

    const wrong = await request("tools/call", { name: "get_product", arguments: { store: "gippo", id: "149747" } });
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0].text, /not an id of gippo/);

    // Nobody is signed in here, so nothing can be written.
    const update = async (items: object[]) => request("tools/call", { name: "update_cart", arguments: { store: "gippo", items } });
    mkdirSync(join(home, ".beldostavki-mcp"), { recursive: true });
    writeFileSync(join(home, ".beldostavki-mcp", "gippo-ids.txt"), "g12 994675c5-ee2e-48f8-9678-be6f27d280f8\n");
    const refused = await update([{ id: "g12", quantity: 1 }]);
    assert.deepEqual([refused.isError, JSON.parse(refused.content[0].text).status], [true, "login_required"]);
    assert.match((await update([{ id: "149747", quantity: 1 }])).content[0].text, /not an id of gippo/);

    const picks = [{ store: "gippo", id: "149747", quantity: 1, match: "exact" }];
    const basket = await request("tools/call", { name: "compare_basket", arguments: { items: [{ name: "молоко", picks }] } });
    assert.equal(basket.isError, true);
    assert.match(basket.content[0].text, /not an id of gippo/);
  }));

test("shelf prices are offered only with their flag", { timeout: 20_000 }, () =>
  withServer(["--shelf-prices"], async (request) => {
    assert.deepEqual([parseFlags([]).shelfPrices, parseFlags(["--shelf-prices", "--stores", "green"]).shelfPrices], [false, true]);
    const { tools } = await request("tools/list", {});
    const tool = tools.find((t: any) => t.name === "get_shelf_prices");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.doesNotMatch(JSON.stringify(tool), /anyOf|oneOf|\$ref|exclusiveM/);
    const size = JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }).length;
    assert.ok(size < 1_700, `${size} characters`);
    const wrong = await request("tools/call", { name: "get_shelf_prices", arguments: { store: "gippo", items: [{ id: "149747" }] } });
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0].text, /not an id of gippo/);
  }));

test("a server with one store has no tools and names of the others", { timeout: 20_000 }, () =>
  withServer(["--stores", "edostavka"], async (request) => {
    const { tools } = await request("tools/list", {});
    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["get_cart", "get_orders", "get_product", "login", "search_products", "shopping_rules", "update_cart"]);
    assert.doesNotMatch(JSON.stringify(tools), /gippo|green/i);
  }));

test("a server without Edostavka does not mention it", { timeout: 20_000 }, () =>
  withServer(["--stores", "gippo"], async (request) => {
    const { tools } = await request("tools/list", {});
    assert.doesNotMatch(JSON.stringify(tools), /edostavka|evroopt|green/i);
  }));

test("every file of a release names the same version", () => {
  const root = join(import.meta.dirname, "../..");
  const version = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8")).version;
  const [own] = /(?<=version: ")[^"]+/.exec(readFileSync(join(root, "src/server.ts"), "utf8"))!;
  assert.deepEqual([version("manifest.json"), version("package-lock.json"), own], Array(3).fill(version("package.json")));
});
