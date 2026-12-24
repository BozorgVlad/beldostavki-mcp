# beldostavki-mcp, part 2: comparing baskets. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tool `compare_basket` that prices one shopping list in Edostavka, Gippo and Green, finds the same products where the agent picked none, and reports totals that can be compared.

**Architecture:** The stores learn to price many products in one call and, for Gippo and Green, to find a product by barcode. `compare.ts` counts and `match.ts` compares products, both without network. `basket.ts` asks the stores in parallel and puts the answer together, so one failing store never hides another.

**Tech Stack:** Node.js 22+, TypeScript, `@modelcontextprotocol/server` ^2.6.0, `zod` ^4.6.7, `node --test`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`, section "compare_basket"

**Start:** branch `feat/comparing` from `master`. Part 1 is merged there, 127 tests pass.

## How far this code is checked

The code below was written and run in a copy of the repository on 2026-12-24. After each task the tests passed with the numbers given there. A separate agent reviewed it; its nine important findings are fixed: eight in the code, each with a test, and one wrong claim in the spec. Of 26 deliberate mistakes put into the code, the tests catch all but one: they do not see how many search results are looked through. 20,000 random lists with random failures lost no item and put none into two lists of a store.

It was also run against the live sites, reading only:

- 10 goods with picks in every store: 2.7 seconds after a search, all 10 in common.
- 10 goods picked only in Gippo: Green had 8 of them by barcode, two of these out of stock.
- 50 goods in a fresh process: Gippo and Green priced all of them. Edostavka priced 9 in 45 seconds, because its cards took about 5 seconds each at that moment, and reported the other 41 as `not_attempted`. Since then prices have 30 seconds of the call, and the cards stay in the cache: 6 cards took 4.3 seconds, the repeated call 1 second. The run with 50 goods was not repeated after that change.
- A separate agent with a list of 7 goods used two searches and one comparison, took the minimum order and the delivery price into account, and answered in 38 seconds. The tool description has changed a little since.
- The sums of 9 products equal the prices of their cards. A remembered pair was found in both directions. The carts did not change.

## Changes to the spec

Task 6 writes these into the spec:

| Spec said | Now | Why |
|---|---|---|
| list `notAttempted` | list `failed` with `status` and `reason` | a price can also be missing because the site refused, and other tools already use these fields |
| `commonTotal` over every store that answered | `common` over every store that has any lines | a store without picks would leave nothing in common |
| candidates have four fields, in the order of the search | fields of a search result, closest name first | measured on 121 products: the right one is first 80 times instead of 42 |
| a split never costs more than one store | it can, and the tool says how it chooses | a cheaper kilogram may come in a larger pack, and substitutes are skipped |
| pricing may take the whole call | 30 seconds of it | a slow store left the others no time to look for missing products |
| a missing item has candidates or nothing | an empty list, or the reason why it was not looked for | nothing looked the same as "not sold there" |
| product cards are never cached | cards read by `compare_basket` are, for 5 minutes | Edostavka may be too slow for a long list in one call |
| `match.ts` holds the remembered pairs | `remembered.ts` does, and `basket.ts` is new | files with one job each |

## Global Constraints

- Code, comments, docs, tool descriptions, field names, enum values and error messages are in English.
- Store names are exactly `edostavka`, `gippo`, `green`, in this order.
- `quantity` always means pieces, or packs for goods sold by weight.
- `price` is what a buyer pays without a loyalty card; card prices are always separate.
- Tool schemas contain no `anyOf`, `oneOf`, `$ref` or `exclusiveMinimum`. All definitions together stay under 8,000 characters.
- No read request starts later than 45 seconds after the call began. One request has 10 seconds.
- Nothing in this part changes a cart, an address or an order. Never call `basket/set-slot`.
- The server reports numbers and never names a winner. Candidates are never counted in a total.
- `~/.beldostavki-mcp/matches.json` holds store names and product ids only. Tests never touch the real file.
- Do not bypass Edostavka's browser check: no forged cookies or headers, no retries after a block.
- No attribution lines in commit messages. Do not push.

## File structure

| File | Responsibility |
|---|---|
| `src/basket.ts` (new) | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
| `src/compare.ts` (new) | lines, totals, common totals and the split, no network |
| `src/match.ts` (new) | brand and size rules, order of candidates, search query |
| `src/remembered.ts` (new) | remembered pairs and their file |
| `src/stores/*.ts` | many prices at once, delivery terms, barcodes |
| `src/session.ts` | `replaceFile` becomes a function of its own |
| `src/index.ts` | the tool |

Changes to existing files are given as diffs. `git apply --ignore-whitespace` accepts them, also with Windows line endings.

### Task 1: Many prices at once, delivery terms without the cart

**Files:**
- Modify: `src/stores/types.ts`, `src/stores/shared.ts`, `src/stores/edostavka-api.ts`, `src/stores/edostavka.ts`, `src/stores/gippo.ts`, `src/stores/green.ts`
- Test: `test/shared.test.ts`, `test/edostavka.test.ts`, `test/gippo.test.ts`, `test/green.test.ts`

**Interfaces:**
- Consumes: the code of part 1
- Produces: `type Outcome<T> = { value: T } | { error: ShopError }`; `each<I, T>(items: I[], one: (item: I) => Promise<T>): Promise<Outcome<T>[]>`; in `Store`: `products(ids: string[], signal?): Promise<{ products: Outcome<Product>[]; note?: string }>` with one outcome for each id in the same order, and `delivery(signal?): Promise<object | null>`; `EdostavkaApi.cached<T>(path: string): T[]`

An id that a store does not know gives an error with `http === 404`; Task 5 depends on it. Green reads all ids in one request. Gippo has no such request (five forms of an `ids` parameter were tried live and ignored), so it reads one card after another. Edostavka takes the products of recent searches from its cache first. `round2` also stops losing a kopeck: 38.83 × 2.5 × 3 gave 291.22.

- [ ] **Step 1: Write the failing tests**

Change `test/shared.test.ts`:

````diff
diff --git a/test/shared.test.ts b/test/shared.test.ts
--- a/test/shared.test.ts
+++ b/test/shared.test.ts
@@ -1,7 +1,7 @@
 import assert from "node:assert/strict";
 import { test } from "node:test";
 import { NotAttempted, ShopError, Unreachable } from "../src/errors.js";
-import { clean, day, eachQuery } from "../src/stores/shared.js";
+import { clean, day, each, eachQuery } from "../src/stores/shared.js";
 
 test("one failed query keeps the others, all failed is an error", async () => {
   const results = await eachQuery(["a", "b"], async (q) => {
@@ -29,3 +29,13 @@ test("site text loses control characters and length, dates are in Minsk time", (
   assert.equal(day("2026-11-08T22:30:00Z"), "2026-11-09");
   assert.equal(day(undefined), undefined);
 });
+
+test("a batch keeps one outcome for each item, and stops after a lost connection", async () => {
+  const outcomes = await each([1, 2, 3, 4], async (n) => {
+    if (n === 2) throw new ShopError("no");
+    if (n === 3) throw new Unreachable("green");
+    return n * 10;
+  });
+  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error.status : o.value)), [10, "failed", "failed", "not_attempted"]);
+  await assert.rejects(each([1], async () => { throw new TypeError("bug"); }), TypeError);
+});
````

Change `test/edostavka.test.ts`:

````diff
diff --git a/test/edostavka.test.ts b/test/edostavka.test.ts
--- a/test/edostavka.test.ts
+++ b/test/edostavka.test.ts
@@ -1,5 +1,5 @@
 import assert from "node:assert/strict";
-import { test } from "node:test";
+import { mock, test } from "node:test";
 import { SiteChanged } from "../src/errors.js";
 import { EdostavkaApi } from "../src/stores/edostavka-api.js";
 import { Edostavka } from "../src/stores/edostavka.js";
@@ -201,3 +201,70 @@ test("a unit price counted per gram is not shown as one per kilogram", async ()
   const products = ((await shop.search(["чай"], options)).results[0] as { products: any[] }).products;
   assert.deepEqual(products.map((p) => p.unitPrice), ["257.23/kg", "37.9/kg", "25/kg"]);
 });
+
+test("prices of products just found need no request, others are read one by one", async () => {
+  const other = { ...sourCream, productId: 7, price: { discountedPrice: 9 } };
+  const { shop, seen } = shopWith({ "search/full": search, "product/7": { product: other } });
+  await shop.search(["сметана"], options);
+  const { products } = await shop.products(["1357000", "7", "8"]);
+  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.price)), [3.81, 9, 404]);
+  const cards = () => seen.map((s) => s.path).filter((p) => p.startsWith("product/"));
+  assert.deepEqual(cards(), ["product/7", "product/8"]);
+  // A repeated call goes on where the first one stopped; a card asked for by itself is always fresh.
+  await shop.products(["7"]);
+  assert.equal(cards().length, 2);
+  await shop.product("7");
+  assert.equal(cards().length, 3);
+  // After a login the prices may be those of another address.
+  shop.forgetSearches();
+  await shop.products(["1357000"]);
+  assert.equal(seen.at(-2)!.path, "product/1357000");
+});
+
+test("prices found as a guest are not passed off as those of the user", async () => {
+  let token: string | undefined = "refused";
+  let now = 1_000_000;
+  const clock = mock.method(Date, "now", () => now);
+  try {
+    const price = (n: number) => ({ ...sourCream, price: { discountedPrice: n } });
+    let works = false;
+    const fetchFn = (async (url: string, init: RequestInit) => {
+      const path = new URL(url).searchParams.get("path");
+      if (!path) return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
+      const own = (init.headers as Record<string, string>).Cookie !== "apiToken=guest";
+      if (own && !works) return json([], 401);
+      if (path === "search/full") return json({ listing: { products: [price(10)] } });
+      return json(path === "user/short-profile" ? profile : { product: { ...price(20), productId: 7 } });
+    }) as unknown as typeof fetch;
+    const shop = new Edostavka(new EdostavkaApi(() => token, fetchFn, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 }));
+    const prices = async (...ids: string[]) => {
+      const { products, note } = await shop.products(ids);
+      return [products.map((o) => ("value" in o ? o.value.price : o.error.message)), Boolean(note)];
+    };
+    await shop.search(["творог"], options);
+    now += 1_000;
+    await shop.search(["сметана"], options);
+    // The refusal is forgotten a second before the search that followed it.
+    now += 5 * 60_000 - 1_000;
+    works = true;
+    assert.deepEqual(await prices("1357000", "7"), [[10, 20], true]);
+    // Now the login works, and nothing found as a guest is left.
+    assert.deepEqual(await prices("7"), [[20], false]);
+    // Another login never sees these answers, nor does anybody after five minutes.
+    await shop.search(["сметана"], options);
+    token = "other";
+    assert.deepEqual(await prices("1357000"), [[20], false]);
+    token = "refused";
+    assert.deepEqual(await prices("1357000"), [[10], false]);
+    now += 5 * 60_000;
+    assert.deepEqual(await prices("1357000"), [[20], false]);
+  } finally {
+    clock.mock.restore();
+  }
+});
+
+test("delivery terms come without the cart", async () => {
+  const { shop } = shopWith({ basket: { expressDeliveryPrice: 11.99 }, "basket/slots": { standard: [{ minOrderAmount: 79 }], express: [{ minOrderAmount: 0 }] } });
+  assert.deepEqual(await shop.delivery(), { standard: { minOrder: [79] }, express: { price: 11.99, minOrder: [0] } });
+  assert.equal(await shopWith({ basket: {}, "basket/slots": {} }).shop.delivery(), null);
+});
````

Change `test/gippo.test.ts`:

````diff
diff --git a/test/gippo.test.ts b/test/gippo.test.ts
--- a/test/gippo.test.ts
+++ b/test/gippo.test.ts
@@ -202,3 +202,18 @@ test("a limit in kilograms does not pass for packs when the pack size is unknown
   const { product } = await shop.product("x");
   assert.deepEqual([product.maxQuantity, product.available], [undefined, true]);
 });
+
+test("prices of many products are read one by one, a missing one keeps the others", async () => {
+  const { shop, seen } = fakeSite();
+  const { products, note } = await shop.products(["a", "nope", "card"]);
+  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.price)), [2.5, 404, 5]);
+  assert.equal(note, undefined);
+  assert.equal(seen.filter((s) => s.request === "GET shop/basket").length, 1);
+});
+
+test("delivery terms do not show the free delivery of another cart as the price", async () => {
+  assert.deepEqual(await fakeSite().shop.delivery(), { price: 5, freeFrom: 60 });
+  assert.equal(await fakeSite({ address: false }).shop.delivery(), null);
+  const free = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: 0 }, current_free_delivery_min_total: 60 }) : undefined) });
+  assert.deepEqual(await free.shop.delivery(), { price: undefined, freeFrom: 60 });
+});
````

Change `test/green.test.ts`:

````diff
diff --git a/test/green.test.ts b/test/green.test.ts
--- a/test/green.test.ts
+++ b/test/green.test.ts
@@ -231,3 +231,12 @@ test("ids and quantities are checked, not passed on as they are", async () => {
   assert.equal(orders[0]!.products![0]!.quantity, undefined);
   assert.match(orders[1]!.error!, /no product id/);
 });
+
+test("prices of many products take one request, a missing one is named", async () => {
+  const { shop, seen } = fakeSite();
+  const { products } = await shop.products(["2", "404", "1"]);
+  assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.id)), ["2", 404, "1"]);
+  assert.equal(seen.filter((s) => s.path.startsWith("products")).length, 1);
+  assert.equal(seen.find((s) => s.path === "products")!.query.get("storeId"), "21");
+  assert.equal(await shop.delivery(), null);
+});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `each` is not exported, `products` and `delivery` do not exist

- [ ] **Step 3: Write the code**

Change `src/stores/types.ts`:

````diff
diff --git a/src/stores/types.ts b/src/stores/types.ts
--- a/src/stores/types.ts
+++ b/src/stores/types.ts
@@ -1,4 +1,4 @@
-import type { Failure } from "../errors.js";
+import type { Failure, ShopError } from "../errors.js";
 
 export const STORES = ["edostavka", "gippo", "green"] as const;
 export type StoreName = (typeof STORES)[number];
@@ -88,12 +88,19 @@ export interface SearchResult {
   results: QueryResult[];
 }
 
+/** What became of one item of a batch. */
+export type Outcome<T> = { value: T } | { error: ShopError };
+
 export interface Store {
   isId(id: string): boolean;
   signedIn(signal?: AbortSignal): Promise<boolean>;
   search(queries: string[], options: SearchOptions, signal?: AbortSignal): Promise<SearchResult>;
   /** `details` holds what only the product card has: ingredients, nutrition, reviews. */
   product(id: string, signal?: AbortSignal): Promise<{ product: Product; details: object; note?: string | undefined }>;
+  /** Prices and stock of many products, one outcome for each id. */
+  products(ids: string[], signal?: AbortSignal): Promise<{ products: Outcome<Product>[]; note?: string | undefined }>;
   cart(signal?: AbortSignal): Promise<Cart>;
+  /** Delivery terms that do not depend on what is in the cart now; null when the store reports none. */
+  delivery(signal?: AbortSignal): Promise<object | null>;
   orders(last: number, signal?: AbortSignal): Promise<Order[]>;
 }
````

Change `src/stores/shared.ts`:

````diff
diff --git a/src/stores/shared.ts b/src/stores/shared.ts
--- a/src/stores/shared.ts
+++ b/src/stores/shared.ts
@@ -1,7 +1,8 @@
 import { failure, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
-import { LABEL, type Order, type Product, type QueryResult, type StoreName } from "./types.js";
+import { LABEL, type Order, type Outcome, type Product, type QueryResult, type StoreName } from "./types.js";
 
-export const round2 = (n: number) => Math.round(n * 100) / 100;
+/** 38.83 * 2.5 * 3 is 291.22499… in floating point, but 291.23 in the shop. */
+export const round2 = (n: number) => Math.round(n * 100 + 1e-6) / 100;
 export const round3 = (n: number) => Math.round(n * 1000) / 1000;
 
 /** Text written by a site: no control characters, limited length, "-" means unknown. */
@@ -43,27 +44,32 @@ export function day(value: string | number | undefined): string | undefined {
   return Number.isNaN(date.getTime()) ? undefined : minskDay.format(date);
 }
 
-/** Asks one query after another. One failure keeps the other results; a lost connection stops the rest. */
-export async function eachQuery(
-  queries: string[],
-  one: (query: string) => Promise<{ total?: number | undefined; correctedTo?: string | undefined; products: Product[] }>,
-): Promise<QueryResult[]> {
-  const results: QueryResult[] = [];
-  let first: ShopError | undefined;
+/** Asks for one item after another. One failure keeps the other results; a lost connection stops the rest. */
+export async function each<I, T>(items: I[], one: (item: I) => Promise<T>): Promise<Outcome<T>[]> {
+  const outcomes: Outcome<T>[] = [];
   let stopped = false;
-  for (const query of queries) {
+  for (const item of items) {
     try {
       if (stopped) throw new NotAttempted();
-      results.push({ query, ...(await one(query)) });
+      outcomes.push({ value: await one(item) });
     } catch (e) {
       if (!(e instanceof ShopError)) throw e;
-      first ??= e;
       if (e instanceof Unreachable || e instanceof NotAttempted) stopped = true;
-      results.push({ query, ...failure(e) });
+      outcomes.push({ error: e });
     }
   }
-  if (first && results.every((r) => "status" in r)) throw first;
-  return results;
+  return outcomes;
+}
+
+/** The same for searches, where nothing but failures is an error of the store. */
+export async function eachQuery(
+  queries: string[],
+  one: (query: string) => Promise<{ total?: number | undefined; correctedTo?: string | undefined; products: Product[] }>,
+): Promise<QueryResult[]> {
+  const outcomes = await each(queries, one);
+  const errors = outcomes.flatMap((o) => ("error" in o ? [o.error] : []));
+  if (errors[0] && errors.length === queries.length) throw errors[0];
+  return outcomes.map((o, i) => ({ query: queries[i]!, ...("error" in o ? failure(o.error) : o.value) }));
 }
 
 /** Reads orders one by one. A broken one, or the end of the time, keeps the others. */
````

Change `src/stores/edostavka-api.ts`:

````diff
diff --git a/src/stores/edostavka-api.ts b/src/stores/edostavka-api.ts
--- a/src/stores/edostavka-api.ts
+++ b/src/stores/edostavka-api.ts
@@ -36,7 +36,7 @@ export class EdostavkaApi {
   #blockedUntil = 0;
   /** Shared with the login window, which has its own Api. */
   static #nextRequestAt = 0;
-  #cache = new Map<string, { until: number; data: unknown }>();
+  #cache = new Map<string, { until: number; own: string | undefined; path: string; data: unknown }>();
   readonly #pause: NonNullable<ApiOptions["pause"]>;
   readonly #intervalMs: number;
 
@@ -56,6 +56,12 @@ export class EdostavkaApi {
     this.#refused = undefined;
   }
 
+  /** Answers of one path that are still in the cache for the current login, oldest first. */
+  cached<T>(path: string): T[] {
+    const own = this.#ownToken(true);
+    return [...this.#cache.values()].filter((a) => a.path === path && a.own === own && a.until > Date.now()).map((a) => a.data as T);
+  }
+
   /** Searches are answered as for a visitor: nobody is signed in, or the saved login was just refused. */
   get asGuest(): boolean {
     const own = this.#ownToken(true);
@@ -79,7 +85,7 @@ export class EdostavkaApi {
     const cached = cache && answers.get(key);
     if (cached) return cached.data;
     const data = await this.#request(own, method, path, { body, guest, signal });
-    if (cache) answers.set(key, { until: Date.now() + CACHE_MS, data });
+    if (cache) answers.set(key, { until: Date.now() + CACHE_MS, own, path, data });
     return data;
   }
 
````

Change `src/stores/edostavka.ts`:

````diff
diff --git a/src/stores/edostavka.ts b/src/stores/edostavka.ts
--- a/src/stores/edostavka.ts
+++ b/src/stores/edostavka.ts
@@ -1,7 +1,7 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
 import { EDOSTAVKA_SITE, EdostavkaApi } from "./edostavka-api.js";
-import { clean, day, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
 import type { Cart, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
 import { cartLine } from "./view.js";
 
@@ -158,8 +158,7 @@ export class Edostavka implements Store {
   }
 
   async product(id: string, signal?: AbortSignal) {
-    const { product: p, review } = await found("edostavka", this.api.call<{ product?: RawProduct; review?: RawReviews }>("GET", `product/${id}`, { guest: true, signal }));
-    if (!p) throw new SiteChanged("edostavka", "no product");
+    const { product: p, review } = await this.#card(id, signal);
     const properties = [...(p.additionalProperties ?? []).flatMap((g) => g.groupProperty ?? []), ...(p.customPropertyGroup ?? [])];
     return {
       product: toProduct(p),
@@ -181,6 +180,25 @@ export class Edostavka implements Store {
     };
   }
 
+  /**
+   * One request for each product, and the site may need seconds for it. Products of a search made in the
+   * last minutes need none: the search holds the same fields, and an agent compares what it has just found.
+   * The cards are cached too, so a call that ran out of time goes on where it stopped when it is repeated.
+   */
+  async products(ids: string[], signal?: AbortSignal) {
+    // Asked before the cards: one of them may find that a refused login works again, but the cached prices are a guest's.
+    const guest = this.api.asGuest;
+    const known = new Map(this.api.cached<RawSearch>("search/full").flatMap((r) => r?.listing?.products ?? []).map((p) => [String(p.productId), p]));
+    const products = await each(ids, async (id) => toProduct(known.get(id) ?? (await this.#card(id, signal, true)).product));
+    return { products, note: guest ? GUEST : await this.#note(signal) };
+  }
+
+  async #card(id: string, signal?: AbortSignal, cache = false): Promise<{ product: RawProduct; review?: RawReviews | undefined }> {
+    const { product, review } = await found("edostavka", this.api.call<{ product?: RawProduct; review?: RawReviews }>("GET", `product/${id}`, { guest: true, cache, signal }));
+    if (!product) throw new SiteChanged("edostavka", "no product");
+    return { product, review };
+  }
+
   async cart(signal?: AbortSignal): Promise<Cart> {
     const b = await this.api.call<RawBasket>("GET", "basket", { signal });
     const available = list("edostavka", b?.availableItems, "availableItems");
@@ -189,7 +207,15 @@ export class Edostavka implements Store {
       const p = toProduct(raw);
       return cartLine(p, toQuantity(raw, amount), p.price === undefined || amount == null ? undefined : round2(p.price * amount));
     };
-    const { delivery, note } = await this.#delivery(b.expressDeliveryPrice, signal);
+    let delivery: object | null = null;
+    let note: string | undefined;
+    try {
+      delivery = await this.#terms(b.expressDeliveryPrice, signal);
+    } catch (e) {
+      // The cart itself is already known.
+      if (!(e instanceof ShopError)) throw e;
+      note = `The delivery terms are unknown. ${e.message}`;
+    }
     return {
       items: available.map((p) => line(p, number("edostavka", p.quantityInfo?.quantityInBasket, "quantityInBasket"))),
       unavailable: unavailable.length ? unavailable.map((p) => ({ ...line(p, p.quantityInfo?.quantityInBasket), available: false })) : undefined,
@@ -200,25 +226,22 @@ export class Edostavka implements Store {
     };
   }
 
+  async delivery(signal?: AbortSignal) {
+    const b = await this.api.call<RawBasket>("GET", "basket", { signal });
+    return this.#terms(b?.expressDeliveryPrice, signal);
+  }
+
   /** The site keeps the minimum order in every slot, about 58 KB for a few numbers. */
-  async #delivery(expressPrice: number | undefined, signal?: AbortSignal): Promise<Pick<Cart, "delivery" | "note">> {
-    try {
-      const slots = await this.api.call<RawSlots>("GET", "basket/slots", { signal });
-      const minimums = (s: RawSlots["standard"]) =>
-        [...new Set((Array.isArray(s) ? s : []).flatMap((x) => (typeof x?.minOrderAmount === "number" ? [x.minOrderAmount] : [])))].sort((a, b) => a - b);
-      const [standard, express] = [minimums(slots?.standard), minimums(slots?.express)];
-      if (!standard.length && !express.length) return { delivery: null };
-      return {
-        delivery: {
-          standard: standard.length ? { minOrder: standard } : undefined,
-          express: express.length ? { price: expressPrice, minOrder: express } : undefined,
-        },
-      };
-    } catch (e) {
-      // The cart itself is already known.
-      if (e instanceof ShopError) return { delivery: null, note: `The delivery terms are unknown. ${e.message}` };
-      throw e;
-    }
+  async #terms(expressPrice: number | undefined, signal?: AbortSignal): Promise<object | null> {
+    const slots = await this.api.call<RawSlots>("GET", "basket/slots", { signal });
+    const minimums = (s: RawSlots["standard"]) =>
+      [...new Set((Array.isArray(s) ? s : []).flatMap((x) => (typeof x?.minOrderAmount === "number" ? [x.minOrderAmount] : [])))].sort((a, b) => a - b);
+    const [standard, express] = [minimums(slots?.standard), minimums(slots?.express)];
+    if (!standard.length && !express.length) return null;
+    return {
+      standard: standard.length ? { minOrder: standard } : undefined,
+      express: express.length ? { price: expressPrice, minOrder: express } : undefined,
+    };
   }
 
   /** Products only: the address and recipient in the raw order are never returned. */
````

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -1,6 +1,6 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseSize, unitPrice } from "../size.js";
-import { clean, day, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
 import type { Cart, Order, Product, SearchOptions, SearchResult, Store } from "./types.js";
 import { cartLine } from "./view.js";
@@ -185,8 +185,7 @@ export class Gippo implements Store {
 
   async product(id: string, signal?: AbortSignal) {
     const ctx = await this.#context(signal);
-    const p = await found("gippo", this.api.call<RawProduct>("GET", `guest/shop/products/${id}`, { query: { market_id: ctx.market.id }, guest: true, signal }));
-    if (typeof p?.title !== "string") throw new SiteChanged("gippo", "no title");
+    const p = await this.#card(id, ctx, signal);
     const property = (code: string, max = 300) => clean(p.properties?.[code]?.value, max);
     const nutrition = { kcal: property("energy"), proteins: property("proteins"), fats: property("fats"), carbohydrates: property("carbohydrates") };
     return {
@@ -203,6 +202,18 @@ export class Gippo implements Store {
     };
   }
 
+  /** The site has no list by ids, so this is one request for each. */
+  async products(ids: string[], signal?: AbortSignal) {
+    const ctx = await this.#context(signal);
+    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id)), note: noteFor(ctx) };
+  }
+
+  async #card(id: string, { market }: Context, signal?: AbortSignal): Promise<RawProduct> {
+    const p = await found("gippo", this.api.call<RawProduct>("GET", `guest/shop/products/${id}`, { query: { market_id: market.id }, guest: true, signal }));
+    if (typeof p?.title !== "string") throw new SiteChanged("gippo", "no title");
+    return p;
+  }
+
   /** Products only: the address, phone and receiver in the raw order are never returned. */
   async orders(last: number, signal?: AbortSignal): Promise<Order[]> {
     const r = await this.api.call<{ data?: RawOrder[] }>("GET", "shop/v2/orders", { query: { page: 1 }, signal });
@@ -240,6 +251,13 @@ export class Gippo implements Store {
     };
   }
 
+  async delivery(signal?: AbortSignal) {
+    const { data, current_free_delivery_min_total: freeFrom } = await this.#basket(signal);
+    // The cost is for the current cart. Zero may only mean that this cart is large enough.
+    const price = data.delivery_cost || undefined;
+    return data.address && (price || freeFrom) ? { price, freeFrom } : null;
+  }
+
   async deliveryAddress(signal?: AbortSignal) {
     const ctx = await this.#context(signal);
     if (!ctx.basket) throw new LoginRequired("gippo");
````

Change `src/stores/green.ts`:

````diff
diff --git a/src/stores/green.ts b/src/stores/green.ts
--- a/src/stores/green.ts
+++ b/src/stores/green.ts
@@ -1,6 +1,6 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
-import { clean, day, eachOrder, eachQuery, found, list, number, round2 } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, round2 } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
 import type { Cart, CartLine, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
 import { cartLine } from "./view.js";
@@ -98,6 +98,7 @@ function toProduct(p: RawProduct): Product {
   const weight = p.unit === "weight";
   /** One unit of quantity is one pack of about `weightStep` grams. */
   const pack = weight && p.weightStep ? p.weightStep / 1000 : undefined;
+  const lightest = weight ? parseRange(p.volume)?.min : undefined;
   const price = money(p.storeProduct?.priceWithSale ?? p.storeProduct?.price);
   const full = money(p.storeProduct?.price);
   // The site checks the same two marks.
@@ -111,7 +112,7 @@ function toProduct(p: RawProduct): Product {
     oldPrice: full && price && full > price ? full : undefined,
     byWeight: weight,
     packKg: pack,
-    packMinKg: weight ? parseRange(p.volume)?.min : undefined,
+    packMinKg: lightest && pack && lightest < pack ? lightest : undefined,
     packPrice: pack && price !== undefined ? round2(price * pack) : undefined,
     size: clean(p.volume, 100),
     unitPrice: weight ? undefined : unitPrice(price, parseSize(p.volume) ?? parseSize(p.title)),
@@ -187,19 +188,30 @@ export class Green implements Store {
       });
       // Only the order comes from the engine: it answers for unknown stores too, so prices and stock are asked from Green.
       const ids = list("green", r?.products, "products").map((p) => Number(p.id));
-      const found = await this.#products(ids, ctx.storeId, signal);
+      const found = await this.#list(ids, ctx.storeId, signal);
       return { total: r.totalHits, products: ids.flatMap((id) => found.find((p) => p.id === id) ?? []).map(toProduct) };
     });
     return { note: noteFor(ctx), sortApplied: SORTS[sort] ? undefined : "relevance", results };
   }
 
   /** Unknown ids and goods the store does not carry are missing from the answer. */
-  async #products(ids: number[], storeId: number, signal?: AbortSignal): Promise<RawProduct[]> {
+  async #list(ids: number[], storeId: number, signal?: AbortSignal): Promise<RawProduct[]> {
     if (!ids.length) return [];
     const r = await this.api.call<{ items?: RawProduct[] }>("GET", "products", { query: { ids, storeId, limit: ids.length }, guest: true, signal });
     return list("green", r?.items, "items");
   }
 
+  async products(ids: string[], signal?: AbortSignal) {
+    const ctx = await this.#context(signal);
+    const sold = new Map((await this.#list(ids.map(Number), ctx.storeId, signal)).map((p) => [String(p.id), p]));
+    const products = await each(ids, async (id) => {
+      const p = sold.get(id);
+      if (!p) throw new ShopError("Green does not sell this product at the chosen address.", 404);
+      return toProduct(p);
+    });
+    return { products, note: noteFor(ctx) };
+  }
+
   async product(id: string, signal?: AbortSignal) {
     const ctx = await this.#context(signal);
     const p = await found("green", this.api.call<RawProduct>("GET", `products/${id}`, { query: { storeId: ctx.storeId }, guest: true, signal }));
@@ -265,6 +277,11 @@ export class Green implements Store {
     };
   }
 
+  /** The site gives no terms outside the checkout. */
+  async delivery() {
+    return null;
+  }
+
   async deliveryAddress(signal?: AbortSignal) {
     const ctx = await this.#context(signal);
     const { user } = ctx;
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 134`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: read many prices at once, and delivery terms without the cart"
```

---

### Task 2: The same product by barcode, Gippo and Green

**Files:**
- Modify: `src/stores/types.ts`, `src/stores/shared.ts`, `src/stores/gippo.ts`, `src/stores/green.ts`
- Test: `test/shared.test.ts`, `test/gippo.test.ts`, `test/green.test.ts`

**Interfaces:**
- Consumes: `each`, `Outcome` from Task 1
- Produces: `Product.barcodes?: string[]`, filled by Gippo only; optional methods of `Store`: `barcodes?(ids: string[], signal?): Promise<Outcome<string[]>[]>` (Green) and `byBarcode?(codes: string[][], signal?): Promise<Outcome<Product | undefined>[]>` (Gippo and Green); `realBarcodes(codes: unknown[]): string[]`

Gippo puts `barcode` into every product. Green has `gtin` and `barcodes` only in the card, so its codes cost one request each. The answer of a search counts only if the code is equal. `searchView` lists its fields one by one, so codes never reach the model.

- [ ] **Step 1: Write the failing tests**

Change `test/shared.test.ts`:

````diff
diff --git a/test/shared.test.ts b/test/shared.test.ts
--- a/test/shared.test.ts
+++ b/test/shared.test.ts
@@ -1,7 +1,7 @@
 import assert from "node:assert/strict";
 import { test } from "node:test";
 import { NotAttempted, ShopError, Unreachable } from "../src/errors.js";
-import { clean, day, each, eachQuery } from "../src/stores/shared.js";
+import { clean, day, each, eachQuery, realBarcodes } from "../src/stores/shared.js";
 
 test("one failed query keeps the others, all failed is an error", async () => {
   const results = await eachQuery(["a", "b"], async (q) => {
@@ -39,3 +39,7 @@ test("a batch keeps one outcome for each item, and stops after a lost connection
   assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error.status : o.value)), [10, "failed", "failed", "not_attempted"]);
   await assert.rejects(each([1], async () => { throw new TypeError("bug"); }), TypeError);
 });
+
+test("codes given by a store itself are not barcodes", () => {
+  assert.deepEqual(realBarcodes(["4810319015246", "4810319015246", "46024756", "2200012345678", "02200012345678", "20012345", "00012345", "12345", null, undefined]), ["4810319015246", "46024756"]);
+});
````

Change `test/gippo.test.ts`:

````diff
diff --git a/test/gippo.test.ts b/test/gippo.test.ts
--- a/test/gippo.test.ts
+++ b/test/gippo.test.ts
@@ -209,6 +209,9 @@ test("prices of many products are read one by one, a missing one keeps the other
   assert.deepEqual(products.map((o) => ("error" in o ? o.error.http : o.value.price)), [2.5, 404, 5]);
   assert.equal(note, undefined);
   assert.equal(seen.filter((s) => s.request === "GET shop/basket").length, 1);
+  const coded = fakeSite({ intercept: (r) => (r === "GET guest/shop/products/a" ? json(product("a", {}, { barcode: "4810000000011" })) : undefined) });
+  const [first] = (await coded.shop.products(["a"])).products;
+  assert.deepEqual(first && "value" in first && first.value.barcodes, ["4810000000011"]);
 });
 
 test("delivery terms do not show the free delivery of another cart as the price", async () => {
@@ -217,3 +220,11 @@ test("delivery terms do not show the free delivery of another cart as the price"
   const free = fakeSite({ intercept: (r) => (r === "GET shop/basket" ? json({ data: { address: { id: "home" }, products: [], delivery_cost: 0 }, current_free_delivery_min_total: 60 }) : undefined) });
   assert.deepEqual(await free.shop.delivery(), { price: undefined, freeFrom: 60 });
 });
+
+test("a product is found by barcode only if the code is equal", async () => {
+  const hits = [product("a", {}, { barcode: "4810000000011" }), product("b", {}, { barcode: "4810000000028" })];
+  const { shop, seen } = fakeSite({ intercept: (r) => (r === "GET guest/shop/products" ? json({ data: hits }) : undefined) });
+  const outcomes = await shop.byBarcode([["4810000000028"], ["4810000000035"]]);
+  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["b", undefined]);
+  assert.deepEqual(seen.filter((s) => s.request === "GET guest/shop/products").map((s) => s.query.get("search")), ["4810000000028", "4810000000035"]);
+});
````

Change `test/green.test.ts`:

````diff
diff --git a/test/green.test.ts b/test/green.test.ts
--- a/test/green.test.ts
+++ b/test/green.test.ts
@@ -240,3 +240,13 @@ test("prices of many products take one request, a missing one is named", async (
   assert.equal(seen.find((s) => s.path === "products")!.query.get("storeId"), "21");
   assert.equal(await shop.delivery(), null);
 });
+
+test("barcodes come from the card, and only an equal one counts", async () => {
+  const card = product(1, { gtin: "4810000000011", barcodes: [{ code: "4810000000028" }, { code: "2200000000019" }] });
+  const { shop } = fakeSite({
+    intercept: (r) => (r === "GET SEARCH" ? json({ products: [{ id: "1" }] }) : r === "GET products/1" ? json(card) : undefined),
+  });
+  assert.deepEqual(await shop.barcodes(["1"]), [{ value: ["4810000000011", "4810000000028"] }]);
+  const outcomes = await shop.byBarcode([["4810000000028"], ["4810000000035"]]);
+  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["1", undefined]);
+});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `realBarcodes` is not exported, `byBarcode` and `barcodes` do not exist

- [ ] **Step 3: Write the code**

Change `src/stores/types.ts`:

````diff
diff --git a/src/stores/types.ts b/src/stores/types.ts
--- a/src/stores/types.ts
+++ b/src/stores/types.ts
@@ -36,6 +36,8 @@ export interface Product {
   rating?: number;
   ratingCount?: number;
   adultsOnly?: true;
+  /** Only where the answer of the store has them; never shown to the model. */
+  barcodes?: string[];
   available: boolean;
   url?: string;
 }
@@ -99,6 +101,10 @@ export interface Store {
   product(id: string, signal?: AbortSignal): Promise<{ product: Product; details: object; note?: string | undefined }>;
   /** Prices and stock of many products, one outcome for each id. */
   products(ids: string[], signal?: AbortSignal): Promise<{ products: Outcome<Product>[]; note?: string | undefined }>;
+  /** Codes of products whose list answers lack them. Only Green needs it. */
+  barcodes?(ids: string[], signal?: AbortSignal): Promise<Outcome<string[]>[]>;
+  /** For each list of codes, the product that has one of them, if the store sells it. Edostavka knows no codes. */
+  byBarcode?(codes: string[][], signal?: AbortSignal): Promise<Outcome<Product | undefined>[]>;
   cart(signal?: AbortSignal): Promise<Cart>;
   /** Delivery terms that do not depend on what is in the cart now; null when the store reports none. */
   delivery(signal?: AbortSignal): Promise<object | null>;
````

Change `src/stores/shared.ts`:

````diff
diff --git a/src/stores/shared.ts b/src/stores/shared.ts
--- a/src/stores/shared.ts
+++ b/src/stores/shared.ts
@@ -37,6 +37,9 @@ export async function found<T>(store: StoreName, answer: Promise<T>): Promise<T>
 /** For past orders: the store weighed the goods, so the kilograms are not a whole number of packs. */
 export const wholePacks = (packs: number | undefined) => packs && Math.max(1, Math.round(packs));
 
+/** Codes that mean the same goods in every store. Those starting with 2, and short ones starting with 0, are given by the store itself. */
+export const realBarcodes = (codes: unknown[]) => [...new Set(codes.map(String))].filter((c) => /^(\d{8}|\d{12,14})$/.test(c) && !/^(0?2\d{12}|[02]\d{7})$/.test(c));
+
 const minskDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk" });
 /** From an ISO string or from seconds. */
 export function day(value: string | number | undefined): string | undefined {
````

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -1,6 +1,6 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseSize, unitPrice } from "../size.js";
-import { clean, day, each, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, realBarcodes, round2, round3, wholePacks } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
 import type { Cart, Order, Product, SearchOptions, SearchResult, Store } from "./types.js";
 import { cartLine } from "./view.js";
@@ -36,6 +36,7 @@ interface RawMarket {
 }
 interface RawProduct {
   id: string;
+  barcode?: string | null;
   title: string;
   slug?: string;
   breadcrumbs?: { slug: string }[] | null;
@@ -125,6 +126,7 @@ function toProduct(p: RawProduct, marketId: number | undefined): Product {
     rating: p.rate_count ? (p.rate ?? undefined) : undefined,
     ratingCount: p.rate_count || undefined,
     adultsOnly: p.age_restrict?.restrict ? true : undefined,
+    barcodes: realBarcodes([p.barcode]),
     available: max > 0,
     url: p.slug && p.breadcrumbs?.length ? `${SITE}/${[...p.breadcrumbs.map((b) => b.slug), p.slug].join("/")}` : `${SITE}/(modal:product/${p.id})`,
   };
@@ -173,16 +175,34 @@ export class Gippo implements Store {
   async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
     const ctx = await this.#context(signal);
     const results = await eachQuery(queries, async (search) => {
-      const r = await this.api.call<{ data?: RawProduct[]; meta?: { total?: number } }>("GET", "guest/shop/products", {
-        query: { market_id: ctx.market.id, search, per_page: limit, page },
-        guest: true,
-        signal,
-      });
-      return { total: r?.meta?.total, products: list("gippo", r?.data, "data").map((p) => toProduct(p, ctx.market.id)) };
+      const { total, products } = await this.#find(search, limit, page, ctx, signal);
+      return { total, products: products.map((p) => toProduct(p, ctx.market.id)) };
     });
     return { note: noteFor(ctx), sortApplied: sort === "relevance" ? undefined : "relevance", results };
   }
 
+  async #find(search: string, per_page: number, page: number, { market }: Context, signal?: AbortSignal) {
+    const r = await this.api.call<{ data?: RawProduct[]; meta?: { total?: number } }>("GET", "guest/shop/products", {
+      query: { market_id: market.id, search, per_page, page },
+      guest: true,
+      signal,
+    });
+    return { total: r?.meta?.total, products: list("gippo", r?.data, "data") };
+  }
+
+  async byBarcode(codes: string[][], signal?: AbortSignal) {
+    const ctx = await this.#context(signal);
+    return each(codes, async (same) => {
+      for (const code of same) {
+        const { products } = await this.#find(code, 3, 1, ctx, signal);
+        // The search is loose, so only an equal code counts.
+        const p = products.find((x) => x.barcode && same.includes(String(x.barcode)));
+        if (p) return toProduct(p, ctx.market.id);
+      }
+      return undefined;
+    });
+  }
+
   async product(id: string, signal?: AbortSignal) {
     const ctx = await this.#context(signal);
     const p = await this.#card(id, ctx, signal);
````

Change `src/stores/green.ts`:

````diff
diff --git a/src/stores/green.ts b/src/stores/green.ts
--- a/src/stores/green.ts
+++ b/src/stores/green.ts
@@ -1,6 +1,6 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
-import { clean, day, each, eachOrder, eachQuery, found, list, number, round2 } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, realBarcodes, round2 } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
 import type { Cart, CartLine, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
 import { cartLine } from "./view.js";
@@ -44,6 +44,9 @@ interface RawProduct {
   storageConditions?: string;
   manufacturer?: string;
   producingCountry?: string;
+  /** Codes are only in the card. */
+  gtin?: string | null;
+  barcodes?: { code?: string }[] | null;
 }
 interface RawAddress {
   id?: number;
@@ -122,6 +125,8 @@ function toProduct(p: RawProduct): Product {
   };
 }
 
+const barcodesOf = (p: RawProduct) => realBarcodes([p.gtin, ...(p.barcodes ?? []).map((b) => b.code)]);
+
 /** Unknown rather than wrong. */
 function lineTotal(p: Product, quantity: number): number | undefined {
   const size = p.byWeight ? p.packKg : 1;
@@ -177,23 +182,51 @@ export class Green implements Store {
   async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
     const ctx = await this.#context(signal);
     const results = await eachQuery(queries, async (st) => {
-      const r = await this.api.call<{ totalHits?: number; products?: { id: string }[] }>("GET", SEARCH_URL, {
-        query: {
-          st, apiKey: SEARCH_KEY, strategy: "advanced_xname,zero_queries", regionId: ctx.storeId,
-          size: limit, offset: (page - 1) * limit, sort: SORTS[sort] ?? SORTS.relevance,
-          fullData: true, withCorrection: true, withFacets: false, showUnavailable: false, withSku: false,
-        },
-        guest: true,
-        signal,
-      });
-      // Only the order comes from the engine: it answers for unknown stores too, so prices and stock are asked from Green.
-      const ids = list("green", r?.products, "products").map((p) => Number(p.id));
+      const { total, ids } = await this.#find(st, ctx, { limit, page, sort }, signal);
       const found = await this.#list(ids, ctx.storeId, signal);
-      return { total: r.totalHits, products: ids.flatMap((id) => found.find((p) => p.id === id) ?? []).map(toProduct) };
+      return { total, products: ids.flatMap((id) => found.find((p) => p.id === id) ?? []).map(toProduct) };
     });
     return { note: noteFor(ctx), sortApplied: SORTS[sort] ? undefined : "relevance", results };
   }
 
+  /** Only the order comes from the engine: it answers for unknown stores too, so prices and stock are asked from Green. */
+  async #find(st: string, { storeId }: Context, { limit, page, sort }: SearchOptions, signal?: AbortSignal) {
+    const r = await this.api.call<{ totalHits?: number; products?: { id: string }[] }>("GET", SEARCH_URL, {
+      query: {
+        st, apiKey: SEARCH_KEY, strategy: "advanced_xname,zero_queries", regionId: storeId,
+        size: limit, offset: (page - 1) * limit, sort: SORTS[sort] ?? SORTS.relevance,
+        fullData: true, withCorrection: true, withFacets: false, showUnavailable: false, withSku: false,
+      },
+      guest: true,
+      signal,
+    });
+    return { total: r?.totalHits, ids: list("green", r?.products, "products").map((p) => Number(p.id)) };
+  }
+
+  async barcodes(ids: string[], signal?: AbortSignal) {
+    const ctx = await this.#context(signal);
+    return each(ids, async (id) => barcodesOf(await this.#card(id, ctx, signal)));
+  }
+
+  async byBarcode(codes: string[][], signal?: AbortSignal) {
+    const ctx = await this.#context(signal);
+    return each(codes, async (same) => {
+      for (const code of same) {
+        const { ids } = await this.#find(code, ctx, { limit: 1, page: 1, sort: "relevance" }, signal);
+        // The search corrects queries and may return something else, so only an equal code counts.
+        const p = ids[0] ? await this.#card(String(ids[0]), ctx, signal) : undefined;
+        if (p && barcodesOf(p).some((c) => same.includes(c))) return toProduct(p);
+      }
+      return undefined;
+    });
+  }
+
+  async #card(id: string, { storeId }: Context, signal?: AbortSignal): Promise<RawProduct> {
+    const p = await found("green", this.api.call<RawProduct>("GET", `products/${id}`, { query: { storeId }, guest: true, signal }));
+    if (typeof p?.title !== "string") throw new SiteChanged("green", "no title");
+    return p;
+  }
+
   /** Unknown ids and goods the store does not carry are missing from the answer. */
   async #list(ids: number[], storeId: number, signal?: AbortSignal): Promise<RawProduct[]> {
     if (!ids.length) return [];
@@ -214,8 +247,7 @@ export class Green implements Store {
 
   async product(id: string, signal?: AbortSignal) {
     const ctx = await this.#context(signal);
-    const p = await found("green", this.api.call<RawProduct>("GET", `products/${id}`, { query: { storeId: ctx.storeId }, guest: true, signal }));
-    if (typeof p?.title !== "string") throw new SiteChanged("green", "no title");
+    const p = await this.#card(id, ctx, signal);
     return {
       product: toProduct(p),
       details: {
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 137`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: find the same product in Gippo and Green by barcode"
```

---

### Task 3: Matching rules and remembered pairs

**Files:**
- Create: `src/match.ts`, `src/remembered.ts`
- Modify: `src/session.ts`
- Test: `test/match.test.ts`, `test/remembered.test.ts`

**Interfaces:**
- Consumes: `parseSize`, `parsePercent`, `Size` from `src/size.ts`; `Product`, `StoreName`, `STORES`
- Produces: in `match.ts`: `sizeOf(p: Product): Size | undefined`, `mayBeSame(a: Product, b: Product): boolean`, `isCandidate(wanted: Product, p: Product): boolean`, `closest(wanted: Product, candidates: Product[]): Product[]`, `queryFor(p: Product): string | undefined`; in `remembered.ts`: `type Same = Partial<Record<StoreName, string>>`, `interface Memory { read(): Same[]; add(found: Same[]): void }`, `merge(known: Same[], found: Same[]): Same[]`, `createMemory(file?: string): Memory`; in `session.ts`: `replaceFile(file: string, value: string): void`

`session.ts` already writes a login through a new file and a rename. That part moves into `replaceFile`, and the pairs use it too.

- [ ] **Step 1: Write the failing tests**

Create `test/match.test.ts`:

````ts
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
````

Create `test/remembered.test.ts`:

````ts
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { createMemory, merge } from "../src/remembered.js";

test("pairs join, and a later one replaces what it contradicts", () => {
  const known = merge([], [{ gippo: "a", green: "1" }, { gippo: "b", green: "2" }]);
  assert.deepEqual(merge(known, [{ gippo: "a", edostavka: "7" }]), [{ gippo: "b", green: "2" }, { gippo: "a", green: "1", edostavka: "7" }]);
  assert.deepEqual(merge(known, [{ gippo: "a", green: "3" }]), [{ gippo: "b", green: "2" }, { gippo: "a", green: "3" }]);
  // Two old groups that name different products leave the question open.
  assert.deepEqual(merge([{ gippo: "a", edostavka: "7" }, { green: "1", edostavka: "8" }], [{ gippo: "a", green: "1" }]), [{ gippo: "a", green: "1" }]);
});

test("pairs are kept in a file, a damaged file is as good as none", () => {
  const dir = mkdtempSync(join(tmpdir(), "beldostavki-test-"));
  try {
    const file = join(dir, "new", "matches.json");
    const memory = createMemory(file);
    assert.deepEqual(memory.read(), []);
    memory.add([]);
    memory.add([{ gippo: "a", green: "1" }]);
    assert.deepEqual(createMemory(file).read(), [{ gippo: "a", green: "1" }]);
    assert.equal(readFileSync(file, "utf8"), '[{"gippo":"a","green":"1"}]');
    for (const damaged of ["{", "{}", '[null, 5, {"gippo": 5, "other": "x"}]']) {
      writeFileSync(file, damaged);
      assert.ok(memory.read().every((x) => !Object.keys(x).length), damaged);
    }
    // What cannot be read is not written over: a folder in place of the file stands for a locked file.
    const log = mock.method(console, "error", () => {});
    const locked = createMemory(dir);
    assert.deepEqual(locked.read(), []);
    locked.add([{ gippo: "a", green: "1" }]);
    log.mock.restore();
    assert.equal(log.mock.callCount(), 2);
    assert.ok(existsSync(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/match.js` and `src/remembered.js` are not found

- [ ] **Step 3: Write the code**

Create `src/match.ts`:

````ts
import { parsePercent, parseSize, type Size } from "./size.js";
import type { Product } from "./stores/types.js";

const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s",
  т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "i", ь: "", э: "e", ю: "iu", я: "ia", і: "i", ў: "u", y: "i",
};
/** "Махеевъ" and "Maheev" become equal. */
const plain = (s: string) => [...s.toLowerCase()].map((c) => LATIN[c] ?? c).join("").replace(/[^a-z0-9]/g, "");

/** One name may contain the other: "Савушкин" and "Савушкин продукт". */
function sameBrand(a: string, b: string): boolean {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length) as [string, string];
  return short === long ? short !== "" : short.length > 3 && long.includes(short);
}

const sameSize = (a: Size, b: Size) => a.unit === b.unit && Math.abs(a.amount - b.amount) <= 0.01 * Math.max(a.amount, b.amount);

/** Net size of one piece. */
export const sizeOf = (p: Product): Size | undefined => parseSize(p.size) ?? parseSize(p.name);

/** False only when a known size or percentage differs. */
export function mayBeSame(a: Product, b: Product): boolean {
  const [sizeA, sizeB, percentA, percentB] = [sizeOf(a), sizeOf(b), parsePercent(a.name), parsePercent(b.name)];
  return (!sizeA || !sizeB || sameSize(sizeA, sizeB)) && (percentA === undefined || percentB === undefined || percentA === percentB);
}

/** Good enough to show to the agent, not to decide: another flavour of the same brand passes too. */
export const isCandidate = (wanted: Product, p: Product) =>
  Boolean(p.available && !p.byWeight && wanted.brand && p.brand && sizeOf(wanted) && sizeOf(p)) && sameBrand(wanted.brand!, p.brand!) && mayBeSame(wanted, p);

const stems = (name: string) => new Set(name.split(/[^\p{L}]+/u).filter((w) => w.length > 3).map((w) => plain(w).slice(0, 5)));

/** The candidates whose names share the most words come first: the search of a store does not know what was picked elsewhere. */
export function closest(wanted: Product, candidates: Product[]): Product[] {
  const words = stems(wanted.name);
  const shared = (p: Product) => [...stems(p.name)].filter((w) => words.has(w)).length;
  return candidates.toSorted((a, b) => shared(b) - shared(a));
}

/** What to type into the search of another store. Nothing without a brand and a size, because no result could be a candidate. */
export function queryFor(p: Product): string | undefined {
  if (!p.brand || !sizeOf(p)) return undefined;
  const percent = parsePercent(p.name);
  const word = p.name.split(/[\s,]+/)[0]!;
  return [plain(p.brand.split(" ")[0]!) === plain(word) ? "" : word, p.brand, percent === undefined ? "" : `${percent}%`].filter(Boolean).join(" ").slice(0, 100);
}
````

Change `src/session.ts`:

````diff
diff --git a/src/session.ts b/src/session.ts
--- a/src/session.ts
+++ b/src/session.ts
@@ -19,6 +19,14 @@ export const VALID: Record<StoreName, RegExp> = {
   green: /^[\w.-]+=[\w.%+/=-]+(; [\w.-]+=[\w.%+/=-]+)*$/,
 };
 
+/** A new file replaces the old one, so loose permissions are not inherited and nobody reads half a file. */
+export function replaceFile(file: string, value: string) {
+  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
+  const fresh = `${file}.${process.pid}.new`;
+  writeFileSync(fresh, value, { mode: 0o600 });
+  renameSync(fresh, file);
+}
+
 export function createSession(store: StoreName, file: string): Session {
   const valid = VALID[store];
   return {
@@ -37,11 +45,7 @@ export function createSession(store: StoreName, file: string): Session {
     },
     save(value) {
       if (!valid.test(value)) throw new ShopError(`${LABEL[store]} returned a login in an unknown format. The site may have changed.`);
-      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
-      // A new file replaces the old one, so loose permissions are not inherited.
-      const fresh = `${file}.${process.pid}.new`;
-      writeFileSync(fresh, value, { mode: 0o600 });
-      renameSync(fresh, file);
+      replaceFile(file, value);
     },
   };
 }
````

Create `src/remembered.ts`:

````ts
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { replaceFile } from "./session.js";
import { STORES, type StoreName } from "./stores/types.js";

/** Ids of the same product in different stores. */
export type Same = Partial<Record<StoreName, string>>;

export interface Memory {
  read(): Same[];
  add(found: Same[]): void;
}

const touches = (a: Same, b: Same) => STORES.some((s) => a[s] !== undefined && a[s] === b[s]);

/** A new pair joins what is known about its products and replaces what contradicts it. */
export const merge = (known: Same[], found: Same[]) =>
  found.reduce<Same[]>((all, one) => {
    const old = all.filter((x) => touches(x, one));
    // Where the joined groups name two products, neither is certain.
    const agreed = STORES.flatMap((s) => {
      const ids = new Set(old.flatMap((x) => x[s] ?? []));
      return ids.size === 1 ? [[s, [...ids][0]]] : [];
    });
    return [...all.filter((x) => !old.includes(x)), { ...Object.fromEntries(agreed), ...one }];
  }, known);

/** Pairs that the agent marked as exact. Only store names and product ids. */
export function createMemory(file = join(homedir(), ".beldostavki-mcp", "matches.json")): Memory {
  const load = (): Same[] => {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(saved)) return [];
      return saved.map((x) => Object.fromEntries(STORES.flatMap((s) => (typeof x?.[s] === "string" ? [[s, x[s]]] : []))));
    } catch (e) {
      // No file yet, or a damaged one. Anything else, such as a locked file, must not end in writing over it.
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  return {
    read() {
      try {
        return load();
      } catch (e) {
        // The pairs only save the agent some work.
        console.error("Could not read the pairs", e);
        return [];
      }
    },
    add(found) {
      if (!found.length) return;
      try {
        // ponytail: two processes saving at the same moment lose one of the pairs; use the lock of part 3 if that matters.
        replaceFile(file, JSON.stringify(merge(load(), found)));
      } catch (e) {
        console.error("Could not save the pairs", e);
      }
    },
  };
}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 145`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: match products by brand and size, remember confirmed pairs"
```

---

### Task 4: Lines, totals, common totals and the split

**Files:**
- Create: `src/compare.ts`
- Test: `test/compare.test.ts`

**Interfaces:**
- Consumes: `sizeOf` from Task 3; `round2`, `round3` from `src/stores/shared.ts`
- Produces: `MATCHES`, `type Match = "exact" | "similar" | "substitute"`; `interface Choice { item: string; product: Product; quantity: number; match: Match; source?: "remembered" | "barcode" }`; `type Choices = Map<StoreName, Choice[]>`; `problem(p: Product, quantity: number): string | undefined`; `lineView(c: Choice)`; `totals(choices: Choice[])`; `common(items: string[], choices: Choices)`; `split(items: string[], choices: Choices)`

No network here. A `Choice` gets into the totals only if `problem` found nothing, so its price and the weight of its pack are known. An item is identified by its name; Task 5 refuses a list with two equal names.

- [ ] **Step 1: Write the failing tests**

Create `test/compare.test.ts`:

````ts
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
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/compare.js` is not found

- [ ] **Step 3: Write the code**

Create `src/compare.ts`:

````ts
import { sizeOf } from "./match.js";
import type { Size } from "./size.js";
import { round2, round3 } from "./stores/shared.js";
import type { Product, StoreName } from "./stores/types.js";

export const MATCHES = ["exact", "similar", "substitute"] as const;
export type Match = (typeof MATCHES)[number];

/** A product chosen for one item of the list. `quantity` is in pieces or packs. */
export interface Choice {
  item: string;
  product: Product;
  quantity: number;
  match: Match;
  /** Found by the server, not picked by the agent. */
  source?: "remembered" | "barcode";
}
/** What each store that answered can sell. */
export type Choices = Map<StoreName, Choice[]>;

/** Why this much of a product cannot be ordered now. */
export function problem(p: Product, quantity: number): string | undefined {
  const { minQuantity: min = 1, step = 1, maxQuantity: max = Infinity } = p;
  if (!p.available || max <= 0) return "out of stock";
  // The site may also give null or zero.
  if (!p.price) return "no price";
  if (p.byWeight && !p.packKg) return "the weight of a pack is unknown, so it cannot be ordered";
  if (quantity > max) return `at most ${max} can be ordered`;
  if (quantity < min) return `sold from ${min}`;
  return quantity % step ? `sold by ${step}` : undefined;
}

const cost = ({ product: p, quantity }: Choice, price = p.price!, packKg = p.packKg!) => round2(price * (p.byWeight ? packKg : 1) * quantity);
const sum = (numbers: number[]) => round2(numbers.reduce((a, b) => a + b, 0));

function amountOf({ product: p, quantity }: Choice): Size | undefined {
  const one = p.byWeight ? ({ amount: p.packKg! * 1000, unit: "g" } as const) : sizeOf(p);
  return one && { unit: one.unit, amount: one.amount * quantity };
}

const withCard = (c: Choice) => (c.product.priceWithCard ? cost(c, c.product.priceWithCard) : undefined);
const lightest = (c: Choice) => (c.product.packMinKg ? cost(c, c.product.price, c.product.packMinKg) : undefined);

export function lineView(c: Choice) {
  const amount = amountOf(c);
  return {
    item: c.item,
    id: c.product.id,
    // The agent knows the names of its own picks.
    name: c.source && c.product.name,
    quantity: c.quantity,
    match: c.match,
    source: c.source,
    sum: cost(c),
    sumWithCard: withCard(c),
    sumMin: lightest(c),
    approx: c.product.byWeight ? true : undefined,
    amount: amount && `${round3(amount.amount / 1000)} ${amount.unit === "g" ? "kg" : "l"}`,
  };
}

/** Without bags and delivery. */
export function totals(choices: Choice[]) {
  const total = (special: (c: Choice) => number | undefined) =>
    choices.some((c) => special(c) !== undefined) ? sum(choices.map((c) => special(c) ?? cost(c))) : undefined;
  return { goodsTotal: sum(choices.map((c) => cost(c))), goodsTotalWithCard: total(withCard), goodsTotalMin: total(lightest) };
}

/** Totals over the same items in every store, the only ones that can be compared with each other. */
export function common(items: string[], choices: Choices) {
  const shared = items.filter((item) => [...choices.values()].every((list) => list.some((c) => c.item === item)));
  return {
    items: shared.length,
    leftOut: items.filter((item) => !shared.includes(item)),
    stores: shared.length ? Object.fromEntries([...choices].map(([store, list]) => [store, totals(list.filter((c) => shared.includes(c.item)))])) : undefined,
  };
}

function perKg(p: Product): number | undefined {
  if (p.byWeight) return p.price;
  const size = sizeOf(p);
  return size?.unit === "g" ? (p.price! / size.amount) * 1000 : undefined;
}

/** Each item where it is cheapest, in as few stores as equal prices allow. Card prices are left out. */
export function split(items: string[], choices: Choices) {
  const offers = items.map((item) => {
    const all = [...choices].flatMap(([store, list]) => list.filter((c) => c.item === item).map((c) => ({ store, c })));
    const real = all.filter(({ c }) => c.match !== "substitute");
    const pool = real.length ? real : all;
    // Packs of weighed goods differ between stores, so the smaller one must not win.
    const byKg = pool.some(({ c }) => c.product.byWeight) && pool.every(({ c }) => perKg(c.product) !== undefined);
    const prices = pool.map(({ c }) => (byKg ? perKg(c.product)! : cost(c)));
    return { item, cheapest: pool.filter((_, i) => prices[i] === Math.min(...prices)) };
  });
  const chosen: Choices = new Map();
  // Items with one cheapest store decide where to go anyway; the ties then join them.
  for (const { cheapest } of offers.toSorted((a, b) => a.cheapest.length - b.cheapest.length)) {
    const best = cheapest.find((o) => chosen.has(o.store)) ?? cheapest[0];
    if (best) chosen.set(best.store, [...(chosen.get(best.store) ?? []), best.c]);
  }
  const missing = offers.filter((o) => !o.cheapest.length).map((o) => o.item);
  return {
    goodsTotal: totals([...chosen.values()].flat()).goodsTotal,
    deliveries: chosen.size,
    stores: Object.fromEntries([...chosen].map(([store, list]) => [store, { goodsTotal: totals(list).goodsTotal, items: list.map((c) => c.item) }])),
    missing: missing.length ? missing : undefined,
  };
}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 153`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: totals, common totals and the cheapest split"
```

---

### Task 5: Pricing a list and looking for what is missing

**Files:**
- Create: `src/basket.ts`
- Test: `test/basket.test.ts`

**Interfaces:**
- Consumes: `Store.products`, `Store.delivery`, `Store.barcodes`, `Store.byBarcode`, `Store.search`, `Store.isId`; everything from Tasks 3 and 4; `searchView`; `failure`, `Failure`, `ShopError`
- Produces: `interface StorePick { store: StoreName; id: string; quantity: number; match: Match }`, `interface Item { name: string; picks: StorePick[] }`, `compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, options?: { memory?: Memory; pricingMs?: number })`, which resolves to `{ stores, common?, split? }`

Order of the work, the same for each store:

1. `check` refuses a wrong list before any request.
2. All stores price their picks in parallel, for at most 30 seconds, then read the delivery terms.
3. Each store that answered looks for the items without a pick: remembered pairs, then barcodes, then candidates. Every request of this step goes through `ask`, so a failure becomes an answer for its items, never spoils the prices, and a store that blocked us gets no more requests.
4. Pairs marked `exact` by the agent are saved.

A store with no lines is left out of `common` and `split`, or nothing would be in common.

- [ ] **Step 1: Write the failing tests**

Create `test/basket.test.ts`:

````ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBasket, type Item, type StorePick } from "../src/basket.js";
import type { Match } from "../src/compare.js";
import { Blocked, LoginRequired, NotAttempted, ShopError } from "../src/errors.js";
import type { Memory, Same } from "../src/remembered.js";
import type { Outcome, Product, Store, StoreName } from "../src/stores/types.js";

const product = (id: string, price: number, extra: Partial<Product> = {}): Product => ({ id, name: `Товар ${id}`, price, byWeight: false, available: true, ...extra });
const cream = { name: "Сметана 20%, 380 г", brand: "Брест-Литовск" };

interface Options {
  goods?: Product[];
  /** What a search gives, whatever the query. */
  found?: Product[];
  delivery?: object | null;
  /** Codes of products, for the store whose lists lack them. */
  codes?: Record<string, string[]>;
  byBarcode?: Record<string, Product>;
  fail?: Partial<Record<"products" | "delivery" | "search" | "byBarcode", Error>>;
}
/** A store without a site: it answers at once and writes down what it was asked. */
function fakeStore({ goods = [], found = [], delivery = null, codes, byBarcode, fail = {} }: Options = {}) {
  const asked: string[] = [];
  const answer = <T>(kind: keyof typeof fail, detail: string[], value: T): T => {
    asked.push(`${kind} ${detail.join("; ")}`.trim());
    if (fail[kind]) throw fail[kind];
    return value;
  };
  const shop = {
    isId: (id: string) => /^\w+$/.test(id),
    products: async (ids: string[]) => {
      const products = ids.map((id): Outcome<Product> => {
        const value = goods.find((p) => p.id === id);
        return value ? { value } : { error: new ShopError("no such product", id === "broken" ? 500 : 404) };
      });
      return answer("products", ids, { products });
    },
    delivery: async () => answer("delivery", [], delivery),
    search: async (queries: string[]) => answer("search", queries, { results: queries.map((query) => ({ query, products: found })) }),
    ...(codes ? { barcodes: async (ids: string[]) => ids.map((id) => ({ value: codes[id] ?? [] })) } : {}),
    ...(byBarcode ? { byBarcode: async (lists: string[][]) => answer("byBarcode", lists.flat(), lists.map((list) => ({ value: list.map((c) => byBarcode[c]).find(Boolean) }))) } : {}),
  } as unknown as Store;
  return { shop, asked };
}

function fakeMemory(known: Same[] = []) {
  const added: Same[] = [];
  const memory: Memory = { read: () => known, add: (found) => void added.push(...found) };
  return { memory, added };
}

const pick = (store: StoreName, id: string, match: Match = "exact", quantity = 1): StorePick => ({ store, id, quantity, match });
const item = (name: string, ...picks: StorePick[]): Item => ({ name, picks });

async function compare(stores: Partial<Record<StoreName, { shop: Store }>>, items: Item[], memory: Memory = fakeMemory().memory, pricingMs?: number): Promise<any> {
  const shops = new Map(Object.entries(stores).map(([name, { shop }]) => [name as StoreName, shop]));
  return JSON.parse(JSON.stringify(await compareBasket(shops, items, new AbortController().signal, { memory, pricingMs })));
}

test("each store gets its lines, totals and delivery terms", async () => {
  const gippo = fakeStore({ goods: [product("a", 2), product("gone", 1, { available: false })], delivery: { price: 5, freeFrom: 60 } });
  const green = fakeStore({ goods: [product("1", 3)] });
  const { stores, common, split } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a", "exact", 2), pick("green", "1", "similar")), item("сыр", pick("gippo", "gone"), pick("green", "404"))]);
  assert.deepEqual(stores.gippo, {
    status: "ok", goodsTotal: 4, delivery: { price: 5, freeFrom: 60 },
    lines: [{ item: "молоко", id: "a", quantity: 2, match: "exact", sum: 4 }],
    unavailable: [{ item: "сыр", id: "gone", name: "Товар gone", reason: "out of stock" }],
  });
  assert.equal(stores.green.delivery, null);
  assert.deepEqual(stores.green.unavailable, [{ item: "сыр", id: "404", reason: "no such product" }]);
  assert.deepEqual(common, { items: 1, leftOut: ["сыр"], stores: { gippo: { goodsTotal: 4 }, green: { goodsTotal: 3 } } });
  assert.deepEqual([split.goodsTotal, split.deliveries, split.missing], [3, 1, ["сыр"]]);
});

test("a failed store is named and does not spoil the comparison of the others", async () => {
  const items = [item("молоко", pick("edostavka", "7"), pick("gippo", "a"), pick("green", "1"))];
  const answer = await compare({ edostavka: fakeStore({ fail: { products: new Blocked("edostavka") } }), gippo: fakeStore({ goods: [product("a", 2)] }), green: fakeStore({ goods: [product("1", 3)] }) }, items);
  assert.equal(answer.stores.edostavka.status, "failed");
  assert.match(answer.stores.edostavka.reason, /browser check/);
  assert.deepEqual(Object.keys(answer.common.stores), ["gippo", "green"]);
  assert.equal((await compare({ edostavka: fakeStore({ fail: { products: new NotAttempted() } }) }, [item("молоко", pick("edostavka", "7"))])).stores.edostavka.status, "not_attempted");
});

test("a price that could not be read is neither zero nor out of stock", async () => {
  const { stores } = await compare({ green: fakeStore({ goods: [product("1", 3)] }) }, [item("молоко", pick("green", "1")), item("сыр", pick("green", "broken"))]);
  assert.deepEqual(stores.green.failed, [{ item: "сыр", id: "broken", status: "failed", reason: "no such product" }]);
  assert.equal(stores.green.goodsTotal, 3);
  // The only pick is broken, but the store is not: it still looks for the rest.
  const alone = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green: fakeStore({ found: [product("5", 1, cream)] }) }, [item("сыр", pick("green", "broken")), item("сметана", pick("gippo", "a"))]);
  assert.deepEqual([alone.stores.green.status, alone.stores.green.failed.length, alone.stores.green.notPicked[0].candidates.length, alone.common], ["ok", 1, 1, undefined]);
});

test("delivery terms that need a login are unknown, the prices stay", async () => {
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2)], fail: { delivery: new LoginRequired("gippo") } }) }, [item("молоко", pick("gippo", "a"))]);
  assert.deepEqual([stores.gippo.status, stores.gippo.goodsTotal, stores.gippo.delivery], ["ok", 2, null]);
});

test("a remembered pair is priced like a pick and shows its name", async () => {
  const green = fakeStore({ goods: [product("1", 3, { name: "Сметана 0,38 кг" })] });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a", "similar", 2))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.lines, [{ item: "сметана", id: "1", name: "Сметана 0,38 кг", quantity: 2, match: "similar", source: "remembered", sum: 6, amount: "0.76 kg" }]);
  assert.ok(!green.asked.some((a) => a.startsWith("search")));
});

test("a remembered product that is no longer sold is looked for again", async () => {
  const green = fakeStore({ found: [product("2", 3, cream)] });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.notPicked[0].candidates.map((c: any) => c.id), ["2"]);
});

test("Gippo and Green find the same product by barcode, in both directions", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, { barcodes: ["111"] })], byBarcode: { 222: product("b", 5) } });
  const green = fakeStore({ goods: [product("2", 4)], codes: { 2: ["222"] }, byBarcode: { 111: product("1", 3) } });
  const { stores } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("green", "2"))]);
  assert.deepEqual(stores.green.lines.map((l: any) => [l.item, l.id, l.source]), [["сыр", "2", undefined], ["молоко", "1", "barcode"]]);
  assert.deepEqual(stores.gippo.lines.map((l: any) => [l.item, l.id, l.source]), [["молоко", "a", undefined], ["сыр", "b", "barcode"]]);
});

test("candidates are shown but never counted", async () => {
  const found = [product("other", 1, { ...cream, brand: "Савушкин" }), ...["1", "2", "3"].map((id) => product(id, 3, { ...cream, name: "Десерт 20%, 380 г" })), product("4", 3, cream)];
  const edostavka = fakeStore({ found });
  const { stores, common } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }) }, [item("сметана", pick("gippo", "a"))]);
  assert.deepEqual(edostavka.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.deepEqual(stores.edostavka.notPicked[0].candidates.map((c: any) => [c.id, c.price]), [["4", 3], ["1", 3], ["2", 3]]);
  assert.deepEqual([stores.edostavka.goodsTotal, stores.edostavka.lines, common], [undefined, [], undefined]);
});

test("weighed goods and goods without a brand are not looked up", async () => {
  const green = fakeStore();
  const gippo = fakeStore({ goods: [product("a", 5, { ...cream, byWeight: true, packKg: 1 }), product("b", 5)] });
  const { stores } = await compare({ gippo, green }, [item("бананы", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
  assert.deepEqual(stores.green.notPicked, [
    { item: "бананы", reason: "Not looked for: goods sold by weight need your own pick." },
    { item: "хлеб", reason: "Not looked for: the brand or the size of the picked product is unknown." },
  ]);
  assert.deepEqual(green.asked, ["products", "delivery"]);
});

test("when the time ends, prices stay and the items that were not looked up say so", async () => {
  const green = fakeStore({ fail: { search: new NotAttempted() } });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("gippo", "a"))]);
  assert.equal(stores.gippo.goodsTotal, 2);
  assert.equal(stores.green.status, "ok");
  assert.equal(stores.green.notPicked[0].status, "not_attempted");
});

test("only exact picks in two stores are remembered, unless their sizes differ", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { name: "Молоко 1 л" }), product("c", 2, { byWeight: true, packKg: 1 }), product("d", 2)] });
  const green = fakeStore({ goods: [product("1", 2), product("2", 2, { name: "Молоко 0.9 л" }), product("3", 2, { byWeight: true, packKg: 1 }), product("4", 2)] });
  const { memory, added } = fakeMemory();
  await compare({ gippo, green }, [
    item("сметана", pick("gippo", "a"), pick("green", "1")),
    item("молоко", pick("gippo", "b"), pick("green", "2")),
    item("бананы", pick("gippo", "c"), pick("green", "3")),
    item("сыр", pick("gippo", "d"), pick("green", "4", "similar")),
  ], memory);
  assert.deepEqual(added, [{ gippo: "a", green: "1" }]);
});

test("a list with mistakes is refused before any request", async () => {
  const gippo = fakeStore({ goods: [product("a", 2)] });
  const refused = (items: Item[], reason: RegExp) => assert.rejects(compare({ gippo }, items), reason);
  await refused([item("сыр", pick("gippo", "a")), item("сыр", pick("gippo", "a"))], /Two items are called "сыр"/);
  await refused([item("сыр", pick("gippo", "a"), pick("gippo", "b"))], /two picks in one store/);
  await refused([item("сыр", pick("green", "1"))], /green, which is not in stores/);
  await refused([item("сыр", pick("gippo", "a/../b"))], /not an id of gippo/);
  assert.deepEqual(gippo.asked, []);
});

test("a missing item says whether it was looked for", async () => {
  const items = [item("сыр", pick("edostavka", "broken")), item("сметана", pick("edostavka", "7"))];
  const { stores } = await compare({ edostavka: fakeStore({ goods: [product("7", 2, cream)] }), gippo: fakeStore() }, items);
  assert.deepEqual(stores.gippo.notPicked, [{ item: "сыр", reason: "Not looked for: the picked product could not be read." }, { item: "сметана", candidates: [] }]);
  // One search failed, and a lookup failed where no search is possible.
  const green = fakeStore({ fail: { products: undefined, byBarcode: new ShopError("oops") }, byBarcode: {} });
  green.shop.search = async (queries) => ({ results: queries.map((query) => ({ query, status: "failed", reason: "HTTP 500" })) });
  const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { barcodes: ["222"] })] });
  const failed = await compare({ gippo, green }, [item("сметана", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))]);
  assert.deepEqual(failed.stores.green.notPicked, [{ item: "сметана", status: "failed", reason: "HTTP 500" }, { item: "хлеб", status: "failed", reason: "oops" }]);
});

test("a store that blocks us gets no more requests and tells the reason once", async () => {
  const gippo = fakeStore({ goods: [product("a", 2, cream)], byBarcode: {} });
  const products = gippo.shop.products;
  gippo.shop.products = async (ids) => ({ products: [...(await products(ids.slice(0, 1))).products, { error: new Blocked("gippo") }] });
  const green = fakeStore({ goods: [product("1", 3, cream)], codes: { 1: ["111"] } });
  const { stores } = await compare({ gippo, green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("gippo", "b")), item("сметана", pick("green", "1"))]);
  assert.deepEqual(gippo.asked, ["products a"]);
  assert.match(stores.gippo.stopped, /browser check/);
  assert.deepEqual([stores.gippo.goodsTotal, stores.gippo.delivery, stores.gippo.notPicked[0].status], [2, null, "not_attempted"]);
});

test("a slow store leaves the others time to look for what is missing", async () => {
  const slow = fakeStore();
  slow.shop.products = (_ids, signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new NotAttempted())));
  const green = fakeStore({ found: [product("1", 3, cream)] });
  // The timer of a signal does not keep the process alive.
  const alive = setTimeout(() => {}, 5_000);
  const { stores } = await compare({ edostavka: slow, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7")), item("сметана 2", pick("gippo", "a"))], undefined, 20);
  clearTimeout(alive);
  assert.equal(stores.edostavka.status, "not_attempted");
  assert.equal(stores.green.notPicked[1].candidates.length, 1);
});

test("a bug in one lookup does not take the prices away", async () => {
  const green = fakeStore({ goods: [product("2", 4)], byBarcode: {}, fail: { byBarcode: new TypeError("bug") } });
  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, { barcodes: ["111"] })] }), green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("green", "2"))]);
  assert.deepEqual([stores.gippo.goodsTotal, stores.green.goodsTotal], [2, 4]);
  assert.match(stores.green.notPicked[0].reason, /Internal error/);
});

test("what the server finds is counted only if it can be the same product", async () => {
  // Joined pairs may lead to another size, and a code may belong to goods sold by weight.
  const edostavka = fakeStore({ goods: [product("7", 9, { name: "Сметана 800 г" })] });
  const green = fakeStore({ byBarcode: { 111: product("w", 20, { byWeight: true, packKg: 1 }), 222: product("gone", 1, { available: false }) } });
  const gippo = fakeStore({ goods: [product("a", 2, { ...cream, barcodes: ["111"] }), product("b", 2, { ...cream, barcodes: ["222"] })] });
  const { stores } = await compare({ edostavka, gippo, green }, [item("сметана", pick("gippo", "a", "exact", 3)), item("сыр", pick("gippo", "b"))], fakeMemory([{ gippo: "a", edostavka: "7" }]).memory);
  assert.deepEqual([stores.edostavka.lines, stores.green.lines], [[], []]);
  assert.deepEqual(stores.green.unavailable, [{ item: "сыр", id: "gone", name: "Товар gone", source: "barcode", reason: "out of stock" }]);
  assert.deepEqual(stores.green.notPicked.map((n: any) => n.item), ["сметана"]);
});

test("the most exact pick leads the search, and a wrong id in the file is never asked for", async () => {
  const green = fakeStore();
  const edostavka = fakeStore({ goods: [product("7", 2, { ...cream, brand: "Другая" })] });
  const { stores } = await compare({ edostavka, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7", "substitute"), pick("gippo", "a"))], fakeMemory([{ gippo: "a", green: "../users/me" }]).memory);
  assert.equal(green.asked.at(-1), "search Сметана Брест-Литовск 20%");
  assert.ok(!green.asked.join().includes("users"));
  assert.deepEqual(stores.green.notPicked, [{ item: "сметана", candidates: [] }]);
});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/basket.js` is not found

- [ ] **Step 3: Write the code**

Create `src/basket.ts`:

````ts
import { type Choice, common, lineView, type Match, MATCHES, problem, split, totals } from "./compare.js";
import { type Failure, failure, NotAttempted, ShopError, Unreachable } from "./errors.js";
import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
import { createMemory, type Memory, type Same } from "./remembered.js";
import type { Outcome, Product, Store, StoreName } from "./stores/types.js";
import { searchView } from "./stores/view.js";

export interface StorePick { store: StoreName; id: string; quantity: number; match: Match }
export interface Item { name: string; picks: StorePick[] }

/** The most search results looked through for the same product. */
const LOOK_THROUGH = 30;
const MAX_CANDIDATES = 3;
/** A slow store stops reading prices here, so that the others still have time to look for what is missing. */
const PRICING_MS = 30_000;

/** What is known about one store so far. */
interface Side {
  store: StoreName;
  shop: Store;
  note?: string | undefined;
  delivery: object | null;
  /** The store blocked us or went silent: it gets no more requests in this call. */
  stopped?: Unreachable | undefined;
  lines: Choice[];
  unavailable: object[];
  failed: object[];
  notPicked: object[];
}
/** A product that the agent picked in another store, by which the same one is looked for here. */
type Reference = StorePick & { product: Product };
interface Wanted { item: string; references: Reference[] }

function check(shops: Map<StoreName, Store>, items: Item[]) {
  const names = new Set<string>();
  for (const { name, picks } of items) {
    if (names.has(name)) throw new ShopError(`Two items are called "${name}". Give each item its own name.`);
    names.add(name);
    if (new Set(picks.map((p) => p.store)).size < picks.length) throw new ShopError(`"${name}" has two picks in one store. Choose one of them.`);
    for (const { store, id } of picks) {
      const shop = shops.get(store);
      if (!shop) throw new ShopError(`"${name}" has a pick in ${store}, which is not in stores.`);
      if (!shop.isId(id)) throw new ShopError(`"${id}" is not an id of ${store}. Take the id from search_products of the same store.`);
    }
  }
}

function place(side: Side, choice: Choice) {
  const { item, product, quantity, source } = choice;
  const reason = problem(product, quantity);
  if (reason) side.unavailable.push({ item, id: product.id, name: product.name, source, reason });
  else side.lines.push(choice);
}

const errorsOf = (outcomes: Outcome<unknown>[]) => outcomes.flatMap((o) => ("error" in o ? [o.error] : []));

/** A question about `count` items after the prices are known. A failure is an answer for each item and never spoils the prices. */
async function ask<T>(side: Side, count: number, work: () => Promise<Outcome<T>[]>): Promise<Outcome<T>[]> {
  let outcomes: Outcome<T>[];
  try {
    if (side.stopped) throw new NotAttempted();
    outcomes = await work();
  } catch (e) {
    const error = e instanceof ShopError ? e : new ShopError(failure(e).reason);
    outcomes = Array.from({ length: count }, () => ({ error }));
  }
  side.stopped ??= errorsOf(outcomes).find((e) => e instanceof Unreachable);
  // The reason is told once for the store.
  return outcomes.map((o) => ("error" in o && o.error instanceof Unreachable ? { error: new NotAttempted() } : o));
}

/** Prices the picks of one store. `known` collects the products for the other stores. */
async function priced(store: StoreName, shop: Store, items: Item[], known: Map<StorePick, Product>, signal: AbortSignal, pricingMs: number): Promise<Side> {
  const picks = items.flatMap(({ name, picks }) => picks.filter((p) => p.store === store).map((pick) => ({ item: name, pick })));
  const { products, note } = await shop.products(picks.map(({ pick }) => pick.id), AbortSignal.any([signal, AbortSignal.timeout(pricingMs)]));
  const errors = errorsOf(products);
  const stopped = errors.find((e) => e instanceof Unreachable);
  // One broken product is not a broken store, but a store that gave nothing before it stopped has failed.
  const lost = stopped ?? errors.find((e) => e instanceof NotAttempted);
  if (lost && errors.length === products.length) throw lost;
  const side: Side = { store, shop, note, stopped, delivery: null, lines: [], unavailable: [], failed: [], notPicked: [] };
  picks.forEach(({ item, pick }, i) => {
    const outcome = products[i]!;
    if ("value" in outcome) {
      known.set(pick, outcome.value);
      place(side, { item, product: outcome.value, quantity: pick.quantity, match: pick.match });
    } else if (outcome.error.http === 404) side.unavailable.push({ item, id: pick.id, reason: outcome.error.message });
    else side.failed.push({ item, id: pick.id, ...failure(outcome.error) });
  });
  const [delivery] = await ask(side, 1, async () => [{ value: await shop.delivery(signal) }]);
  if (delivery && "value" in delivery) side.delivery = delivery.value;
  return side;
}

/** Looks for the items that have no pick in this store. */
async function complete(side: Side, sides: Side[], items: Item[], known: Map<StorePick, Product>, remembered: Same[], signal: AbortSignal) {
  const { store, shop } = side;
  /** Why an item is still missing, or what is similar to it. */
  const answers = new Map<Wanted, object>();
  let wanted = items
    .filter(({ picks }) => !picks.some((p) => p.store === store))
    .map(({ name, picks }): Wanted => {
      const read = picks.flatMap((pick) => (known.has(pick) ? [{ ...pick, product: known.get(pick)! }] : []));
      // Weighed goods have no brand, and their packs differ: the agent picks them.
      const references = read.filter((r) => !r.product.byWeight).sort((a, b) => MATCHES.indexOf(a.match) - MATCHES.indexOf(b.match));
      const want = { item: name, references };
      const why = !read.length ? "the picked product could not be read" : !references.length ? "goods sold by weight need your own pick" : "the brand or the size of the picked product is unknown";
      answers.set(want, { reason: `Not looked for: ${why}.` });
      return want;
    });

  /** The found product takes over what the agent said about the picked one. */
  const accept = (found: { want: Wanted; reference: Reference }[], outcomes: Outcome<Product | undefined>[], source: "remembered" | "barcode") => {
    const done = new Set<Wanted>();
    found.forEach(({ want, reference: { quantity, match, product: picked } }, i) => {
      const outcome = outcomes[i]!;
      if ("error" in outcome) {
        // A remembered product that is no longer sold is simply looked for again.
        if (outcome.error.http !== 404) answers.set(want, failure(outcome.error));
        return;
      }
      const product = outcome.value;
      // Pieces and packs cannot be counted alike, and joined pairs may have brought a wrong product.
      if (!product || product.byWeight || (source === "remembered" && !mayBeSame(picked, product))) return;
      place(side, { item: want.item, product, quantity, match, source });
      done.add(want);
    });
    wanted = wanted.filter((w) => !done.has(w));
  };

  const pairs = wanted.flatMap((want) => {
    for (const reference of want.references) {
      const id = remembered.find((same) => same[reference.store] === reference.id)?.[store];
      if (id && shop.isId(id)) return [{ want, reference, id }];
    }
    return [];
  });
  if (pairs.length) accept(pairs, await ask(side, pairs.length, async () => (await shop.products(pairs.map((p) => p.id), signal)).products), "remembered");

  if (shop.byBarcode) {
    const coded = await withBarcodes(wanted, sides, signal);
    if (coded.length) accept(coded, await ask(side, coded.length, () => shop.byBarcode!(coded.map((c) => c.codes), signal)), "barcode");
  }

  const searches = wanted.flatMap((want) => {
    const [first] = want.references.flatMap(({ product }) => {
      const query = queryFor(product);
      return query ? [{ want, product, query }] : [];
    });
    return first ? [first] : [];
  });
  if (searches.length) {
    const options = { limit: LOOK_THROUGH, page: 1, sort: "relevance" } as const;
    const outcomes = await ask(side, searches.length, async () => (await shop.search(searches.map((x) => x.query), options, signal)).results.map((value) => ({ value })));
    searches.forEach(({ want, product }, i) => {
      const outcome = outcomes[i]!;
      const result = "error" in outcome ? failure(outcome.error) : outcome.value;
      // An empty list means that the store was searched and has nothing similar.
      if ("products" in result) answers.set(want, { candidates: closest(product, result.products.filter((p) => isCandidate(product, p))).slice(0, MAX_CANDIDATES).map(searchView) });
      else answers.set(want, { status: result.status, reason: result.reason });
    });
  }
  side.notPicked.push(...wanted.map((want) => ({ item: want.item, ...answers.get(want) })));
}

/** Gippo gives the codes with every product, Green only in the card. */
async function withBarcodes(wanted: Wanted[], sides: Side[], signal: AbortSignal) {
  const coded: { want: Wanted; reference: Reference; codes: string[] }[] = [];
  for (const want of wanted) {
    const reference = want.references.find((r) => r.product.barcodes?.length);
    if (reference) coded.push({ want, reference, codes: reference.product.barcodes! });
  }
  for (const side of sides) {
    const { store, shop } = side;
    if (!shop.barcodes) continue;
    const here = wanted.flatMap((want) => {
      const reference = want.references.find((r) => r.store === store);
      return reference && !coded.some((c) => c.want === want) ? [{ want, reference }] : [];
    });
    if (!here.length) continue;
    const outcomes = await ask(side, here.length, () => shop.barcodes!(here.map((c) => c.reference.id), signal));
    here.forEach((c, i) => {
      const outcome = outcomes[i]!;
      if ("value" in outcome && outcome.value.length) coded.push({ ...c, codes: outcome.value });
    });
  }
  return coded;
}

/** Products that the agent called exact in two or more stores, unless their sizes say otherwise. */
function confirmed(items: Item[], known: Map<StorePick, Product>): Same[] {
  return items.flatMap(({ picks }) => {
    const exact = picks.flatMap((pick) => (pick.match === "exact" && known.has(pick) ? [{ pick, product: known.get(pick)! }] : []));
    const sound = exact.length > 1 && exact.every((a) => !a.product.byWeight && exact.every((b) => mayBeSame(a.product, b.product)));
    return sound ? [Object.fromEntries(exact.map(({ pick }) => [pick.store, pick.id])) as Same] : [];
  });
}

const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

interface Options { memory?: Memory; pricingMs?: number }

/** Numbers only: which store is better is for the agent and the user to say. */
export async function compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, { memory = createMemory(), pricingMs = PRICING_MS }: Options = {}) {
  check(shops, items);
  const known = new Map<StorePick, Product>();
  const answers = await Promise.all(
    [...shops].map(async ([store, shop]): Promise<[StoreName, Side | Failure]> => {
      try {
        return [store, await priced(store, shop, items, known, signal, pricingMs)];
      } catch (e) {
        return [store, failure(e)];
      }
    }),
  );
  const sides = answers.flatMap(([, side]) => ("lines" in side ? [side] : []));
  const remembered = memory.read();
  await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal)));
  memory.add(confirmed(items, known));

  const names = items.map((i) => i.name);
  // A store where nothing was picked or found would leave nothing in common.
  const choices = new Map(sides.flatMap((s) => (s.lines.length ? [[s.store, s.lines] as const] : [])));
  return {
    stores: Object.fromEntries(
      answers.map(([store, side]) => [
        store,
        "lines" in side
          ? {
              status: "ok",
              note: side.note,
              stopped: side.stopped?.message,
              // Zero would look like a price.
              ...(side.lines.length ? totals(side.lines) : {}),
              delivery: side.delivery,
              lines: side.lines.map(lineView),
              notPicked: orNothing(side.notPicked),
              unavailable: orNothing(side.unavailable),
              failed: orNothing(side.failed),
            }
          : side,
      ]),
    ),
    ...(choices.size > 1 ? { common: common(names, choices), split: split(names, choices) } : {}),
  };
}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 171`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: price a list in several stores and look for missing products"
```

---

### Task 6: The tool, the docs and a live check

**Files:**
- Modify: `src/index.ts`, `README.md`, `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`
- Test: `test/server.test.ts`

**Interfaces:**
- Consumes: `compareBasket` from Task 5, `MATCHES` from Task 4
- Produces: the MCP tool `compare_basket`, only when two or more stores are enabled

`askOne` gets a second argument, because a comparison in which no store answered is an error, though the result holds a reason for each store. The tool is marked read-only: it changes nothing in a store, and the pairs are the server's own notes.

- [ ] **Step 1: Write the failing tests**

Change `test/server.test.ts`:

````diff
diff --git a/test/server.test.ts b/test/server.test.ts
--- a/test/server.test.ts
+++ b/test/server.test.ts
@@ -46,7 +46,7 @@ test("--stores limits the stores and refuses unknown names", () => {
 test("the server offers the reading tools with plain schemas", { timeout: 20_000 }, () =>
   withServer([], async (request) => {
     const { tools } = await request("tools/list", {});
-    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products"]);
+    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["compare_basket", "get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products"]);
     assert.doesNotMatch(JSON.stringify(tools), /anyOf|oneOf|\$ref|exclusiveM/);
     assert.ok(tools.filter((t: any) => t.name !== "login").every((t: any) => t.annotations.readOnlyHint));
     // The definitions are in the context of every conversation.
@@ -60,6 +60,11 @@ test("the server offers the reading tools with plain schemas", { timeout: 20_000
     const wrong = await request("tools/call", { name: "get_product", arguments: { store: "gippo", id: "149747" } });
     assert.equal(wrong.isError, true);
     assert.match(wrong.content[0].text, /not an id of gippo/);
+
+    const picks = [{ store: "gippo", id: "149747", quantity: 1, match: "exact" }];
+    const basket = await request("tools/call", { name: "compare_basket", arguments: { items: [{ name: "молоко", picks }] } });
+    assert.equal(basket.isError, true);
+    assert.match(basket.content[0].text, /not an id of gippo/);
   }));
 
 test("a server with one store has no tools and names of the others", { timeout: 20_000 }, () =>
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: one test fails: the list of tools has no `compare_basket`

- [ ] **Step 3: Write the code**

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -2,6 +2,8 @@
 import { McpServer } from "@modelcontextprotocol/server";
 import { serveStdio } from "@modelcontextprotocol/server/stdio";
 import * as z from "zod";
+import { compareBasket } from "./basket.js";
+import { MATCHES } from "./compare.js";
 import { failure, ShopError } from "./errors.js";
 import { LoginAttempt } from "./login/attempt.js";
 import { loginEdostavka, removeOldProfiles } from "./login/edostavka.js";
@@ -30,10 +32,14 @@ const attempts: Record<StoreName, LoginAttempt> = {
 const answer = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) });
 const inTime = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(READ_MS)]);
 
-/** One store. */
-async function askOne(work: () => Promise<object>) {
+/** A call fails only if no store answered. */
+const noneOk = (stores: Record<string, { status: string }>) => Object.values(stores).every((s) => s.status !== "ok");
+
+/** One answer of one store, or of a comparison. */
+async function askOne<T extends object>(work: () => Promise<T>, failed: (result: T) => boolean = () => false) {
   try {
-    return answer(await work());
+    const result = await work();
+    return answer(result, failed(result));
   } catch (e) {
     return answer(failure(e), true);
   }
@@ -52,7 +58,7 @@ async function askAll(names: StoreName[], work: (shop: Store) => Promise<object>
       }),
     ),
   );
-  return answer({ stores }, Object.values(stores).every((s) => s.status !== "ok"));
+  return answer({ stores }, noneOk(stores));
 }
 
 function createServer(enabled: StoreName[]) {
@@ -126,6 +132,47 @@ function createServer(enabled: StoreName[]) {
       }),
   );
 
+  // Nothing to compare with one store.
+  if (enabled.length > 1) {
+    server.registerTool(
+      "compare_basket",
+      {
+        title: "Compare a shopping list",
+        description:
+          "Prices one shopping list in several stores. First find products with search_products, then pass at most one pick per store for each item, with amounts that are alike. " +
+          "match is exact only when brand, variety and size all agree; exact picks are remembered for the next time. " +
+          "For an item without a pick in a store the server looks there itself, except for weighed goods and goods without a brand or size. " +
+          "source remembered or barcode means found and counted: check its name, and if it is wrong, pass your own pick. " +
+          "candidates are not counted: pick one and call again, or leave the item out. Only an empty candidates list means that nothing similar was found. " +
+          "Compare stores by common, which has only the items found in every store. split takes each item where it is cheapest, without substitutes and card prices, weighed goods by price per kg: weigh it against the number of deliveries. " +
+          "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. goodsTotalWithCard needs the loyalty card. " +
+          "Totals are without bags and delivery; delivery null means unknown, minOrder lists the minimums of different time slots. Nothing is put into a cart.",
+        inputSchema: z.object({
+          items: z
+            .array(
+              z.object({
+                name: z.string().trim().min(1).max(100).describe("What the user wants, for example 'молоко 2,5%'"),
+                picks: z
+                  .array(z.object({ store, id: z.string().min(1).max(50), quantity: z.number().int().min(1).max(999).describe("Pieces, or packs of weighed goods"), match: z.enum(MATCHES) }))
+                  .min(1)
+                  .max(enabled.length),
+              }),
+            )
+            .min(1)
+            .max(50),
+          stores,
+        }),
+        annotations: read,
+        _meta: { "anthropic/maxResultSizeChars": 300_000 },
+      },
+      ({ items, stores: list }, ctx) =>
+        askOne(
+          () => compareBasket(new Map(chosen(list).map((s) => [s, shops[s]])), items, inTime(ctx.mcpReq.signal)),
+          (result) => noneOk(result.stores),
+        ),
+    );
+  }
+
   server.registerTool(
     "get_cart",
     {
````

Change `README.md`:

````diff
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -6,7 +6,7 @@ This is an unofficial project. The stores do not support it and can change their
 
 ## Status
 
-Reading works. Comparing baskets and changing carts are planned; until then change carts with the separate servers.
+Reading and comparing work. Changing carts is planned; until then change carts with the separate servers.
 
 ## Install
 
@@ -32,6 +32,7 @@ claude mcp add --scope user beldostavki -- node "<path>/beldostavki-mcp/dist/src
 |---|---|
 | `search_products` | searches one or more stores, up to 20 queries per call |
 | `get_product` | ingredients, nutrition, stock, reviews (Edostavka) |
+| `compare_basket` | prices one shopping list in several stores; not offered with a single store |
 | `get_cart` | carts with totals and known delivery terms |
 | `get_orders` | products of past orders |
 | `login` | opens a window where you sign in yourself |
@@ -43,6 +44,14 @@ Search works without a login. Signing in to Edostavka needs Chrome or Edge; if i
 
 Logins are kept in your home folder and shared with the separate servers: `~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`. To sign out, delete the file inside.
 
+## Comparing a list
+
+The agent finds products with `search_products` and passes its picks to `compare_basket`. The answer has the lines and totals of each store, totals over the items found in every store, the cheapest split, and the delivery terms the stores report. It names no winner.
+
+For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then it offers up to three similar products, which are never counted.
+
+Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file.
+
 ## When Edostavka stops answering
 
 Edostavka sometimes shows a browser check or limits requests. The server then leaves it alone for one hour and says when it will try again. It does not try to get around the check. The other stores keep working.
````

Change `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`:

````diff
diff --git a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
--- a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
+++ b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
@@ -136,16 +136,17 @@ The server reports numbers and never names a winner. The agent explains the resu
 
 For each store:
 
-- `lines`: `id`, `quantity`, `match`, `sum`, and the total weight or volume if known;
-- `goodsTotal` without a loyalty card, and `goodsTotalWithCard` if it differs;
+- `lines`: `item`, `id`, `quantity`, `match`, `sum`, and the total weight or volume in `amount` if known;
+- `goodsTotal` without a loyalty card, and `goodsTotalWithCard` if it differs. There is no total without lines, because zero would look like a price;
 - `goodsTotalMin` if some packs have a weight range;
-- `notPicked` items with their `candidates`, `unavailable` and `notAttempted` items, as separate lists;
-- `delivery`: only what the store itself supplied, otherwise `null`.
+- `stopped` with the reason, if the store blocked us or went silent in the middle. It gets no more requests in this call;
+- as separate lists: `notPicked` items with their `candidates` (an empty list means that nothing similar was found) or with the reason why they were not looked for; `unavailable` items with the reason, such as `at most 2 can be ordered`; `failed` items whose price could not be read, with the status `failed` or `not_attempted`;
+- `delivery`: only what the store itself supplied, otherwise `null`. Gippo's zero price is left out: it may only mean that the current cart is large enough.
 
 For the whole call:
 
-- `commonTotal` per store, over only the items priced in every store that answered. Failed stores are left out and named;
-- `split`: the cheapest pick for each item, the stores it needs, and the goods total. Picks marked `substitute` are ignored unless nothing else exists. Goods sold by weight are compared by price per kilogram. On goods alone a split can never cost more than one store, so the response says how many deliveries it needs.
+- `common`: totals per store over only the items priced in every store that has any lines, and the names of the items left out;
+- `split`: the cheapest pick for each item, the stores it needs, and the goods total. Picks marked `substitute` are ignored unless nothing else exists. Goods sold by weight are compared by price per kilogram. At equal prices an item joins a store that is needed anyway. The response says how many deliveries the split needs. Its total can exceed that of one store: a cheaper kilogram may come in a larger pack, and a cheap substitute is skipped.
 
 Bags are never part of goods totals.
 
@@ -155,14 +156,15 @@ If an item has no pick in one of the requested `stores`, the server looks for th
 
 1. **Remembered pair.** The user's list repeats, so confirmed pairs are kept (see below). Marked `source: "remembered"`.
 2. **Barcode**, between Gippo and Green only. Marked `source: "barcode"`.
-3. **Candidates by attributes.** One search in the target store, filtered by brand, size and fat percentage. Up to 3 products are returned in `candidates` with `id`, `name`, `size` and `price`. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.
+3. **Candidates by attributes.** One search in the target store, filtered by brand, size and fat percentage. Up to 3 products are returned in `candidates`, with the fields of a search result. The names that share the most words come first. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.
 
-The first two are priced like a pick, with the same number of packs. The lookups run after the picks are priced and stop when the time budget ends. Goods sold by weight are not looked up: the agent picks them, and they are compared by price per kilogram.
+The first two are priced like a pick, with the same number of packs and the `match` of the pick they were found by. The lookups run after the picks are priced. Pricing has 30 seconds of the call, so a slow store leaves the others time to look. Goods sold by weight are not looked up: the agent picks them, and they are compared by price per kilogram.
 
 **Barcode rules**
 
 - A match counts only if the barcode on the found product is equal. Green's search corrects queries and can return something else.
-- Only codes of 8, 12, 13 or 14 digits are used. In-store codes (13 digits starting with 2) are not.
+- Only codes of 8, 12, 13 or 14 digits are used. In-store codes are not: 13 digits starting with 2, and 8 digits starting with 0 or 2.
+- Goods sold by weight never match a piece.
 
 **Attribute rules**
 
@@ -176,10 +178,14 @@ The first two are priced like a pick, with the same number of packs. The lookups
 
 - When an item has picks marked `exact` in two or more stores, the pair is saved in `~/.beldostavki-mcp/matches.json`. The file holds store names and product ids only.
 - A pair is not saved if the sizes or percentages are known and differ, or if a product is sold by weight.
+- Pairs that share a product are joined. A joined product counts only if its size and percentage do not contradict the picked one.
 - A later `exact` pick replaces the old one. The answer includes the name of a remembered product, so the agent can notice a wrong pair.
 
 **Why it works this way (measured 2026-12-24)**
 
+- Of 121 products sold in both Gippo and Green, the right one passed the attribute rules for 91. In the order of the store's search it came first 42 times and was among the first three 75 times; ordered by shared words, 80 and 90 times.
+- Prices of 50 picks: Green 2 seconds in one request, Gippo about 8 seconds with one card each. Edostavka also needs one card each, usually 0.5 seconds but at times 5, so 50 cards may not fit into one call. Products of a search made in the last 5 minutes need no request, and a repeated call goes on where the first one stopped. Gippo and Green read their prices again.
+
 - Edostavka has no barcode. None was found in three live product cards, and its search returned nothing for four barcodes taken from Gippo.
 - In a sample of 60 Green products, 23 were found in Gippo by barcode.
 - Brand, size, percentage and name words were tried on 165 Green products against 1,025 from Gippo, with barcodes as the answer key. The rule gave a single product 52 times and it was the right one 46 times. The errors were mostly another variety of the same brand. This is why the server returns candidates and does not decide.
@@ -232,7 +238,7 @@ Stores answer independently and in parallel. A store's status is `ok`, `login_re
 - After a block the server leaves the site alone for one hour, then tries once. The time is kept in `~/.edostavka-mcp/blocked-until`, so all clients wait together, and the response says when the pause ends.
 - An HTML 403 on a saved login can also mean that the login expired. The server then asks for a profile as a guest: if guests are served, the answer is `login_required`; if not, it is a block.
 - Requests start at least 0.5 seconds apart in each server process. A refused login is skipped by searches for 5 minutes, not tried for every query, and is used again as soon as it works.
-- A repeated identical search is answered from memory for 5 minutes. The cache is dropped after a login. Carts and product cards are never cached.
+- A repeated identical search is answered from memory for 5 minutes. The cache is dropped after a login. Cards read by `compare_basket` are cached too. Carts and the cards of `get_product` are never cached.
 
 A missing or malformed required field (id, quantity, unit, price, total) is an error, not a zero.
 
@@ -271,9 +277,11 @@ A new package: Node.js 22+, TypeScript, the same dependencies (`@modelcontextpro
 | `src/stores/edostavka-api.ts`, `edostavka-pause.ts` | HTTP client of Edostavka: guest session, pacing, cache, pause after a block |
 | `src/stores/shared.ts` | helpers that keep the three stores alike |
 | `src/stores/view.ts` | which product fields the model sees |
-| `src/compare.ts` | comparison logic, no network |
+| `src/basket.ts` | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
+| `src/compare.ts` | lines, totals, common totals and the split, no network |
 | `src/size.ts` | size and pack parsing |
-| `src/match.ts` | barcode, brand and size rules, remembered pairs |
+| `src/match.ts` | brand and size rules |
+| `src/remembered.ts` | remembered pairs and their file |
 | `src/login/` | login page for Gippo and Green, browser window for Edostavka |
 | `src/session.ts` | saved logins |
 | `src/lock.ts` | lock between processes |
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 171`, `# fail 0`

- [ ] **Step 5: Check it on the live sites, reading only**

Start `node dist/src/index.js` and call the tools over stdio. Do not log the delivery address. Expected:

1. `search_products` for 10 usual goods in all stores, then `compare_basket` with a pick in every store: every store is `ok`, `common.items` is 10, and Edostavka answers from the last search, so the call takes a few seconds.
2. The same list with picks only in Gippo: Green has lines with `source: "barcode"`, Edostavka has `candidates` and no lines, and no candidate is in a total.
3. Two `exact` picks of one product in two stores, then the same item with one pick: the other store answers with `source: "remembered"` and a name. Delete `~/.beldostavki-mcp/matches.json` afterwards.
4. The sums of three lines equal the prices on the stores' own pages.
5. No `~/.edostavka-mcp/blocked-until` appeared. If it did, stop: the site asked for a pause of one hour.
6. The carts are the same as before (`get_cart`).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add the compare_basket tool"
```

---

## After this part

- `npm test` deletes and rebuilds `dist`, which the connected clients start from. A new client session gets the new tool; a running one keeps the old server until it restarts.
- Part 3 (writing): `update_cart`, `set_delivery_address` and the lock between processes. The pairs file can then use the same lock.
