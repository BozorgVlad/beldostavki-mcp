# beldostavki-mcp, part 3: writing carts. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tools `update_cart` and `set_delivery_address`, so that the three old servers are no longer needed. The agent fills a cart in one call, gets a short answer it can trust, and the whole server costs fewer tokens than before.

**Architecture:** Each store learns to write: `put`, `remove` and, for Gippo and Green, `chooseAddress`. They only send requests. `cart.ts` does the thinking once for all stores: it checks the products, orders the writes, reads the cart again and reports what is really in it. A lock on a Windows named pipe lets one change of a store run at a time, also when several clients run their own server.

**Tech Stack:** Node.js 22+, TypeScript, `@modelcontextprotocol/server` ^2.6.0, `zod` ^4.6.7, `node --test`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`, sections "Cart", "Time budget", "Failures" and "What responses contain"

**Start:** branch `feat/writing` from `master`. Parts 1 and 2 are merged there, 171 tests pass.

## Tokens

Measured on 2026-12-24 with Claude Sonnet and a live search of 5 products in 3 stores, 139 products found:

| Format of the search answer | Tokens |
|---|---|
| JSON, as now | 11,502 |
| JSON with short Gippo ids | 11,367 |
| JSON with rows instead of objects | 9,953 |
| **text table (Task 2)** | **8,023** |

Search is by far the largest answer, so it is the one that changes. Sonnet and Haiku answered 19 questions about each format, twice, without a mistake. Shorter ids save 1% and are not worth it.

- `update_cart` never returns the whole cart. An answer for 5 products has about 850 characters.
- The two new tools add about 1,600 characters to the definitions. Other descriptions got shorter, so names, descriptions and input schemas of all nine tools stay under 8,000. The test now counts only these parts, because titles, annotations and `_meta` are for the client, not for the model.

## What the user gets

- One call for the whole list. Repeating it is safe: it writes only what is missing.
- `done` is what the cart really holds, `problems` says what went wrong and why. The agent does not have to compare anything.
- More than the store sells is cut to its limit and said, instead of a refusal and a second call.
- A swap never loses the old product: removals come last, and only when everything new is in.
- The answer has the new total and the delivery terms, so no `get_cart` is needed after it.
- Reading tools are marked read-only, so a client can allow them without asking and ask only before a change.

Tried with separate agents, live catalogs of Gippo and Green and pretend carts:

| Request, in Russian | Model | Calls | Time |
|---|---|---|---|
| fill a cart in Green with 5 products | Sonnet | 2 searches, 1 cart, 1 orders, 1 update | 28 s |
| compare two stores, fill the cheaper one, swap a product, take 300 packs | Haiku | 1 search, 1 comparison, 1 update | 39 s |
| switch to the office address and add bananas | Haiku | 4 | 8 s |
| fill a cart in Gippo, then swap milk for kefir and remove the sugar | Haiku | 1 search, 2 updates | 20 s |

The last one ran after the fixes of the review, the others before. Edostavka was not in these trials.

## How far this code is checked

The code below was written and run in a copy of the repository on 2026-12-24. After each task the tests passed with the numbers given there. A separate agent reviewed it and found seven important mistakes, all fixed, each with a test. 70 deliberate mistakes were then put into the code: the tests missed four, one of these was a needless condition that is now gone, the other three have tests, and one mistake could not be placed. 16,000 random changes ran through the real store classes against sites in memory, with lost answers, refusals and writes that landed without an answer. In every run the reported amounts were those in the cart, no other line changed, nothing was removed before the new products were in, and without failures a repeated call wrote nothing.

The code was also rebuilt from this text alone, with the same test results in every step.

**Not checked: writing to a real cart through this server.** The requests are the same as in the old servers. Real carts and addresses are changed only with the user's consent (Task 6, Step 6).

**A bug in the merged code.** On Node.js 22 a time limit made with `AbortSignal.timeout` inside `AbortSignal.any` can be collected as garbage, and then it never comes. The 45 seconds of the reading tools depend on it, so Task 1 repairs that first.

## Changes to the spec

Task 6 writes these into the spec:

| Spec said | Now | Why |
|---|---|---|
| search answers are JSON | a text table for each store | 30% fewer tokens |
| a status for each product, also `ok` | lists `done` and `problems` | shorter, and problems cannot be overlooked |
| another process waits up to 5 seconds | 15 seconds, calls of one process too | an agent may send several changes at once |
| the saved login is read once per operation | a login is saved under the same lock | the same guarantee without changing the HTTP clients |
| an out-of-stock product can be reduced | it can only be removed | nobody needs fewer of what does not come |
| writes start none after 35 seconds | the same, and looking products up takes at most 15 of them | a slow store still gets what it has answered for |

## Global Constraints

- Code, comments, docs, tool descriptions, field names, enum values and error messages are in English. The login page stays in Russian.
- Store names are exactly `edostavka`, `gippo`, `green`, in this order.
- `quantity` is the final amount in pieces, or packs for goods sold by weight. Edostavka and Gippo get kilograms, Green gets packs.
- A write that got no answer is never repeated. A cancelled or late call still reads the cart again.
- No write starts later than 35 seconds after the call began, no check later than 48. One request has 10 seconds.
- Tool schemas contain no `anyOf`, `oneOf`, `$ref` or `exclusiveMinimum`. Names, descriptions and input schemas together stay under 8,000 characters.
- Never call `basket/set-slot`. Never place or pay for an order.
- Do not bypass Edostavka's browser check: no forged cookies or headers, no retries after a block.
- **Tests and trial runs never write to a real cart or address.** Ask the user before every live write.
- No attribution lines in commit messages. Do not push.

## File structure

| File | Responsibility |
|---|---|
| `src/time.ts` (new) | time limits that are not collected as garbage |
| `src/lock.ts` (new) | one change of a store at a time; saving a login under the same lock |
| `src/cart.ts` (new) | `updateCart` and `setAddress`: checks, order of writes, report |
| `src/stores/*.ts` | `put`, `remove`, `chooseAddress` of each store; the search table in `view.ts` |
| `src/errors.ts` | `Busy`, `AddressRequired`, `Unconfirmed`, `isUncertain` |
| `src/index.ts` | the two tools |

Changes to existing files are given as diffs. `git apply --ignore-whitespace` accepts them, also with Windows line endings.

### Task 1: Time limits that hold

**Files:**
- Create: `src/time.ts`
- Modify: `src/basket.ts`, `src/index.ts`
- Test: `test/time.test.ts`

**Interfaces:**
- Consumes: `inTime` in `src/index.ts`, `pricingMs` in `src/basket.ts`
- Produces: `within(ms: number, signal: AbortSignal): AbortSignal` in `src/time.ts`

The test forces garbage collection. With the old expression in `within` it fails, so it proves the bug as well as the repair.

- [ ] **Step 1: Write the failing tests**

Create `test/time.test.ts`:

````ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { within } from "../src/time.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a time limit survives garbage collection, also one inside another", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const outer = within(100, new AbortController().signal);
  const inner = within(60_000, outer);
  for (let i = 0; i < 5; i++) {
    collect();
    await sleep(10);
  }
  assert.equal(outer.aborted, false);
  await sleep(150);
  assert.deepEqual([outer.aborted, inner.aborted], [true, true]);
});

test("a cancelled call ends the time at once", () => {
  const call = new AbortController();
  const signal = within(60_000, call.signal);
  call.abort();
  assert.equal(signal.aborted, true);
});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/time.js` is not found

- [ ] **Step 3: Write the code**

Change `src/basket.ts`:

````diff
diff --git a/src/basket.ts b/src/basket.ts
--- a/src/basket.ts
+++ b/src/basket.ts
@@ -4,6 +4,7 @@ import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
 import { createMemory, type Memory, type Same } from "./remembered.js";
 import type { Outcome, Product, Store, StoreName } from "./stores/types.js";
 import { searchView } from "./stores/view.js";
+import { within } from "./time.js";
 
 export interface StorePick { store: StoreName; id: string; quantity: number; match: Match }
 export interface Item { name: string; picks: StorePick[] }
@@ -72,7 +73,7 @@ async function ask<T>(side: Side, count: number, work: () => Promise<Outcome<T>[
 /** Prices the picks of one store. `known` collects the products for the other stores. */
 async function priced(store: StoreName, shop: Store, items: Item[], known: Map<StorePick, Product>, signal: AbortSignal, pricingMs: number): Promise<Side> {
   const picks = items.flatMap(({ name, picks }) => picks.filter((p) => p.store === store).map((pick) => ({ item: name, pick })));
-  const { products, note } = await shop.products(picks.map(({ pick }) => pick.id), AbortSignal.any([signal, AbortSignal.timeout(pricingMs)]));
+  const { products, note } = await shop.products(picks.map(({ pick }) => pick.id), within(pricingMs, signal));
   const errors = errorsOf(products);
   const stopped = errors.find((e) => e instanceof Unreachable);
   // One broken product is not a broken store, but a store that gave nothing before it stopped has failed.
````

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -14,6 +14,7 @@ import { Gippo } from "./stores/gippo.js";
 import { Green } from "./stores/green.js";
 import { LABEL, SORT_NAMES, type Store, type StoreName } from "./stores/types.js";
 import { cardView, searchView } from "./stores/view.js";
+import { within } from "./time.js";
 
 /** Some clients give up after a minute: no request starts after this, and one request takes at most 10 seconds. */
 const READ_MS = 45_000;
@@ -30,7 +31,7 @@ const attempts: Record<StoreName, LoginAttempt> = {
 };
 
 const answer = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) });
-const inTime = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(READ_MS)]);
+const inTime = (signal: AbortSignal) => within(READ_MS, signal);
 
 /** A call fails only if no store answered. */
 const noneOk = (stores: Record<string, { status: string }>) => Object.values(stores).every((s) => s.status !== "ok");
````

Create `src/time.ts`:

````ts
/**
 * The signal, or the end of the time, whichever comes first.
 * Not AbortSignal.timeout inside AbortSignal.any: Node.js 22 may collect that signal as garbage, and the limit never comes.
 */
export function within(ms: number, signal: AbortSignal): AbortSignal {
  const limit = new AbortController();
  setTimeout(() => limit.abort(), ms).unref();
  return AbortSignal.any([signal, limit.signal]);
}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 173`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "fix: keep time limits alive when Node.js collects garbage"
```

---

### Task 2: Search answers as a table

**Files:**
- Modify: `src/index.ts`, `src/stores/view.ts`
- Test: `test/view.test.ts`

**Interfaces:**
- Consumes: `searchView` and `SearchResult`; `askAll` in `src/index.ts`
- Produces: `searchText(stores: Record<string, SearchResult | Failure>): string` in `src/stores/view.ts`; `askAll(names, work, view?)`

Field names are said once for each store, and only columns that some product fills are there. Text of a site cannot add a row or a column: `cell` replaces line breaks and `|`. `compare_basket` keeps using `searchView` for its candidates.

- [ ] **Step 1: Write the failing tests**

Change `test/view.test.ts`:

````diff
diff --git a/test/view.test.ts b/test/view.test.ts
--- a/test/view.test.ts
+++ b/test/view.test.ts
@@ -1,7 +1,7 @@
 import assert from "node:assert/strict";
 import { test } from "node:test";
 import type { Product } from "../src/stores/types.js";
-import { cardView, cartLine, searchView } from "../src/stores/view.js";
+import { cardView, cartLine, searchText, searchView } from "../src/stores/view.js";
 
 const sourCream: Product = {
   id: "1", name: "Сметана Брест-Литовск 20%, 380 г", brand: "Брест-Литовск", price: 3.81, byWeight: false, size: "380 г",
@@ -26,6 +26,30 @@ test("a brand, a size or a missing product is named when the name does not tell"
   assert.equal(JSON.parse(JSON.stringify(searchView({ ...potatoes, packKg: undefined, packMinKg: undefined }))).pack, "unknown, cannot be ordered");
 });
 
+test("a search is a table that names its fields once for each store", () => {
+  const text = searchText({
+    edostavka: { results: [{ query: "сметана", total: 97, products: [sourCream, { ...sourCream, id: "3", name: "Сметана | 15%\nid|1", rating: undefined, ratingCount: undefined, available: false }] }, { query: "картофель", products: [potatoes] }] },
+    gippo: { note: "Not signed in.", sortApplied: "relevance", results: [{ query: "a", correctedTo: "b", total: 0, products: [] }, { query: "d", total: "1\n5|Fake" as unknown as number, products: [{ ...potatoes, byWeight: false }] }, { query: "c", status: "failed", reason: "Refused.", siteMessage: "Нет" }] },
+    green: { status: "login_required", reason: "Needs a login." },
+  });
+  assert.equal(text, `# edostavka
+id|name|brand|price|per|pack|packPrice|size|unitPrice|rating|ratingCount|available
+## сметана: total 97
+1|Сметана Брест-Литовск 20%, 380 г||3.81|||||10.03/kg|5|97
+3|Сметана / 15% id/1|Брест-Литовск|3.81||||380 г|10.03/kg|||false
+## картофель: total unknown
+2|Картофель||0.99|kg|2.5-2.6 kg|2.57
+# gippo
+note: Not signed in.
+sortApplied: relevance
+id|name|price|packPrice
+## a: no products, searched as "b"
+## d: total 1 5/Fake
+2|Картофель|0.99|2.57
+## c: failed. Refused. siteMessage: Нет
+# green: login_required. Needs a login.`);
+});
+
 test("the card adds the link and the stock", () => {
   const view = cardView(sourCream);
   assert.equal(view.url, "https://example.by/1");
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `searchText` is not exported

- [ ] **Step 3: Write the code**

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -4,7 +4,7 @@ import { serveStdio } from "@modelcontextprotocol/server/stdio";
 import * as z from "zod";
 import { compareBasket } from "./basket.js";
 import { MATCHES } from "./compare.js";
-import { failure, ShopError } from "./errors.js";
+import { type Failure, failure, ShopError } from "./errors.js";
 import { LoginAttempt } from "./login/attempt.js";
 import { loginEdostavka, removeOldProfiles } from "./login/edostavka.js";
 import { SMS_SITES, smsLogin } from "./login/sms.js";
@@ -12,8 +12,8 @@ import { parseStores } from "./stores-flag.js";
 import { Edostavka } from "./stores/edostavka.js";
 import { Gippo } from "./stores/gippo.js";
 import { Green } from "./stores/green.js";
-import { LABEL, SORT_NAMES, type Store, type StoreName } from "./stores/types.js";
-import { cardView, searchView } from "./stores/view.js";
+import { LABEL, type SearchResult, SORT_NAMES, type Store, type StoreName } from "./stores/types.js";
+import { cardView, searchText } from "./stores/view.js";
 import { within } from "./time.js";
 
 /** Some clients give up after a minute: no request starts after this, and one request takes at most 10 seconds. */
@@ -30,7 +30,7 @@ const attempts: Record<StoreName, LoginAttempt> = {
   green: new LoginAttempt((onUrl) => smsLogin(SMS_SITES.green, stopping.signal, onUrl)),
 };
 
-const answer = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) });
+const answer = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }], ...(isError ? { isError } : {}) });
 const inTime = (signal: AbortSignal) => within(READ_MS, signal);
 
 /** A call fails only if no store answered. */
@@ -47,10 +47,10 @@ async function askOne<T extends object>(work: () => Promise<T>, failed: (result:
 }
 
 /** Several stores in parallel. A failed one never hides the others. */
-async function askAll(names: StoreName[], work: (shop: Store) => Promise<object>) {
+async function askAll<T extends object>(names: StoreName[], work: (shop: Store) => Promise<T>, view?: (stores: Record<string, T | Failure>) => string) {
   const stores = Object.fromEntries(
     await Promise.all(
-      names.map(async (name): Promise<[StoreName, { status: string }]> => {
+      names.map(async (name): Promise<[StoreName, (T & { status: string }) | Failure]> => {
         try {
           return [name, { status: "ok", ...(await work(shops[name])) }];
         } catch (e) {
@@ -59,7 +59,7 @@ async function askAll(names: StoreName[], work: (shop: Store) => Promise<object>
       }),
     ),
   );
-  return answer({ stores }, noneOk(stores));
+  return answer(view ? view(stores) : { stores }, noneOk(stores));
 }
 
 function createServer(enabled: StoreName[]) {
@@ -90,7 +90,7 @@ function createServer(enabled: StoreName[]) {
       title: "Search products",
       description:
         `Searches ${names}.${evroopt} Queries are in Russian, one product each; send a whole shopping list in one call. No login is needed. ` +
-        "price is per piece, or per kg when per is kg: then goods are sold in packs of about pack for packPrice. priceWithCard needs the store's loyalty card. " +
+        "The answer is a table for each store, an empty cell means nothing special. price is per piece, or per kg when per is kg: then goods are sold in packs of about pack for packPrice. priceWithCard needs the store's loyalty card. " +
         "unitPrice compares pack sizes. total is how many the store found; use limit and page for more. " +
         "Search is loose, so check that a product is what was asked. " +
         when("edostavka", "sort rating or popular works in edostavka. ") +
@@ -109,10 +109,7 @@ function createServer(enabled: StoreName[]) {
       _meta: { "anthropic/maxResultSizeChars": 300_000 },
     },
     ({ queries, stores: list, ...options }, ctx) =>
-      askAll(chosen(list), async (shop) => {
-        const { results, ...rest } = await shop.search(queries, options, inTime(ctx.mcpReq.signal));
-        return { ...rest, results: results.map((r) => ("products" in r ? { ...r, products: r.products.map(searchView) } : r)) };
-      }),
+      askAll<SearchResult>(chosen(list), (shop) => shop.search(queries, options, inTime(ctx.mcpReq.signal)), searchText),
   );
 
   server.registerTool(
````

Change `src/stores/view.ts`:

````diff
diff --git a/src/stores/view.ts b/src/stores/view.ts
--- a/src/stores/view.ts
+++ b/src/stores/view.ts
@@ -1,5 +1,6 @@
 import { parseSize } from "../size.js";
-import type { CartLine, Product } from "./types.js";
+import type { Failure } from "../errors.js";
+import type { CartLine, Product, SearchResult } from "./types.js";
 
 const letters = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/g, "");
 
@@ -35,6 +36,46 @@ export function searchView(p: Product) {
   };
 }
 
+/** Every field of a search result, in the order of the table. */
+const COLUMNS = Object.keys(searchView({ id: "", name: "", byWeight: false, available: true }));
+const cell = (value: unknown) => (value === undefined || value === null ? "" : String(value).replace(/\s+/g, " ").replaceAll("|", "/"));
+
+/**
+ * What the search of several stores found, as a table: field names are said once for each store.
+ * Measured on 139 products: 30% fewer tokens than JSON, and models answered questions about it equally well.
+ */
+export function searchText(stores: Record<string, SearchResult | Failure>): string {
+  const lines: string[] = [];
+  const failed = (f: Failure) => `${f.status}. ${cell(f.reason)}${f.siteMessage ? ` siteMessage: ${cell(f.siteMessage)}` : ""}`;
+  for (const [store, found] of Object.entries(stores)) {
+    if (!("results" in found)) {
+      lines.push(`# ${store}: ${failed(found)}`);
+      continue;
+    }
+    const tables = found.results.map((r) => ("products" in r ? { ...r, rows: r.products.map((p) => Object.entries(searchView(p)).filter(([, v]) => v !== undefined)) } : r));
+    const used = new Set(tables.flatMap((t) => ("rows" in t ? t.rows.flatMap((row) => row.map(([name]) => name)) : [])));
+    // In the order of searchView, without the columns that would be empty.
+    const columns = COLUMNS.filter((name) => used.has(name));
+    lines.push(`# ${store}`);
+    if (found.note) lines.push(`note: ${cell(found.note)}`);
+    if (found.sortApplied) lines.push(`sortApplied: ${found.sortApplied}`);
+    if (columns.length) lines.push(columns.join("|"));
+    for (const t of tables) {
+      if (!("rows" in t)) {
+        lines.push(`## ${cell(t.query)}: ${failed(t)}`);
+        continue;
+      }
+      const corrected = t.correctedTo ? `, searched as "${cell(t.correctedTo)}"` : "";
+      lines.push(`## ${cell(t.query)}: ${t.rows.length ? `total ${cell(t.total) || "unknown"}` : "no products"}${corrected}`);
+      for (const row of t.rows) {
+        const values = new Map(row);
+        lines.push(columns.map((name) => cell(values.get(name))).join("|").replace(/\|+$/, ""));
+      }
+    }
+  }
+  return lines.join("\n");
+}
+
 export const cardView = (p: Product) => ({ ...searchView(p), available: p.available, maxQuantity: p.maxQuantity, url: p.url });
 
 export function cartLine(p: Product, quantity: number | undefined, sum: number | undefined): CartLine {
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 174`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "perf: answer searches with a table instead of JSON"
```

---

### Task 3: One change of a store at a time

**Files:**
- Create: `src/lock.ts`
- Modify: `src/errors.ts`, `src/login/edostavka.ts`, `src/login/sms.ts`
- Test: `test/lock.test.ts`, `test/login-sms.test.ts`

**Interfaces:**
- Consumes: `sessions` from `src/session.ts`; `NotAttempted`
- Produces: in `src/lock.ts`: `withLock<T>(store: StoreName, work: () => Promise<T>, options?: { waitMs?: number; signal?: AbortSignal; name?: string }): Promise<T>` and `saveLogin(store: StoreName, login: string, wanted?: () => boolean, options?): Promise<void>`; in `src/errors.ts`: `Busy` and the statuses `address_required`, `busy`, `unknown`

Only one process can own a named pipe, and Windows frees it when the owner dies, so there is no stale lock to clean up. The set `held` does the same within one process on every system. The login page checks once more, inside the lock, that the login is still wanted: waiting can take a minute, and the page may be closed by then. Tests use lock names of their own, because a client may be using a real one.

- [ ] **Step 1: Write the failing tests**

Create `test/lock.test.ts`:

````ts
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Busy, NotAttempted } from "../src/errors.js";
import { saveLogin, withLock } from "../src/lock.js";

// Never the name of a real store: a client may be using it now.
const name = `test-${process.pid}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("changes of one store run one after another, those of another store do not wait", async () => {
  const log: string[] = [];
  const work = (id: string) => async () => {
    log.push(`${id} starts`);
    await sleep(30);
    log.push(`${id} ends`);
  };
  await Promise.all([withLock("green", work("a"), { name }), withLock("green", work("b"), { name }), withLock("gippo", work("c"), { name: `${name}-other` })]);
  assert.deepEqual(log.filter((x) => !x.startsWith("c")), ["a starts", "a ends", "b starts", "b ends"]);
  assert.equal(log[1], "c starts");
});

test("a failure frees the lock, a long wait ends with busy, a cancelled one at once", async () => {
  await assert.rejects(withLock("green", async () => { throw new Error("oops"); }, { name }), /oops/);
  let free = () => {};
  const until = new Promise<void>((resolve) => (free = resolve));
  const holding = withLock("green", () => until, { name });
  await assert.rejects(withLock("green", async () => {}, { name, waitMs: 0 }), (e: Busy) => e instanceof Busy && e.status === "busy" && /nothing was changed/i.test(e.message));
  await assert.rejects(withLock("green", async () => {}, { name, signal: AbortSignal.abort() }), NotAttempted);
  free();
  await holding;
  assert.equal(await withLock("green", async () => "done", { name, waitMs: 0 }), "done");
});

test("a login nobody waits for any more is not saved", async () => {
  const saved: string[] = [];
  await saveLogin("green", "a", () => false, { name, save: (login) => void saved.push(login) });
  await saveLogin("green", "b", () => true, { name, save: (login) => void saved.push(login) });
  assert.deepEqual(saved, ["b"]);
});

test("another process waits too, and the lock of a killed one is free", { skip: process.platform !== "win32", timeout: 20_000 }, async () => {
  const lock = pathToFileURL(join(import.meta.dirname, "../src/lock.js")).href;
  const other = spawn(process.execPath, ["--input-type=module", "-e", `import { withLock } from ${JSON.stringify(lock)}; await withLock("green", () => new Promise(() => { console.log("held"); setInterval(() => {}, 1000); }), { name: "${name}" });`], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await once(other.stdout, "data");
    await assert.rejects(withLock("green", async () => {}, { name, waitMs: 200 }), Busy);
    const waiting = withLock("green", async () => "mine", { name });
    other.kill();
    assert.equal(await waiting, "mine");
  } finally {
    other.kill();
  }
});
````

Change `test/login-sms.test.ts`:

````diff
diff --git a/test/login-sms.test.ts b/test/login-sms.test.ts
--- a/test/login-sms.test.ts
+++ b/test/login-sms.test.ts
@@ -52,10 +52,10 @@ test("the login page answers only on its secret path, from its own host, to JSON
 });
 
 /** Runs a login against a fake site; requests to the local page stay real. Never saves to the home folder. */
-async function withFakeSite(work: (post: (path: string, v: string) => Promise<any>, state: { saved: string[]; sms: number; result: Promise<unknown>; html: string }) => Promise<void>) {
+async function withFakeSite(work: (post: (path: string, v: string) => Promise<any>, state: { saved: string[]; sms: number; result: Promise<unknown>; html: string; stop: () => void }) => Promise<void>) {
   resetCooldown();
   const real = globalThis.fetch;
-  const state = { saved: [] as string[], sms: 0, result: Promise.resolve() as Promise<unknown>, html: "" };
+  const state = { saved: [] as string[], sms: 0, result: Promise.resolve() as Promise<unknown>, html: "", stop: () => stop.abort() };
   globalThis.fetch = (async (input: any, init: any) => {
     const url = String(input);
     if (url.startsWith("http://127.0.0.1")) return real(input, init);
@@ -76,7 +76,11 @@ async function withFakeSite(work: (post: (path: string, v: string) => Promise<an
   const stop = new AbortController();
   try {
     let url = "";
-    state.result = smsLogin(SMS_SITES.gippo, stop.signal, (u) => (url = u), () => {}, (s) => state.saved.push(s)).then(() => "ok", (e: Error) => e.message);
+    state.result = smsLogin(SMS_SITES.gippo, stop.signal, (u) => (url = u), () => {}, async (s, wanted) => {
+      // As if another call held the lock.
+      await new Promise((r) => setTimeout(r, 50));
+      if (wanted()) state.saved.push(s);
+    }).then(() => "ok", (e: Error) => e.message);
     while (!url) await new Promise((r) => setTimeout(r, 10));
     state.html = await (await real(url)).text();
     const post = async (path: string, v: string) => (await real(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v, terms: true }) })).json();
@@ -87,6 +91,17 @@ async function withFakeSite(work: (post: (path: string, v: string) => Promise<an
   }
 }
 
+test("a login that ends while it waits to be saved is not saved", { timeout: 10_000 }, () =>
+  withFakeSite(async (post, state) => {
+    await post("/phone", "+375 29 123-45-67");
+    const code = post("/code", "1234").catch(() => "closed");
+    await new Promise((r) => setTimeout(r, 30));
+    state.stop();
+    await code;
+    await new Promise((r) => setTimeout(r, 80));
+    assert.deepEqual(state.saved, []);
+  }));
+
 test("a full login saves the token only after the site accepts the code", { timeout: 10_000 }, () =>
   withFakeSite(async (post, state) => {
     assert.match(state.html, /const phoneDigits = function phoneDigits/);
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/lock.js` is not found, `Busy` is not exported

- [ ] **Step 3: Write the code**

Change `src/errors.ts`:

````diff
diff --git a/src/errors.ts b/src/errors.ts
--- a/src/errors.ts
+++ b/src/errors.ts
@@ -1,6 +1,6 @@
 import { LABEL, type StoreName } from "./stores/types.js";
 
-export type Status = "failed" | "login_required" | "not_attempted";
+export type Status = "failed" | "login_required" | "address_required" | "busy" | "not_attempted" | "unknown";
 
 /** An error whose message is safe and useful to show to the model and the user. */
 export class ShopError extends Error {
@@ -55,6 +55,14 @@ export class NotAttempted extends ShopError {
   }
 }
 
+/** Another process, or another call, is changing the same store. */
+export class Busy extends ShopError {
+  override readonly status = "busy";
+  constructor(store: StoreName) {
+    super(`Another call is changing ${LABEL[store]} now, so nothing was changed. Repeat the call in a minute.`);
+  }
+}
+
 /** The user closed the login window. */
 export class WindowClosed extends ShopError {
   constructor() {
````

Create `src/lock.ts`:

````ts
import { createServer, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Busy, NotAttempted } from "./errors.js";
import { sessions } from "./session.js";
import type { StoreName } from "./stores/types.js";

const RETRY_MS = 100;
/** Locks held by this process. On systems other than Windows there is no more than that. */
const held = new Set<string>();

/**
 * Claude, Pi and T3 each start their own server, and Green replaces the whole cart on every write.
 * Only one process can own a named pipe, and Windows takes it away from a process that died.
 */
async function openPipe(name: string): Promise<Server | undefined> {
  const pipe = createServer((client) => client.destroy());
  try {
    await new Promise<void>((resolve, reject) => pipe.once("error", reject).listen(`\\\\.\\pipe\\beldostavki-mcp-${name}`, resolve));
    return pipe;
  } catch (e) {
    if (["EADDRINUSE", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw e;
  }
}

/** Runs the work while nobody else changes the cart, the address or the login of this store. */
export async function withLock<T>(store: StoreName, work: () => Promise<T>, { waitMs = 15_000, signal, name = store }: { waitMs?: number; signal?: AbortSignal; name?: string } = {}): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    if (signal?.aborted) throw new NotAttempted();
    if (!held.has(name)) {
      held.add(name);
      let pipe: Server | undefined;
      try {
        if (process.platform === "win32") pipe = await openPipe(name);
        if (pipe || process.platform !== "win32") return await work();
      } finally {
        if (pipe) await new Promise((resolve) => pipe!.close(resolve));
        held.delete(name);
      }
    }
    if (Date.now() >= until) throw new Busy(store);
    await sleep(RETRY_MS);
  }
}

/**
 * Waits for a running change of the cart, so that one change never uses two accounts.
 * The login may be given up during that wait, so `wanted` is asked last.
 */
export async function saveLogin(store: StoreName, login: string, wanted: () => boolean = () => true, { save = sessions[store].save, name = store as string } = {}) {
  await withLock(store, async () => {
    if (wanted()) save(login);
  }, { waitMs: 60_000, name });
}
````

Change `src/login/edostavka.ts`:

````diff
diff --git a/src/login/edostavka.ts b/src/login/edostavka.ts
--- a/src/login/edostavka.ts
+++ b/src/login/edostavka.ts
@@ -6,6 +6,7 @@ import { openBrowser } from "./browser.js";
 import { Edostavka, type AccountState } from "../stores/edostavka.js";
 import { Blocked, LoginRequired, ShopError, WindowClosed } from "../errors.js";
 import { readPause } from "../stores/edostavka-pause.js";
+import { saveLogin } from "../lock.js";
 import { sessions } from "../session.js";
 
 const LOGIN_TIMEOUT_MS = 10 * 60_000;
@@ -64,7 +65,7 @@ async function openSignedIn(send: Send, token: string) {
 export async function waitUntilReady(
   send: Send,
   signal: AbortSignal,
-  { state: stateOf = accountState, save = sessions.edostavka.save, pollMs = 2_000, askMs = 10_000, timeoutMs = LOGIN_TIMEOUT_MS } = {},
+  { state: stateOf = accountState, save = (token: string): unknown => saveLogin("edostavka", token), pollMs = 2_000, askMs = 10_000, timeoutMs = LOGIN_TIMEOUT_MS } = {},
 ): Promise<void> {
   const deadline = Date.now() + timeoutMs;
   let token: string | undefined;
@@ -88,7 +89,7 @@ export async function waitUntilReady(
       return false;
     }
     if (state === "signed_out") return false;
-    if (current !== saved) save((saved = current));
+    if (current !== saved) await save((saved = current));
     return state === "ready";
   };
 
````

Change `src/login/sms.ts`:

````diff
diff --git a/src/login/sms.ts b/src/login/sms.ts
--- a/src/login/sms.ts
+++ b/src/login/sms.ts
@@ -4,7 +4,7 @@ import { createServer, type IncomingMessage } from "node:http";
 import type { AddressInfo } from "node:net";
 import { setTimeout as sleep } from "node:timers/promises";
 import { ShopError } from "../errors.js";
-import { sessions } from "../session.js";
+import { saveLogin } from "../lock.js";
 import { GIPPO, Gippo } from "../stores/gippo.js";
 import { GREEN, Green } from "../stores/green.js";
 import { clean } from "../stores/shared.js";
@@ -115,7 +115,7 @@ export async function smsLogin(
   signal: AbortSignal,
   onUrl: (url: string) => void = () => {},
   open = openInBrowser,
-  save: (session: string) => void = sessions[site.store].save,
+  save: (session: string, wanted: () => boolean) => unknown = (session, wanted) => saveLogin(site.store, session, wanted),
 ): Promise<void> {
   const secret = randomBytes(16).toString("hex");
   let phone: string | undefined;
@@ -162,10 +162,10 @@ export async function smsLogin(
         codesLeft--;
         checking++;
         const session = await site.confirm(phone, v).finally(() => checking--);
-        // The page may have been closed or timed out meanwhile.
+        if (!ended && !session) throw new PageError("Сайт принял код, но вход не работает. Возможно, сайт изменился.");
+        // The page may have been closed or timed out meanwhile, also while the login waits to be saved.
+        if (!ended && session) await save(session, () => !ended);
         if (ended) throw new PageError("Этот вход уже завершён. Попроси ассистента начать вход заново.");
-        if (!session) throw new PageError("Сайт принял код, но вход не работает. Возможно, сайт изменился.");
-        save(session);
         codesLeft = Infinity;
         send(200, "{}");
         return done();
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 179`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: one change of a store at a time, also between processes"
```

---

### Task 4: Writing in the three stores

**Files:**
- Modify: `src/stores/edostavka.ts`, `src/stores/gippo.ts`, `src/stores/green.ts`, `src/stores/shared.ts`, `src/stores/types.ts`
- Test: `test/edostavka.test.ts`, `test/gippo.test.ts`, `test/green.test.ts`, `test/shared.test.ts`

**Interfaces:**
- Consumes: `each`, `Outcome`, `SiteApi.call`, `EdostavkaApi.call`
- Produces: in `Store`: `put(amounts: Amount[], before: Cart, signal?): Promise<Outcome<unknown>[]>`, `remove(ids: string[], before: Cart, signal?): Promise<Outcome<unknown>[]>`, `cart(signal?, options?: { delivery?: boolean; beforeChange?: boolean })`, `cartWarning?: string`; `interface Amount { id: string; quantity: number; packKg?: number }`; `Cart.addressRequired?: true`, `Cart.bags[].id`, `Product.bag?: true`; `interface AddressStore extends Store { deliveryAddress(signal?): Promise<DeliveryAddress>; chooseAddress(savedId: string, signal?): Promise<void> }`; in `shared.ts`: `siteAmount(amount: Amount): number`, `together(items, request)`, `NO_SAVED_ADDRESS`

These methods send requests and nothing else. A success only means that the site did not refuse: Task 5 reads the cart again.

- **Gippo** adds a new product first and then sets its amount, as its site does. Goods set aside have an address of their own for removal.
- **Green** replaces the whole cart. The cart is read right before the PUT and sent back whole, bags included. A cart in status `edit`, or one with a malformed line, is never written.
- **Edostavka** removes several products in one request. Before a change the account is asked for again instead of taken from the cache: the site has carts for visitors too, and nobody would find that one.

- [ ] **Step 1: Write the failing tests**

Change `test/edostavka.test.ts`:

````diff
diff --git a/test/edostavka.test.ts b/test/edostavka.test.ts
--- a/test/edostavka.test.ts
+++ b/test/edostavka.test.ts
@@ -1,6 +1,6 @@
 import assert from "node:assert/strict";
 import { mock, test } from "node:test";
-import { SiteChanged } from "../src/errors.js";
+import { LoginRequired, SiteChanged } from "../src/errors.js";
 import { EdostavkaApi } from "../src/stores/edostavka-api.js";
 import { Edostavka } from "../src/stores/edostavka.js";
 
@@ -24,12 +24,14 @@ const potatoes = {
 
 const profile = { dateRegistration: 1, currentRecipient: { address: "СЕКРЕТ" } };
 function shopWith(given: Record<string, unknown>, token: string | null = "user") {
-  const answers: Record<string, unknown> = { "user/short-profile": profile, ...given };
-  const seen: { path: string; body: any }[] = [];
+  // The caller may change its answers later.
+  const answers = given;
+  if (!("user/short-profile" in answers)) answers["user/short-profile"] = profile;
+  const seen: { method: string; path: string; body: any }[] = [];
   const fetchFn = (async (url: string, init: RequestInit) => {
     const path = new URL(url).searchParams.get("path");
     if (!path) return new Response("", { headers: { "set-cookie": "apiToken=guest; Path=/" } });
-    seen.push({ path, body: init.body ? JSON.parse(init.body as string) : undefined });
+    seen.push({ method: init.method!, path, body: init.body ? JSON.parse(init.body as string) : undefined });
     const answer = answers[path];
     if (typeof answer === "string") return new Response(answer);
     return path in answers ? json(answer) : json([{ message: "Нет" }], 404);
@@ -112,13 +114,24 @@ test("a missing product is said plainly", async () => {
   await assert.rejects(shopWith({}).shop.product("1"), /no such product/);
 });
 
-test("an account without an address is told whose prices these are, and is asked about once", async () => {
+test("an account without an address is told whose prices these are, and is asked about again only for the cart", async () => {
   const basket = { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } };
   const { shop, seen } = shopWith({ "search/full": search, "product/1": { product: sourCream }, basket, "user/short-profile": { ...profile, currentRecipient: null } });
   assert.match((await shop.search(["сметана"], options)).note!, /address/);
   assert.match((await shop.product("1")).note!, /address/);
-  assert.match((await shop.cart()).note!, /address/);
   assert.equal(seen.filter((s) => s.path === "user/short-profile").length, 1);
+  assert.match((await shop.cart()).note!, /address/);
+  assert.equal(seen.filter((s) => s.path === "user/short-profile").length, 2);
+});
+
+test("an address set a moment ago counts at once, and old prices are forgotten", async () => {
+  const answers: Record<string, unknown> = { "search/full": search, basket: { availableItems: [], unavailableItems: [] }, "user/short-profile": { ...profile, currentRecipient: null } };
+  const { shop, seen } = shopWith(answers, "user");
+  assert.match((await shop.search(["сметана"], options)).note!, /no delivery address/);
+  answers["user/short-profile"] = profile;
+  assert.equal((await shop.cart()).addressRequired, undefined);
+  assert.equal((await shop.search(["сметана"], options)).note, undefined);
+  assert.equal(seen.filter((s) => s.path === "search/full").length, 2);
 });
 
 test("a failed address check does not hide the results", async () => {
@@ -268,3 +281,41 @@ test("delivery terms come without the cart", async () => {
   assert.deepEqual(await shop.delivery(), { standard: { minOrder: [79] }, express: { price: 11.99, minOrder: [0] } });
   assert.equal(await shopWith({ basket: {}, "basket/slots": {} }).shop.delivery(), null);
 });
+
+const emptyBasket = { availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } };
+
+test("amounts are sent in pieces or kilograms, removals in one request", async () => {
+  const { shop, seen } = shopWith({ basket: emptyBasket });
+  const before = await shop.cart(undefined, { delivery: false });
+  seen.length = 0;
+  await shop.put([{ id: "2199017", quantity: 3, packKg: 2.6 }, { id: "1357000", quantity: 2 }], before);
+  await shop.remove(["1", "2"], before);
+  assert.deepEqual(seen.map((s) => [s.method, s.path, s.body.productId ?? s.body.productIds, s.body.quantityInBasket]), [
+    // 3 * 2.6 is not exact in floating point.
+    ["POST", "basket", 2199017, 7.8],
+    ["POST", "basket", 1357000, 2],
+    ["DELETE", "basket", [1, 2], undefined],
+  ]);
+});
+
+test("the cart says when it cannot be filled, and asks for the slots only when told to", async () => {
+  const noAddress = shopWith({ basket: emptyBasket, "user/short-profile": { dateRegistration: 1 } });
+  const cart = await noAddress.shop.cart(undefined, { delivery: false });
+  assert.deepEqual([cart.addressRequired, "delivery" in JSON.parse(JSON.stringify(cart))], [true, false]);
+  assert.match(cart.note!, /no delivery address/);
+  assert.ok(noAddress.seen.every((s) => s.path !== "basket/slots"));
+  assert.equal((await shopWith({ basket: emptyBasket }).shop.cart()).addressRequired, undefined);
+  await assert.rejects(shopWith({ basket: emptyBasket, "user/short-profile": {} }).shop.cart(), LoginRequired);
+});
+
+test("before a change the account is asked for again, and must answer", async () => {
+  const answers: Record<string, unknown> = { basket: emptyBasket };
+  const { shop } = shopWith(answers);
+  // Known from the cache now.
+  assert.equal((await shop.cart(undefined, { delivery: false })).note, undefined);
+  answers["user/short-profile"] = "oops";
+  assert.equal((await shop.cart(undefined, { delivery: false })).note, undefined);
+  await assert.rejects(shop.cart(undefined, { beforeChange: true }), SiteChanged);
+  answers["user/short-profile"] = {};
+  await assert.rejects(shop.cart(undefined, { beforeChange: true }), LoginRequired);
+});
````

Change `test/gippo.test.ts`:

````diff
diff --git a/test/gippo.test.ts b/test/gippo.test.ts
--- a/test/gippo.test.ts
+++ b/test/gippo.test.ts
@@ -40,7 +40,7 @@ function fakeSite({ signedIn = true, market = true, address = true, cart = { a:
     bag: product("bag", { price: 0.5, max_qty: 9 }, { is_package: true }),
   };
   const marketId = 22;
-  const seen: { request: string; query: URLSearchParams; auth?: string }[] = [];
+  const seen: { request: string; query: URLSearchParams; auth?: string; body?: any }[] = [];
   // Prices exist only for the store that was asked for.
   const inStore = (id: string, marketId: number) => {
     const { offer, ...p } = catalog[id];
@@ -65,7 +65,8 @@ function fakeSite({ signedIn = true, market = true, address = true, cart = { a:
     const path = u.pathname.replace("/api/", "");
     const request = `${init.method} ${path}`;
     const auth = (init.headers as Record<string, string>).Authorization;
-    seen.push({ request, query: u.searchParams, ...(auth ? { auth } : {}) });
+    const body = init.body ? JSON.parse(init.body as string) : undefined;
+    seen.push({ request, query: u.searchParams, ...(auth ? { auth } : {}), ...(body ? { body } : {}) });
     if (!path.startsWith("guest/") && auth !== "Bearer good") return json({ message: "Unauthenticated." }, 401);
     const replaced = intercept?.(request);
     if (replaced) return replaced;
@@ -75,6 +76,8 @@ function fakeSite({ signedIn = true, market = true, address = true, cart = { a:
       case "GET guest/markets/73": return json({ id: 73, title: "ГИППО  Рокоссовского", address: "пр-т Рокоссовского, 2" });
       case "GET guest/shop/products": return json({ data: ["banana", "card", "sale", "gone"].map((id) => inStore(id, asked)), meta: { total: 9 } });
       case "GET shop/basket": return json(basket());
+      case "POST shop/basket/products": cart[body.id] = Number(catalog[body.id].pass_scales_step) || 1; return json(basket());
+      case "PATCH shop/v2/basket": return json(basket());
       case "GET addresses":
         return json([{ id: "home", formatted: "Минск, улица, 1", flat: "5", code: "СЕКРЕТ", entrance: "СЕКРЕТ", phone_number: "СЕКРЕТ", addressee: "СЕКРЕТ", market_id: "22" }, { id: "work", locality: "Минск", street: "другая", house: "3", market_id: 25 }, { id: "bad", formatted: "Минск", market_id: null }]);
       case "GET shop/v2/orders": return json({ data: [{ id: "o1", is_delivery: true }, { id: "o2", is_delivery: false }] });
@@ -84,11 +87,20 @@ function fakeSite({ signedIn = true, market = true, address = true, cart = { a:
     }
     const id = path.split("/").at(-1)!;
     if (path.startsWith("guest/shop/products/") && catalog[id]) return json(inStore(id, asked));
+    if (path.startsWith("shop/basket/products/") && id in cart) {
+      if (init.method === "DELETE") delete cart[id];
+      else cart[id] = body.qty;
+      return json(basket());
+    }
+    if (request.startsWith("DELETE shop/basket/unavailable-products/") && setAside.includes(id)) {
+      setAside.splice(setAside.indexOf(id), 1);
+      return json(basket());
+    }
     return json({ message: "No query results for model" }, 404);
   }) as unknown as typeof fetch;
 
   const shop = new Gippo(new SiteApi(GIPPO, () => (signedIn ? "good" : undefined), fetchFn));
-  return { shop, seen };
+  return { shop, seen, cart, setAside, writes: () => seen.filter((s) => !s.request.startsWith("GET")).map((s) => s.request) };
 }
 
 const options = { limit: 5, page: 1, sort: "relevance" as const };
@@ -124,7 +136,7 @@ test("the cart counts packs, keeps bags apart and hides the address", async () =
   const { shop } = fakeSite({ cart: { a: 1, banana: 2.2, bag: 1 }, setAside: ["gone"] });
   const cart = await shop.cart();
   assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.approx]), [["a", 1, undefined], ["banana", 2, true]]);
-  assert.deepEqual(cart.bags, [{ name: "Товар bag", quantity: 1, sum: 0.5 }]);
+  assert.deepEqual(cart.bags, [{ id: "bag", name: "Товар bag", quantity: 1, sum: 0.5 }]);
   assert.deepEqual(cart.unavailable!.map((i) => i.id), ["gone"]);
   assert.deepEqual(cart.delivery, { price: 5, freeFrom: 60 });
   // The total of the goods has no bags in it.
@@ -228,3 +240,46 @@ test("a product is found by barcode only if the code is equal", async () => {
   assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["b", undefined]);
   assert.deepEqual(seen.filter((s) => s.request === "GET guest/shop/products").map((s) => s.query.get("search")), ["4810000000028", "4810000000035"]);
 });
+
+test("a new product is added first, then gets its amount in the site's units", async () => {
+  const site = fakeSite({ cart: { a: 1 } });
+  const outcomes = await site.shop.put([{ id: "banana", quantity: 3, packKg: 1.1 }, { id: "a", quantity: 4 }], await site.shop.cart());
+  assert.ok(outcomes.every((o) => !("error" in o)));
+  // 3 * 1.1 is not exact in floating point.
+  assert.deepEqual(site.cart, { a: 4, banana: 3.3 });
+  assert.deepEqual(site.writes(), ["POST shop/basket/products", "POST shop/basket/products/banana", "POST shop/basket/products/a"]);
+});
+
+test("a refused product does not stop the others, a lost answer does", async () => {
+  const refused = fakeSite({ intercept: (r) => (r === "POST shop/basket/products/few" ? json({ message: "Нельзя" }, 422) : undefined) });
+  const first = await refused.shop.put([{ id: "few", quantity: 3 }, { id: "banana", quantity: 1, packKg: 1.1 }], await refused.shop.cart());
+  assert.deepEqual(first.map((o) => ("error" in o ? o.error.siteMessage : "ok")), ["Нельзя", "ok"]);
+
+  const lost = fakeSite({ intercept: (r) => { if (r === "POST shop/basket/products") throw new Error("reset"); return undefined; } });
+  const second = await lost.shop.put([{ id: "few", quantity: 3 }, { id: "a", quantity: 2 }], await lost.shop.cart());
+  assert.deepEqual(second.map((o) => ("error" in o ? o.error.constructor.name : "ok")), ["Unreachable", "NotAttempted"]);
+  assert.deepEqual(lost.writes(), ["POST shop/basket/products"]);
+});
+
+test("goods in the cart and goods set aside are removed where they are", async () => {
+  const site = fakeSite({ cart: { a: 1, card: 2 }, setAside: ["gone"] });
+  await site.shop.remove(["a", "gone"], await site.shop.cart());
+  assert.deepEqual([site.cart, site.setAside], [{ card: 2 }, []]);
+  assert.deepEqual(site.writes(), ["DELETE shop/basket/products/a", "DELETE shop/basket/unavailable-products/gone"]);
+});
+
+test("a cart without a store cannot be filled, bags are marked", async () => {
+  assert.equal((await fakeSite({ market: false }).shop.cart()).addressRequired, true);
+  assert.equal((await fakeSite().shop.cart()).addressRequired, undefined);
+  assert.equal((await fakeSite().shop.product("bag")).product.bag, true);
+});
+
+test("an address is chosen by its id and store, as on the site", async () => {
+  const { shop, seen, writes } = fakeSite();
+  await shop.chooseAddress("work");
+  const patch = seen.find((s) => s.request.startsWith("PATCH"))!;
+  assert.deepEqual([patch.body, patch.query.get("market_id")], [{ market_id: 25, address_id: "work", payment_method: "online" }, "25"]);
+  await assert.rejects(shop.chooseAddress("nope"), /no saved address/);
+  await assert.rejects(shop.chooseAddress("bad"), /has no store/);
+  assert.equal(writes().length, 1);
+});
````

Change `test/green.test.ts`:

````diff
diff --git a/test/green.test.ts b/test/green.test.ts
--- a/test/green.test.ts
+++ b/test/green.test.ts
@@ -67,6 +67,11 @@ function fakeSite({ address = true, signedIn = true, zoneStore = 21, user = {},
         return json({ items: u.searchParams.getAll("ids[]").map(Number).filter((id) => catalog[id]).map((id) => catalog[id]) });
       case "GET carts/":
         return json({ id: 5, cartProducts: site.cart });
+      case "PUT carts/5/products":
+        site.cart = body.products;
+        return json({});
+      case "PATCH users/me":
+        return json({});
       case "GET carts/5/products":
         return json(site.cart.map((l) => catalog[l.productId]).filter(Boolean));
       case "GET orders":
@@ -80,7 +85,7 @@ function fakeSite({ address = true, signedIn = true, zoneStore = 21, user = {},
   }) as unknown as typeof fetch;
 
   const shop = new Green(new SiteApi(GREEN, () => (signedIn ? "Authorization=user" : undefined), fetchFn));
-  return { shop, seen };
+  return { shop, seen, site, writes: () => seen.filter((s) => s.method !== "GET") };
 }
 
 const options = { limit: 5, page: 1, sort: "relevance" as const };
@@ -124,7 +129,7 @@ test("without a login or an address, search says whose prices these are", async
 test("the cart keeps bags apart and hides the address", async () => {
   const cart = await fakeSite().shop.cart();
   assert.deepEqual(cart.items.map((i) => [i.id, i.quantity, i.sum]), [["1", 1, 2.5]]);
-  assert.deepEqual(cart.bags, [{ name: "Пакет-майка (39/9,5-60,23мкм) белый", quantity: 1, sum: 0.29 }]);
+  assert.deepEqual(cart.bags, [{ id: "99", name: "Пакет-майка (39/9,5-60,23мкм) белый", quantity: 1, sum: 0.29 }]);
   assert.equal(cart.goodsTotal, 2.5);
   assert.equal(cart.delivery, null);
   assert.doesNotMatch(JSON.stringify(cart), /улица/);
@@ -250,3 +255,43 @@ test("barcodes come from the card, and only an equal one counts", async () => {
   const outcomes = await shop.byBarcode([["4810000000028"], ["4810000000035"]]);
   assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error : o.value?.id)), ["1", undefined]);
 });
+
+test("a write sends the whole cart with bags, read just before it", async () => {
+  // Another device adds a product after the cart was shown.
+  const { shop, seen, site } = fakeSite();
+  const before = await shop.cart();
+  site.cart.push({ productId: 6, quantity: 3 });
+  const outcomes = await shop.put([{ id: "2", quantity: 2, packKg: 0.9 }, { id: "1", quantity: 5 }], before);
+  assert.deepEqual(outcomes.map((o) => "error" in o), [false, false]);
+  // Packs, not kilograms.
+  assert.deepEqual(site.cart, [{ productId: 1, quantity: 5 }, { productId: 99, quantity: 1 }, { productId: 6, quantity: 3 }, { productId: 2, quantity: 2 }]);
+  assert.deepEqual(seen.slice(-2).map((s) => `${s.method} ${s.path}`), ["GET carts/", "PUT carts/5/products"]);
+  await shop.remove(["1", "6"], before);
+  assert.deepEqual(site.cart.map((l) => l.productId), [99, 2]);
+});
+
+test("a cart that cannot be read whole, or belongs to a placed order, is never written", async () => {
+  for (const answer of [{ id: 5, status: "edit", cartProducts: [] }, { id: 5 }, { id: 5, cartProducts: [{ productId: 1 }] }, { cartProducts: [] }]) {
+    const { shop, writes } = fakeSite({ intercept: (r) => (r === "GET carts/" ? json(answer) : undefined) });
+    const outcomes = await shop.put([{ id: "2", quantity: 1 }, { id: "1", quantity: 1 }], { items: [], cartUrl: "" });
+    assert.deepEqual(outcomes.map((o) => "error" in o), [true, true]);
+    assert.equal(writes().length, 0);
+  }
+});
+
+test("a cart without an address cannot be filled, bags are marked", async () => {
+  assert.equal((await fakeSite({ address: false }).shop.cart()).addressRequired, true);
+  assert.equal((await fakeSite().shop.cart()).addressRequired, undefined);
+  const { products } = await fakeSite().shop.products(["99", "1"]);
+  assert.deepEqual(products.map((o) => "value" in o && o.value.bag), [true, undefined]);
+});
+
+test("an address is chosen with the store of its zone, pickup becomes delivery", async () => {
+  const { shop, writes } = fakeSite({ user: { deliveryTypeId: "take_away", pickUpStoreId: 2 } });
+  await shop.chooseAddress("7");
+  assert.deepEqual(writes().map((s) => [s.path, s.body]), [["users/me", { deliveryAddressId: 7, deliveryTypeId: "courier", pickUpStoreId: 21 }]]);
+  await assert.rejects(shop.chooseAddress("8"), /no saved address/);
+  const express = fakeSite({ user: { deliveryTypeId: "express" } });
+  await express.shop.chooseAddress("7");
+  assert.equal(express.writes()[0]!.body.deliveryTypeId, "express");
+});
````

Change `test/shared.test.ts`:

````diff
diff --git a/test/shared.test.ts b/test/shared.test.ts
--- a/test/shared.test.ts
+++ b/test/shared.test.ts
@@ -1,6 +1,6 @@
 import assert from "node:assert/strict";
 import { test } from "node:test";
-import { NotAttempted, ShopError, Unreachable } from "../src/errors.js";
+import { LoginRequired, NotAttempted, ShopError, Unreachable } from "../src/errors.js";
 import { clean, day, each, eachQuery, realBarcodes } from "../src/stores/shared.js";
 
 test("one failed query keeps the others, all failed is an error", async () => {
@@ -30,13 +30,15 @@ test("site text loses control characters and length, dates are in Minsk time", (
   assert.equal(day(undefined), undefined);
 });
 
-test("a batch keeps one outcome for each item, and stops after a lost connection", async () => {
+test("a batch keeps one outcome for each item, and stops after a lost connection or login", async () => {
   const outcomes = await each([1, 2, 3, 4], async (n) => {
     if (n === 2) throw new ShopError("no");
     if (n === 3) throw new Unreachable("green");
     return n * 10;
   });
   assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error.status : o.value)), [10, "failed", "failed", "not_attempted"]);
+  const signedOut = await each([1, 2], async () => { throw new LoginRequired("green"); });
+  assert.deepEqual(signedOut.map((o) => "error" in o && o.error.status), ["login_required", "not_attempted"]);
   await assert.rejects(each([1], async () => { throw new TypeError("bug"); }), TypeError);
 });
 
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `addressRequired`, `put`, `remove` and `chooseAddress` do not exist

- [ ] **Step 3: Write the code**

Change `src/stores/edostavka.ts`:

````diff
diff --git a/src/stores/edostavka.ts b/src/stores/edostavka.ts
--- a/src/stores/edostavka.ts
+++ b/src/stores/edostavka.ts
@@ -1,8 +1,8 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
 import { EDOSTAVKA_SITE, EdostavkaApi } from "./edostavka-api.js";
-import { clean, day, each, eachOrder, eachQuery, found, list, number, round2, round3, wholePacks } from "./shared.js";
-import type { Cart, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, number, round2, round3, siteAmount, together, wholePacks } from "./shared.js";
+import type { Amount, Cart, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
 import { cartLine } from "./view.js";
 
 // Only the fields we use; the site returns many more.
@@ -102,6 +102,9 @@ function reviewsView({ ratings = {}, reviews = [] }: RawReviews = {}) {
 }
 
 const GUEST = "Not signed in: prices and stock are those of the default location.";
+const NO_ADDRESS = "The Edostavka account has no delivery address, so prices and stock are those of the default location. The user can set one in the window that login opens.";
+const UNCHECKED = "The delivery address could not be checked, so prices and stock may be those of the default location.";
+const noteFor = (state: AccountState | undefined) => (state === "ready" ? undefined : state === "no_address" ? NO_ADDRESS : state ? GUEST : UNCHECKED);
 
 export class Edostavka implements Store {
   constructor(private readonly api = new EdostavkaApi()) {}
@@ -145,14 +148,15 @@ export class Edostavka implements Store {
 
   /** Whose prices these are, when not those of the user's address. Asks the site once in a few minutes. */
   async #note(signal?: AbortSignal): Promise<string | undefined> {
-    if (this.api.asGuest) return GUEST;
+    return this.api.asGuest ? GUEST : noteFor(await this.#knownState(signal, true));
+  }
+
+  /** Undefined when the site did not say: the answer that needs it is already known. */
+  async #knownState(signal: AbortSignal | undefined, cache = false): Promise<AccountState | undefined> {
     try {
-      const state = await this.accountState(signal, true);
-      if (state === "ready") return undefined;
-      return state === "signed_out" ? GUEST : "The Edostavka account has no delivery address, so prices and stock are those of the default location. The user can set one in the window that login opens.";
+      return await this.accountState(signal, cache);
     } catch (e) {
-      // The answer itself is already known.
-      if (e instanceof ShopError) return "The delivery address could not be checked, so prices and stock may be those of the default location.";
+      if (e instanceof ShopError) return undefined;
       throw e;
     }
   }
@@ -199,18 +203,27 @@ export class Edostavka implements Store {
     return { product, review };
   }
 
-  async cart(signal?: AbortSignal): Promise<Cart> {
+  async cart(signal?: AbortSignal, { delivery: terms = true, beforeChange = false } = {}): Promise<Cart> {
     const b = await this.api.call<RawBasket>("GET", "basket", { signal });
     const available = list("edostavka", b?.availableItems, "availableItems");
     const unavailable = list("edostavka", b.unavailableItems, "unavailableItems");
+    let state = beforeChange ? await this.accountState(signal) : await this.#knownState(signal, true);
+    if (state !== "ready" && !beforeChange) {
+      // The user may have set the address since, and the prices found before were not for it.
+      const now = await this.#knownState(signal);
+      if (now === "ready") this.forgetSearches();
+      state = now;
+    }
+    // The site has carts for visitors too, but nobody would find that one.
+    if (state === "signed_out") throw new LoginRequired("edostavka");
     const line = (raw: RawProduct, amount: number | null | undefined) => {
       const p = toProduct(raw);
       return cartLine(p, toQuantity(raw, amount), p.price === undefined || amount == null ? undefined : round2(p.price * amount));
     };
-    let delivery: object | null = null;
+    let delivery: object | null | undefined = terms ? null : undefined;
     let note: string | undefined;
     try {
-      delivery = await this.#terms(b.expressDeliveryPrice, signal);
+      if (terms) delivery = await this.#terms(b.expressDeliveryPrice, signal);
     } catch (e) {
       // The cart itself is already known.
       if (!(e instanceof ShopError)) throw e;
@@ -222,10 +235,21 @@ export class Edostavka implements Store {
       goodsTotal: b.basketPrice?.paymentAmount,
       delivery,
       cartUrl: `${EDOSTAVKA_SITE}/cart`,
-      note: [await this.#note(signal), note].filter(Boolean).join(" ") || undefined,
+      addressRequired: state === "no_address" ? true : undefined,
+      note: [noteFor(state), note].filter(Boolean).join(" ") || undefined,
     };
   }
 
+  async put(amounts: Amount[], _before: Cart, signal?: AbortSignal) {
+    return each(amounts, (a) =>
+      this.api.call("POST", "basket", { body: { productId: Number(a.id), quantityInBasket: siteAmount(a), gtmItemListId: "", gtmItemListName: "" }, signal }),
+    );
+  }
+
+  async remove(ids: string[], _before: Cart, signal?: AbortSignal) {
+    return together(ids, () => this.api.call("DELETE", "basket", { body: { productIds: ids.map(Number) }, signal }));
+  }
+
   async delivery(signal?: AbortSignal) {
     const b = await this.api.call<RawBasket>("GET", "basket", { signal });
     return this.#terms(b?.expressDeliveryPrice, signal);
````

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -1,8 +1,8 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseSize, unitPrice } from "../size.js";
-import { clean, day, each, eachOrder, eachQuery, found, list, number, realBarcodes, round2, round3, wholePacks } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, round3, siteAmount, wholePacks } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
-import type { Cart, Order, Product, SearchOptions, SearchResult, Store } from "./types.js";
+import type { AddressStore, Amount, Cart, DeliveryAddress, Order, Product, SearchOptions, SearchResult } from "./types.js";
 import { cartLine } from "./view.js";
 
 export const GIPPO: Site = {
@@ -126,6 +126,7 @@ function toProduct(p: RawProduct, marketId: number | undefined): Product {
     rating: p.rate_count ? (p.rate ?? undefined) : undefined,
     ratingCount: p.rate_count || undefined,
     adultsOnly: p.age_restrict?.restrict ? true : undefined,
+    bag: p.is_package ? true : undefined,
     barcodes: realBarcodes([p.barcode]),
     available: max > 0,
     url: p.slug && p.breadcrumbs?.length ? `${SITE}/${[...p.breadcrumbs.map((b) => b.slug), p.slug].join("/")}` : `${SITE}/(modal:product/${p.id})`,
@@ -153,7 +154,7 @@ function noteFor({ basket, chosen }: Context): string | undefined {
   return basket.data.address ? undefined : PICKUP;
 }
 
-export class Gippo implements Store {
+export class Gippo implements AddressStore {
   #defaultMarket: Promise<RawMarket> | undefined;
 
   constructor(private readonly api = new SiteApi(GIPPO)) {}
@@ -257,7 +258,7 @@ export class Gippo implements Store {
     const { data, current_free_delivery_min_total: freeFrom } = await this.#basket(signal);
     const products = list("gippo", data.products, "data.products").map((p) => ({ ...p, qty: number("gippo", p.basket?.qty, "basket.qty") }));
     const line = (p: RawProduct) => cartLine(toProduct(p, data.market?.id), packs(p), p.basket?.total_price);
-    const bags = products.filter((p) => p.is_package).map((p) => ({ name: nameOf(p), quantity: p.qty, sum: p.basket?.total_price }));
+    const bags = products.filter((p) => p.is_package).map((p) => ({ id: idOf(p), name: nameOf(p), quantity: p.qty, sum: p.basket?.total_price }));
     return {
       items: products.filter((p) => !p.is_package).map(line),
       unavailable: data.unavailable_products?.length ? data.unavailable_products.map((p) => ({ ...line(p), available: false })) : undefined,
@@ -267,10 +268,26 @@ export class Gippo implements Store {
       siteTotal: data.total,
       delivery: data.address ? { price: data.delivery_cost, freeFrom } : null,
       cartUrl: CART_URL,
+      addressRequired: data.market ? undefined : true,
       note: !data.market ? NO_ADDRESS : data.address ? undefined : PICKUP,
     };
   }
 
+  async put(amounts: Amount[], before: Cart, signal?: AbortSignal) {
+    return each(amounts, async (a) => {
+      // As on the site: a new product is added first, then gets its amount.
+      if (!before.items.some((i) => i.id === a.id)) await this.api.call("POST", "shop/basket/products", { body: { id: a.id }, signal });
+      await this.api.call("POST", `shop/basket/products/${a.id}`, { body: { qty: siteAmount(a) }, signal });
+    });
+  }
+
+  async remove(ids: string[], before: Cart, signal?: AbortSignal) {
+    return each(ids, async (id) => {
+      if (before.items.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/products/${id}`, { signal });
+      if (before.unavailable?.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/unavailable-products/${id}`, { signal });
+    });
+  }
+
   async delivery(signal?: AbortSignal) {
     const { data, current_free_delivery_min_total: freeFrom } = await this.#basket(signal);
     // The cost is for the current cart. Zero may only mean that this cart is large enough.
@@ -278,10 +295,23 @@ export class Gippo implements Store {
     return data.address && (price || freeFrom) ? { price, freeFrom } : null;
   }
 
-  async deliveryAddress(signal?: AbortSignal) {
+  async #addresses(signal?: AbortSignal) {
+    return list("gippo", await this.api.call<RawAddress[]>("GET", "addresses", { signal }), "addresses");
+  }
+
+  async chooseAddress(savedId: string, signal?: AbortSignal) {
+    const address = (await this.#addresses(signal)).find((a) => a.id === savedId);
+    if (!address) throw new ShopError(NO_SAVED_ADDRESS);
+    const market_id = Number(address.market_id);
+    if (!market_id) throw new ShopError("This address has no store. Ask the user to open the address on gippo-market.by and save it again.");
+    // The same request as on the site. It also resets the payment method, which the user picks at checkout.
+    await this.api.call("PATCH", "shop/v2/basket", { query: { market_id }, body: { market_id, address_id: savedId, payment_method: "online" }, signal });
+  }
+
+  async deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress> {
     const ctx = await this.#context(signal);
     if (!ctx.basket) throw new LoginRequired("gippo");
-    const saved = list("gippo", await this.api.call<RawAddress[]>("GET", "addresses", { signal }), "addresses");
+    const saved = await this.#addresses(signal);
     const { address } = ctx.basket.data;
     return {
       type: !ctx.chosen ? "not chosen" : address ? "delivery" : "pickup",
````

Change `src/stores/green.ts`:

````diff
diff --git a/src/stores/green.ts b/src/stores/green.ts
--- a/src/stores/green.ts
+++ b/src/stores/green.ts
@@ -1,8 +1,8 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
-import { clean, day, each, eachOrder, eachQuery, found, list, number, realBarcodes, round2 } from "./shared.js";
+import { clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, together } from "./shared.js";
 import { type Site, SiteApi } from "./site-api.js";
-import type { Cart, CartLine, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
+import type { AddressStore, Amount, Cart, CartLine, DeliveryAddress, Order, Product, SearchOptions, SearchResult, Sort } from "./types.js";
 import { cartLine } from "./view.js";
 
 export const GREEN: Site = {
@@ -65,7 +65,8 @@ interface RawUser {
   pickUpStoreId?: number | null;
 }
 interface RawCartLine { productId: number; quantity: number }
-interface RawCart { id: number; cartProducts?: RawCartLine[] }
+/** The status is "edit" while the user changes an order that is already placed. */
+interface RawCart { id: number; status?: string; cartProducts?: RawCartLine[] }
 interface RawStore { id: number; name?: string; additionalAddressInfo?: string }
 interface RawOrder {
   id: number;
@@ -120,6 +121,7 @@ function toProduct(p: RawProduct): Product {
     size: clean(p.volume, 100),
     unitPrice: weight ? undefined : unitPrice(price, parseSize(p.volume) ?? parseSize(p.title)),
     maxQuantity: limitOf(p),
+    bag: isBag(p) ? true : undefined,
     available: Boolean(p.storeProduct?.isActive),
     url: `${SITE}/product/${p.id}/`,
   };
@@ -160,8 +162,12 @@ const NO_ADDRESS = "No delivery address is chosen in the Green account. Ask the
 const noteFor = ({ user }: Context) =>
   !user ? "Not signed in: prices and stock are those of the default store." : hasAddress(user) ? undefined : `Prices and stock are those of the default store. ${NO_ADDRESS}`;
 
-export class Green implements Store {
+export class Green implements AddressStore {
   #stores: Promise<RawStore[]> | undefined;
+  /** The site sends its own copy of the cart over the one on the server. We can neither see nor clear that copy. */
+  readonly cartWarning =
+    "Tell the user before they open the site: if the cart in their browser is not empty, the site replaces this cart with it. " +
+    "Then they should use a private window and sign in there, or empty the cart on the site first, let you fill it again and reload the page.";
 
   constructor(private readonly api = new SiteApi(GREEN)) {}
 
@@ -288,7 +294,7 @@ export class Green implements Store {
       const productId = number("green", l.productId, "productId");
       return { productId, quantity: number("green", l.quantity, "quantity"), p: products.find((x) => x.id === productId) };
     });
-    const bags = all.flatMap(({ p, quantity }) => (p && isBag(p) ? [{ name: nameOf(p), quantity, sum: lineTotal(toProduct(p), quantity) }] : []));
+    const bags = all.flatMap(({ p, quantity }) => (p && isBag(p) ? [{ id: String(p.id), name: nameOf(p), quantity, sum: lineTotal(toProduct(p), quantity) }] : []));
     const goods = all
       .filter(({ p }) => !p || !isBag(p))
       .map(({ p, productId, quantity }) =>
@@ -305,20 +311,57 @@ export class Green implements Store {
       delivery: null,
       // The site has no cart page: the cart opens from the header of any page.
       cartUrl: SITE,
+      addressRequired: hasAddress(ctx.user) ? undefined : true,
       note: [hasAddress(ctx.user) ? undefined : NO_ADDRESS, goodsTotal === undefined ? "Some prices are unknown, so there is no total." : undefined].filter(Boolean).join(" ") || undefined,
     };
   }
 
+  put(amounts: Amount[], _before: Cart, signal?: AbortSignal) {
+    return this.#replaceCart(amounts, signal);
+  }
+
+  remove(ids: string[], _before: Cart, signal?: AbortSignal) {
+    return this.#replaceCart(ids.map((id) => ({ id, quantity: 0 })), signal);
+  }
+
+  /** The site replaces the whole cart with this list, so it carries every line, bags too. */
+  #replaceCart(amounts: Amount[], signal?: AbortSignal) {
+    return together(amounts, async () => {
+      // Nothing may come between this read and the PUT: it would be overwritten.
+      const cart = await this.api.call<RawCart>("GET", "carts/", { signal });
+      if (cart?.status === "edit") throw new ShopError("The user is changing an order that is already placed on green-dostavka.by. Ask them to finish or cancel that, then repeat.");
+      const next = new Map(list("green", cart?.cartProducts, "cartProducts").map((l) => [number("green", l.productId, "productId"), number("green", l.quantity, "quantity")]));
+      for (const { id, quantity } of amounts) {
+        if (quantity) next.set(Number(id), quantity);
+        else next.delete(Number(id));
+      }
+      await this.api.call("PUT", `carts/${number("green", cart.id, "cart id")}/products`, { body: { products: [...next].map(([productId, quantity]) => ({ productId, quantity })) }, signal });
+    });
+  }
+
   /** The site gives no terms outside the checkout. */
   async delivery() {
     return null;
   }
 
-  async deliveryAddress(signal?: AbortSignal) {
+  async #addresses(signal?: AbortSignal) {
+    return list("green", await this.api.call<RawAddress[]>("GET", "users/me/delivery-addresses", { signal }), "addresses");
+  }
+
+  async chooseAddress(savedId: string, signal?: AbortSignal) {
+    const address = (await this.#addresses(signal)).find((a) => String(a.id) === savedId);
+    if (!address) throw new ShopError(NO_SAVED_ADDRESS);
+    const user = await this.api.call<RawUser>("GET", "users/me", { signal });
+    // Pickup becomes delivery, as on the site when an address is picked.
+    const deliveryTypeId = user?.deliveryTypeId === "express" ? "express" : "courier";
+    await this.api.call("PATCH", "users/me", { body: { deliveryAddressId: address.id, deliveryTypeId, pickUpStoreId: await this.#storeOf(address, signal) }, signal });
+  }
+
+  async deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress> {
     const ctx = await this.#context(signal);
     const { user } = ctx;
     if (!user) throw new LoginRequired("green");
-    const saved = list("green", await this.api.call<RawAddress[]>("GET", "users/me/delivery-addresses", { signal }), "addresses");
+    const saved = await this.#addresses(signal);
     const active = activeAddress(user, saved);
     return {
       type: isPickup(user) ? "pickup" : !user.deliveryAddress ? "not chosen" : user.deliveryTypeId === "express" ? "express" : "delivery",
@@ -340,11 +383,7 @@ export class Green implements Store {
     }
   }
 
-  /**
-   * The store whose prices and stock apply. For delivery the site takes it from
-   * the zone around the address, not from the store saved with the address:
-   * zones change, saved addresses keep the old store.
-   */
+  /** The store whose prices and stock apply. */
   async #context(signal?: AbortSignal): Promise<Context> {
     let user: RawUser | undefined;
     try {
@@ -353,8 +392,14 @@ export class Green implements Store {
       if (!(e instanceof LoginRequired)) throw e;
     }
     if (isPickup(user)) return { user, storeId: user?.pickUpStoreId ?? DEFAULT_STORE_ID };
-    const a = user?.deliveryAddress;
-    if (!a) return { user, storeId: DEFAULT_STORE_ID };
+    return { user, storeId: user?.deliveryAddress ? await this.#storeOf(user.deliveryAddress, signal) : DEFAULT_STORE_ID };
+  }
+
+  /**
+   * For delivery the site takes the store from the zone around the address, not from
+   * the store saved with the address: zones change, saved addresses keep the old store.
+   */
+  async #storeOf(a: RawAddress, signal?: AbortSignal): Promise<number> {
     let zone: { storeId?: number } | undefined;
     if (typeof a.lat === "number" && typeof a.lon === "number") {
       try {
@@ -364,6 +409,6 @@ export class Green implements Store {
         if (!(e instanceof ShopError && e.http === 404)) throw e;
       }
     }
-    return { user, storeId: zone?.storeId ?? a.storeId ?? DEFAULT_STORE_ID };
+    return zone?.storeId ?? a.storeId ?? DEFAULT_STORE_ID;
   }
 }
````

Change `src/stores/shared.ts`:

````diff
diff --git a/src/stores/shared.ts b/src/stores/shared.ts
--- a/src/stores/shared.ts
+++ b/src/stores/shared.ts
@@ -1,5 +1,5 @@
 import { failure, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
-import { LABEL, type Order, type Outcome, type Product, type QueryResult, type StoreName } from "./types.js";
+import { type Amount, LABEL, type Order, type Outcome, type Product, type QueryResult, type StoreName } from "./types.js";
 
 /** 38.83 * 2.5 * 3 is 291.22499… in floating point, but 291.23 in the shop. */
 export const round2 = (n: number) => Math.round(n * 100 + 1e-6) / 100;
@@ -47,7 +47,12 @@ export function day(value: string | number | undefined): string | undefined {
   return Number.isNaN(date.getTime()) ? undefined : minskDay.format(date);
 }
 
-/** Asks for one item after another. One failure keeps the other results; a lost connection stops the rest. */
+/** Kilograms or pieces, as Edostavka and Gippo count them. 3 * 2.6 is not exact in floating point. */
+export const siteAmount = ({ quantity, packKg = 1 }: Amount) => round3(quantity * packKg);
+
+export const NO_SAVED_ADDRESS = "There is no saved address with this id. Take the id from get_delivery_address.";
+
+/** Asks for one item after another. One failure keeps the other results; a lost connection or login stops the rest. */
 export async function each<I, T>(items: I[], one: (item: I) => Promise<T>): Promise<Outcome<T>[]> {
   const outcomes: Outcome<T>[] = [];
   let stopped = false;
@@ -57,13 +62,19 @@ export async function each<I, T>(items: I[], one: (item: I) => Promise<T>): Prom
       outcomes.push({ value: await one(item) });
     } catch (e) {
       if (!(e instanceof ShopError)) throw e;
-      if (e instanceof Unreachable || e instanceof NotAttempted) stopped = true;
+      if (e instanceof Unreachable || e instanceof NotAttempted || e instanceof LoginRequired) stopped = true;
       outcomes.push({ error: e });
     }
   }
   return outcomes;
 }
 
+/** One request for all items: they share its outcome. */
+export async function together<I>(items: I[], request: () => Promise<unknown>): Promise<Outcome<unknown>[]> {
+  const [outcome] = await each([items], request);
+  return items.map(() => outcome!);
+}
+
 /** The same for searches, where nothing but failures is an error of the store. */
 export async function eachQuery(
   queries: string[],
````

Change `src/stores/types.ts`:

````diff
diff --git a/src/stores/types.ts b/src/stores/types.ts
--- a/src/stores/types.ts
+++ b/src/stores/types.ts
@@ -36,6 +36,8 @@ export interface Product {
   rating?: number;
   ratingCount?: number;
   adultsOnly?: true;
+  /** A shopping bag: the store counts them itself. */
+  bag?: true;
   /** Only where the answer of the store has them; never shown to the model. */
   barcodes?: string[];
   available: boolean;
@@ -58,16 +60,22 @@ export interface Cart {
   items: CartLine[];
   /** Goods the store ran out of. They are not in the total. */
   unavailable?: CartLine[];
-  bags?: { name: string; quantity: number; sum?: number | undefined }[];
+  bags?: { id: string; name: string; quantity: number; sum?: number | undefined }[];
   /** Without bags and delivery. */
   goodsTotal?: number;
   /** What the site itself shows, when it shows one. */
   siteTotal?: number;
-  /** Only what the store supplied; null when it supplied nothing. */
-  delivery: object | null;
+  /** Only what the store supplied; null when it supplied nothing, missing when nobody asked. */
+  delivery?: object | null;
   cartUrl: string;
+  /** Nothing can be put into this cart yet. `note` says what to do. */
+  addressRequired?: true;
   note?: string;
 }
+/** The final amount of one product in the cart, above zero, in pieces or packs. */
+export interface Amount { id: string; quantity: number; packKg?: number | undefined }
+export interface Address { id: string | undefined; address?: string | undefined }
+export interface DeliveryAddress { type: string; active: Address | null; saved: Address[]; branch?: string | undefined; note?: string | undefined }
 export interface Order {
   date?: string;
   kind?: string;
@@ -105,8 +113,27 @@ export interface Store {
   barcodes?(ids: string[], signal?: AbortSignal): Promise<Outcome<string[]>[]>;
   /** For each list of codes, the product that has one of them, if the store sells it. Edostavka knows no codes. */
   byBarcode?(codes: string[][], signal?: AbortSignal): Promise<Outcome<Product | undefined>[]>;
-  cart(signal?: AbortSignal): Promise<Cart>;
+  /**
+   * Asking for the delivery terms may cost one more request.
+   * `beforeChange` makes sure that this is the user's own cart, and fails when the store does not say.
+   */
+  cart(signal?: AbortSignal, options?: { delivery?: boolean; beforeChange?: boolean }): Promise<Cart>;
+  /**
+   * Both write, with one outcome for each product. A success only means that the site did not refuse: read the cart
+   * again. The caller holds the lock and has checked the products; `before` is the cart as it is now.
+   */
+  put(amounts: Amount[], before: Cart, signal?: AbortSignal): Promise<Outcome<unknown>[]>;
+  remove(ids: string[], before: Cart, signal?: AbortSignal): Promise<Outcome<unknown>[]>;
+  /** What the user must know before opening the site after a change. */
+  readonly cartWarning?: string;
   /** Delivery terms that do not depend on what is in the cart now; null when the store reports none. */
   delivery(signal?: AbortSignal): Promise<object | null>;
   orders(last: number, signal?: AbortSignal): Promise<Order[]>;
 }
+
+/** Gippo and Green. In Edostavka the user sets the address in the login window. */
+export interface AddressStore extends Store {
+  deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress>;
+  /** Writes. The caller holds the lock and checks the result. */
+  chooseAddress(savedId: string, signal?: AbortSignal): Promise<void>;
+}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 192`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: write carts and choose addresses in the three stores"
```

---

### Task 5: Changing a cart or an address

**Files:**
- Create: `src/cart.ts`
- Modify: `src/errors.ts`
- Test: `test/cart.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1, 3 and 4; `problem` from `src/compare.ts`
- Produces: in `src/cart.ts`: `interface Change { id: string; quantity: number }`, `updateCart(name: StoreName, shop: Store, changes: Change[], signal: AbortSignal, options?)`, `setAddress(name: StoreName, shop: AddressStore, savedId: string, signal: AbortSignal, options?)`; in `src/errors.ts`: `AddressRequired`, `Unconfirmed`, `isUncertain(e: ShopError): boolean`

Order of the work, all of it inside the lock:

1. Read the cart. Without a login or an address stop here.
2. Look up the products whose amount differs. What cannot be ordered gets a reason and is not sent.
3. `put` the amounts, then read the cart.
4. If everything wanted is in, `remove`, then read the cart again. Otherwise keep the old products.
5. Compare the cart with the request and with the cart of step 1.

`unknown` is only for a write without a clear answer that the cart does not show either. After the first write every error becomes `Unconfirmed`, never a plain failure. The check has a time limit of its own, not tied to the call, so a cancelled call still learns what it has changed.

- [ ] **Step 1: Write the failing tests**

Create `test/cart.test.ts`:

````ts
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type Change, setAddress, updateCart } from "../src/cart.js";
import { Blocked, LoginRequired, NotAttempted, ShopError, Unreachable } from "../src/errors.js";
import { each, together } from "../src/stores/shared.js";
import type { AddressStore, Amount, Cart, CartLine, DeliveryAddress, Product } from "../src/stores/types.js";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const product = (id: string, extra: Partial<Product> = {}): Product => ({ id, name: `Product ${id}`, price: 2, byWeight: false, available: true, ...extra });
const catalog: Record<string, Product> = {
  milk: product("milk"), bread: product("bread"), eggs: product("eggs"),
  few: product("few", { maxQuantity: 5 }),
  box: product("box", { minQuantity: 6, step: 6, maxQuantity: 15 }),
  gone: product("gone", { available: false }),
  bananas: product("bananas", { byWeight: true, packKg: 1.2 }),
  loose: product("loose", { byWeight: true }),
  bag: product("bag", { bag: true }),
};

interface Fake {
  cart?: Record<string, number>;
  aside?: string[];
  bags?: Record<string, number>;
  /** Changes how a line of the cart looks. */
  look?: (line: CartLine) => Partial<CartLine>;
  addressRequired?: true;
  /** Throws, or changes the cart in its own way. */
  onPut?: (a: Amount, cart: Map<string, number>) => boolean | void;
  onRemove?: () => boolean | void;
  /** Called with the number of the read, from 1. */
  onRead?: (n: number, cart: Map<string, number>) => void;
  onLookup?: (id: string) => void;
}
/** A store that keeps a cart in memory. */
function fakeStore({ cart: start = { bread: 1 }, aside = [], bags = {}, look = () => ({}), addressRequired, onPut, onRemove, onRead, onLookup }: Fake = {}) {
  const cart = new Map(Object.entries(start));
  const log: string[] = [];
  let reads = 0;
  let address = "home";
  const shop = {
    isId: (id: string) => /^[a-z]+$/.test(id),
    async cart(signal: AbortSignal, { delivery = true, beforeChange = false } = {}): Promise<Cart> {
      if (signal.aborted) throw new NotAttempted();
      log.push(beforeChange ? "read before a change" : delivery ? "read with delivery" : "read");
      onRead?.(++reads, cart);
      const items = [...cart].map(([id, quantity]) => ({ id, name: `Product ${id}`, quantity, sum: quantity * 2 })).map((i) => ({ ...i, ...look(i) }));
      return {
        items, unavailable: aside.length ? aside.map((id) => ({ id, name: `Product ${id}`, available: false as const })) : undefined,
        bags: Object.entries(bags).map(([id, quantity]) => ({ id, name: `Product ${id}`, quantity })),
        goodsTotal: items.reduce((s, i) => s + i.sum, 0), delivery: delivery ? { price: 5 } : undefined, cartUrl: "https://example.by/cart", addressRequired, note: addressRequired && "Choose an address.",
      } as Cart;
    },
    async products(ids: string[], signal?: AbortSignal) {
      log.push(`look up ${ids}`);
      return { products: await each(ids, async (id) => {
        if (signal?.aborted) throw new NotAttempted();
        onLookup?.(id);
        const p = catalog[id];
        if (!p) throw new ShopError("no such product", 404);
        return p;
      }) };
    },
    put: (amounts: Amount[], _before: Cart, signal?: AbortSignal) =>
      each(amounts, async (a) => {
        if (signal?.aborted) throw new NotAttempted();
        log.push(`put ${a.id} ${a.quantity}${a.packKg ? ` of ${a.packKg} kg` : ""}`);
        if (onPut?.(a, cart) !== true) cart.set(a.id, a.quantity);
      }),
    remove: (ids: string[], _before: Cart, signal?: AbortSignal) =>
      together(ids, async () => {
        if (signal?.aborted) throw new NotAttempted();
        log.push(`remove ${ids}`);
        if (onRemove?.() === true) return;
        for (const id of ids) {
          cart.delete(id);
          if (aside.includes(id)) aside.splice(aside.indexOf(id), 1);
        }
      }),
    async deliveryAddress(): Promise<DeliveryAddress> {
      return { type: "delivery", active: { id: address, address: `${address} street` }, saved: [{ id: "home" }, { id: "work" }], branch: "Branch" };
    },
    async chooseAddress(id: string) {
      log.push(`choose ${id}`);
      address = id;
    },
  };
  return { shop: shop as unknown as AddressStore, cart, log, aside, writes: () => log.filter((l) => /^(put|remove|choose)/.test(l)) };
}
type Lock = <T>(store: unknown, work: () => Promise<T>) => Promise<T>;
const lock: Lock = (_store, work) => work();
const signal = new AbortController().signal;
const list = (changes: Record<string, number>): Change[] => Object.entries(changes).map(([id, quantity]) => ({ id, quantity }));
const update = async (fake: { shop: AddressStore }, changes: Record<string, number>, options = {}) => plain(await updateCart("green", fake.shop, list(changes), signal, { lock, ...options }));
const statuses = (r: any) => (r.problems ?? []).map((p: any) => [p.id, p.status, p.quantity]);

test("amounts are final, other lines stay, and the answer holds no full cart", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2, milk: 9 } });
  const r = await update(fake, { milk: 3, bananas: 2, bread: 0 });
  assert.deepEqual([...fake.cart], [["eggs", 2], ["milk", 3], ["bananas", 2]]);
  assert.deepEqual(r, {
    store: "green",
    done: [{ id: "milk", name: "Product milk", quantity: 3, sum: 6 }, { id: "bananas", name: "Product bananas", quantity: 2, sum: 4 }, { id: "bread", name: "Product bread", quantity: 0 }],
    otherItems: 1, goodsTotal: 14, delivery: { price: 5 }, cartUrl: "https://example.by/cart",
  });
  // The delivery terms are asked for once, at the end.
  assert.deepEqual(fake.log, ["read before a change", "look up milk,bananas", "put milk 3", "put bananas 2 of 1.2 kg", "read", "remove bread", "read with delivery"]);
});

test("a repeated call writes nothing", async () => {
  const fake = fakeStore({ cart: { milk: 3 } });
  const r = await update(fake, { milk: 3, eggs: 0 });
  assert.deepEqual([r.done.length, r.problems, fake.log], [2, undefined, ["read before a change"]]);
});

test("what cannot be ordered is not sent, and says why", async () => {
  const fake = fakeStore();
  const r = await update(fake, { few: 9, box: 3, gone: 1, loose: 1, bag: 2, nothing: 1, milk: 1 });
  assert.deepEqual(fake.writes(), ["put few 5", "put milk 1"]);
  assert.deepEqual(r.done.map((d: any) => d.id), ["milk"]);
  assert.deepEqual(r.problems.map((p: any) => [p.id, p.status, p.quantity, p.reason]), [
    ["few", "adjusted", 5, "at most 5 can be ordered"],
    ["box", "failed", 0, "sold from 6"],
    ["gone", "failed", 0, "out of stock"],
    ["loose", "failed", 0, "the weight of a pack is unknown, so it cannot be ordered"],
    ["bag", "failed", 0, "The store counts the bags itself."],
    ["nothing", "failed", 0, "no such product"],
  ]);
  assert.equal(r.problems[0].name, "Product few");
});

test("a store that answers OK and does something else is caught", async () => {
  const fake = fakeStore({ onPut: (a, cart) => (a.id === "milk" ? true : a.id === "eggs" ? (cart.set("eggs", 4), true) : undefined) });
  const r = await update(fake, { milk: 1, eggs: 3 });
  assert.deepEqual(statuses(r), [["milk", "failed", 0], ["eggs", "adjusted", 4]]);
  assert.match(r.problems[0].reason, /did not apply/);
  assert.match(r.problems[1].reason, /changed the quantity itself/);
});

test("nothing is removed when something could not be added", async () => {
  const fake = fakeStore({ cart: { bread: 1 } });
  const r = await update(fake, { bread: 0, gone: 1 });
  assert.deepEqual([...fake.cart], [["bread", 1]]);
  assert.deepEqual(statuses(r), [["bread", "not_attempted", 1], ["gone", "failed", 0]]);
  assert.match(r.problems[0].reason, /Kept/);
});

test("a write without an answer is unknown, unless the cart shows it", async () => {
  const lost = fakeStore({ onPut: () => { throw new Unreachable("green"); } });
  assert.deepEqual(statuses(await update(lost, { milk: 1, eggs: 1 })), [["milk", "unknown", 0], ["eggs", "not_attempted", 0]]);
  // Never repeated.
  assert.deepEqual(lost.writes(), ["put milk 1"]);

  const landed = fakeStore({ onPut: (a, cart) => { cart.set(a.id, a.quantity); throw new ShopError("HTTP 500", 500); } });
  assert.equal((await update(landed, { milk: 1 })).problems, undefined);

  const refused = fakeStore({ onPut: () => { throw new ShopError("Refused.", 422, "Нельзя"); } });
  const { problems } = await update(refused, { milk: 1 });
  assert.deepEqual([problems[0].status, problems[0].reason, problems[0].siteMessage], ["failed", "Refused.", "Нельзя"]);
});

test("a product whose lookup got no answer was not written, so it is not unknown", async () => {
  const fake = fakeStore({ onLookup: (id) => { if (id === "eggs") throw new Unreachable("green"); } });
  const r = await update(fake, { milk: 1, eggs: 1, few: 1 });
  assert.deepEqual([r.done.length, statuses(r)], [1, [["eggs", "failed", 0], ["few", "not_attempted", 0]]]);
});

test("a cart that cannot be read after a write is unknown, not a success", async () => {
  for (const error of [new Unreachable("green"), new Blocked("green"), new LoginRequired("green")]) {
    const fake = fakeStore({ onRead: (n) => { if (n > 1) throw error; } });
    await assert.rejects(update(fake, { milk: 1 }), (e: ShopError) => e.status === "unknown" && /Call get_cart before/.test(e.message) && e.message.includes(error.message));
  }
});

test("a cart that cannot be read or has no address is not touched", async () => {
  const fake = fakeStore({ addressRequired: true });
  await assert.rejects(update(fake, { milk: 1 }), (e: ShopError) => e.status === "address_required" && e.message === "Choose an address.");
  const signedOut = fakeStore({ onRead: () => { throw new LoginRequired("green"); } });
  await assert.rejects(update(signedOut, { milk: 1 }), LoginRequired);
  assert.deepEqual([...fake.writes(), ...signedOut.writes()], []);
});

test("wrong ids and repeated ids are refused before any request", async () => {
  const fake = fakeStore();
  await assert.rejects(update(fake, { "149747": 1 }), /not an id of green/);
  await assert.rejects(updateCart("green", fake.shop, [{ id: "milk", quantity: 1 }, { id: "milk", quantity: 2 }], signal, { lock }), /twice/);
  assert.deepEqual(fake.log, []);
});

test("lines that others changed are named, goods set aside too", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2 }, aside: ["gone"], onRead: (n, cart) => { if (n === 2) { cart.delete("eggs"); cart.set("few", 1); cart.delete("bread"); fake.aside.push("bread"); } } });
  const r = await update(fake, { milk: 1 });
  assert.deepEqual(r.otherChanges, [
    { id: "bread", name: "Product bread", was: 1, outOfStock: true },
    { id: "eggs", name: "Product eggs", was: 2, quantity: 0 },
    { id: "few", name: "Product few", was: 0, quantity: 1 },
  ]);
  assert.deepEqual(r.unavailable, ["Product gone", "Product bread"]);
});

test("goods set aside can be removed, and are not a success when asked for", async () => {
  const fake = fakeStore({ cart: {}, aside: ["gone", "milk"] });
  assert.deepEqual((await update(fake, { gone: 0 })).done, [{ id: "gone", name: "Product gone", quantity: 0 }]);
  const r = await update(fake, { milk: 1 });
  assert.deepEqual(statuses(r), [["milk", "failed", 1]]);
  assert.match(r.problems[0].reason, /out of stock/);
});

test("when the time ends, the cart is still checked and the rest is not attempted", async () => {
  const stop = new AbortController();
  const fake = fakeStore({ onPut: () => stop.abort() });
  const r = plain(await updateCart("green", fake.shop, list({ milk: 1, eggs: 1 }), stop.signal, { lock }));
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r)], [["milk"], [["eggs", "not_attempted", 0]]]);
  assert.equal(fake.log.at(-1), "read with delivery");
});

test("a slow lookup leaves time to write what is known", async () => {
  const fake = fakeStore();
  const { products } = fake.shop;
  fake.shop.products = async (ids, given) => {
    const first = await products(ids.slice(0, 1), given);
    await new Promise((resolve) => given!.addEventListener("abort", resolve));
    return { products: [...first.products, ...(await products(ids.slice(1), given)).products] };
  };
  const waiting = setTimeout(() => {}, 5_000);
  const r = await update(fake, { milk: 1, eggs: 1 }, { lookupMs: 20 });
  clearTimeout(waiting);
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r)], [["milk"], [["eggs", "not_attempted", 0]]]);
});

test("the whole change happens inside the lock", async () => {
  const fake = fakeStore();
  const locked = async <T>(_store: unknown, work: () => Promise<T>, options?: { signal?: AbortSignal }) => {
    // So that waiting for the lock ends with the time of the call.
    assert.ok(options?.signal);
    fake.log.push("lock");
    try {
      return await work();
    } finally {
      fake.log.push("unlock");
    }
  };
  await update(fake, { milk: 1 }, { lock: locked });
  await setAddress("green", fake.shop, "work", signal, { lock: locked });
  assert.deepEqual(fake.log.filter((l) => /lock|put|choose/.test(l)), ["lock", "put milk 1", "unlock", "lock", "choose work", "unlock"]);
  assert.deepEqual([fake.log[0], fake.log.at(-1)], ["lock", "unlock"]);
});

test("a new address is checked, and the cart tells what it changed", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2 }, onRead: (n, cart) => { if (n === 2) { cart.delete("eggs"); fake.aside.push("eggs"); } } });
  assert.deepEqual(plain(await setAddress("green", fake.shop, "work", signal, { lock })), {
    store: "green", type: "delivery", active: { id: "work", address: "work street" }, branch: "Branch",
    cartChanges: [{ id: "eggs", name: "Product eggs", was: 2, outOfStock: true }], goodsTotal: 2, goodsTotalBefore: 6, delivery: { price: 5 },
  });
});

test("the active address is left alone, an unknown one is refused", async () => {
  const fake = fakeStore();
  assert.equal(((await setAddress("green", fake.shop, "home", signal, { lock })) as any).unchanged, true);
  await assert.rejects(setAddress("green", fake.shop, "nope", signal, { lock }), /no saved address/);
  assert.deepEqual(fake.log, []);
});

test("an address that did not switch is an error, a lost answer is checked", async () => {
  const ignored = fakeStore();
  ignored.shop.chooseAddress = async () => {};
  await assert.rejects(setAddress("green", ignored.shop, "work", signal, { lock }), /did not switch/);

  const landed = fakeStore();
  const choose = landed.shop.chooseAddress;
  landed.shop.chooseAddress = async (id) => { await choose(id); throw new Unreachable("green"); };
  assert.equal(((await setAddress("green", landed.shop, "work", signal, { lock })) as any).active.id, "work");

  // Without an answer the switch may still come.
  const late = fakeStore();
  late.shop.chooseAddress = async () => { throw new Unreachable("green"); };
  await assert.rejects(setAddress("green", late.shop, "work", signal, { lock }), (e: ShopError) => e.status === "unknown" && /get_delivery_address/.test(e.message));

  const refused = fakeStore();
  refused.shop.chooseAddress = async () => { throw new ShopError("Refused.", 422); };
  await assert.rejects(setAddress("green", refused.shop, "work", signal, { lock }), /Refused/);
});

test("a switched address is not hidden by a cart that could not be read", async () => {
  const fake = fakeStore({ onRead: (n) => { if (n > 1) throw new Unreachable("green"); } });
  const r = plain(await setAddress("green", fake.shop, "work", signal, { lock }));
  assert.equal(r.active.id, "work");
  assert.match(r.note, /Call get_cart/);
});

test("a swap keeps the old product when the new one did not get its amount", async () => {
  const swap = async (options: Fake) => {
    const fake = fakeStore({ cart: { bread: 1, milk: 1 }, ...options });
    const r = await update(fake, { bread: 0, milk: 4 });
    return [fake.cart.has("bread"), statuses(r).map((s: any) => s.slice(0, 2))];
  };
  const kept = ["bread", "not_attempted"];
  assert.deepEqual(await swap({ onPut: () => { throw new ShopError("Refused.", 422); } }), [true, [kept, ["milk", "failed"]]]);
  assert.deepEqual(await swap({ onPut: () => true }), [true, [kept, ["milk", "failed"]]]);
  assert.deepEqual(await swap({ look: ({ id }) => (id === "milk" ? { available: false } : {}) }), [true, [kept, ["milk", "failed"]]]);
  // Added, but its amount was refused.
  assert.deepEqual(await swap({ onPut: (_a, cart) => { cart.set("milk", 2); throw new ShopError("Refused.", 422); } }), [true, [kept, ["milk", "adjusted"]]]);
  // Fewer than asked for, but some.
  assert.deepEqual(await swap({ onPut: (_a, cart) => (cart.set("milk", 3), true) }), [false, [["milk", "adjusted"]]]);
});

test("a cut to the limit of the store is a whole number of steps, and is said again when repeated", async () => {
  const fake = fakeStore({ cart: { bread: 1 } });
  const wanted = { box: 18, few: 9, bread: 0 };
  const first = await update(fake, wanted);
  assert.deepEqual([...fake.cart], [["box", 12], ["few", 5]]);
  assert.deepEqual(first.problems.map((p: any) => p.reason), ["at most 12 can be ordered", "at most 5 can be ordered"]);
  const count = fake.writes().length;
  assert.deepEqual((await update(fake, wanted)).problems, first.problems);
  assert.equal(fake.writes().length, count);
  // Already at the limit is good enough for a swap.
  const full = fakeStore({ cart: { bread: 1, few: 5 } });
  await update(full, { few: 9, bread: 0 });
  assert.deepEqual([...full.cart], [["few", 5]]);
});

test("a line that is still there is never reported as removed", async () => {
  // Weighed goods without a pack size have no quantity.
  const fake = fakeStore({ cart: { loose: 1, eggs: 1 }, look: ({ id }) => (id === "loose" ? { quantity: undefined } : {}), onRemove: () => true });
  const r = await update(fake, { loose: 0 });
  assert.deepEqual([r.done, r.problems[0].status, r.problems[0].reason], [[], "failed", "The store did not apply the change."]);

  const aside = fakeStore({ aside: ["gone"], onRemove: () => true });
  assert.deepEqual((await update(aside, { gone: 0 })).done, []);

  const vanished = fakeStore({ cart: { loose: 1 }, look: () => ({ quantity: undefined }), onRead: (n, cart) => { if (n === 2) cart.delete("loose"); } });
  assert.deepEqual((await update(vanished, { milk: 1 })).otherChanges, [{ id: "loose", name: "Product loose", quantity: 0 }]);
});

test("bags stay as they are, and nobody says otherwise", async () => {
  const fake = fakeStore({ bags: { bag: 2 } });
  for (const quantity of [0, 5]) {
    const r = await update(fake, { bag: quantity });
    assert.deepEqual([r.done, statuses(r), r.problems[0].reason], [[], [["bag", "failed", 2]], "The store counts the bags itself."]);
  }
  assert.deepEqual(fake.writes(), []);
});

test("goods that ran out are named, also when they stay among the others", async () => {
  const fake = fakeStore({ cart: { bread: 1, milk: 1 }, look: ({ id }) => (id === "bread" ? { available: false } : {}) });
  const r = await update(fake, { milk: 1, bread: 1 });
  assert.deepEqual(statuses(r), [["bread", "failed", 1]]);
  assert.deepEqual((await update(fake, { milk: 1 })).unavailable, ["Product bread"]);
});

test("any error after a write is unknown, not failed", async () => {
  for (const options of [{ onRead: (n: number) => { if (n > 1) throw new TypeError("bug"); } }, { onPut: () => { throw new TypeError("bug"); } }]) {
    const silent = mock.method(console, "error", () => {});
    await assert.rejects(update(fakeStore(options), { milk: 1 }), (e: ShopError) => e.status === "unknown" && !e.message.includes("bug"));
    // The cause is in the log.
    assert.equal(silent.mock.callCount(), 1);
    silent.mock.restore();
  }
});

test("no removal starts after the time of the call", async () => {
  const stop = new AbortController();
  const fake = fakeStore({ cart: { bread: 1 }, onPut: () => stop.abort() });
  const r = plain(await updateCart("green", fake.shop, list({ milk: 1, bread: 0 }), stop.signal, { lock }));
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r), fake.cart.get("bread")], [["milk"], [["bread", "not_attempted", 1]], 1]);
});
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/cart.js` is not found

- [ ] **Step 3: Write the code**

Create `src/cart.ts`:

````ts
import { problem } from "./compare.js";
import { AddressRequired, type Failure, failure, isUncertain, ShopError, Unconfirmed } from "./errors.js";
import { withLock } from "./lock.js";
import { NO_SAVED_ADDRESS } from "./stores/shared.js";
import { type AddressStore, type Amount, type Cart, LABEL, type Product, type Store, type StoreName } from "./stores/types.js";
import { within } from "./time.js";

/** Some clients give up after a minute, and one request takes at most 10 seconds. */
const WRITE_MS = 35_000;
/** So that a slow store still gets the products it has already answered for. The next call goes on from there. */
const LOOKUP_MS = 15_000;
/** Counted from the start of the call too. */
const CHECK_MS = 48_000;

const BAGS = "The store counts the bags itself.";

/** The final amount in pieces or packs; 0 removes the product. */
export interface Change { id: string; quantity: number }
interface Options { lock?: typeof withLock; writeMs?: number; lookupMs?: number }

const lineOf = (cart: Cart, id: string) => cart.items.find((i) => i.id === id);
const asideOf = (cart: Cart, id: string) => cart.unavailable?.find((i) => i.id === id);
/** Undefined when the store does not say how much, which is not the same as nothing. */
const quantityOf = (cart: Cart, id: string) => {
  const line = lineOf(cart, id) ?? asideOf(cart, id);
  return line ? line.quantity : 0;
};
const isOutOfStock = (cart: Cart, id: string) => Boolean(asideOf(cart, id)) || lineOf(cart, id)?.available === false;
const unlessEmpty = <T>(list: T[]) => (list.length ? list : undefined);

/** Lines that differ though nobody asked for them: another device, or the store itself. */
function changedLines(before: Cart, after: Cart, asked: string[] = []) {
  const ids = [before, after].flatMap((c) => [...c.items, ...(c.unavailable ?? [])]).map((i) => i.id);
  return [...new Set(ids)].flatMap((id) => {
    const [was, now] = [quantityOf(before, id), quantityOf(after, id)];
    const ranOut = isOutOfStock(after, id) && !isOutOfStock(before, id);
    if (asked.includes(id) || (was === now && !ranOut)) return [];
    const { name } = [after, before].map((c) => lineOf(c, id) ?? asideOf(c, id)).find(Boolean)!;
    return [{ id, name, was, quantity: now, outOfStock: ranOut || undefined }];
  });
}

/** As much as the store sells at once, in whole steps. */
function limitOf({ maxQuantity: max, step = 1 }: Product, wanted: number) {
  const limit = max && max - (max % step);
  return limit ? Math.min(wanted, limit) : wanted;
}

/**
 * Sets the amounts and reports what the cart really holds afterwards: stores answer "OK" to things they did not do.
 * Repeating the same call is safe, because it only writes what still differs.
 */
export async function updateCart(name: StoreName, shop: Store, changes: Change[], signal: AbortSignal, { lock = withLock, writeMs = WRITE_MS, lookupMs = LOOKUP_MS }: Options = {}) {
  for (const { id } of changes) if (!shop.isId(id)) throw new ShopError(`"${id}" is not an id of ${name}. Take the id from search_products of the same store.`);
  const ids = changes.map((c) => c.id);
  if (new Set(ids).size < ids.length) throw new ShopError("The same id is in the list twice. Give each product once, with its final quantity.");
  const writing = within(writeMs, signal);
  // Not tied to the call: a cancelled one still has to learn what it has changed.
  const checking = AbortSignal.timeout(CHECK_MS);

  return lock(name, async () => {
    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    if (before.addressRequired) throw new AddressRequired(before.note ?? `${LABEL[name]} needs a delivery address first.`);

    const reasons = new Map<string, Failure>();
    /** Less than was asked for, because the store does not sell more at once. */
    const limits = new Map<string, number>();
    const names = new Map<string, string>();
    const amounts: Amount[] = [];
    for (const { id } of changes) if (before.bags?.some((b) => b.id === id)) reasons.set(id, { status: "failed", reason: BAGS });
    const wanted = changes.filter((c) => c.quantity > 0);
    const isThere = (cart: Cart, { id, quantity }: Change) => lineOf(cart, id)?.quantity === quantity && !isOutOfStock(cart, id);
    const toCheck = wanted.filter((c) => !isThere(before, c));
    if (toCheck.length) {
      const { products } = await shop.products(toCheck.map((c) => c.id), within(lookupMs, writing));
      toCheck.forEach(({ id, quantity }, i) => {
        const outcome = products[i]!;
        if ("error" in outcome) return void reasons.set(id, failure(outcome.error));
        const p = outcome.value;
        names.set(id, p.name);
        const most = limitOf(p, quantity);
        const reason = p.bag ? BAGS : problem(p, most);
        if (reason) return void reasons.set(id, { status: "failed", reason });
        if (most < quantity) limits.set(id, most);
        if (lineOf(before, id)?.quantity !== most) amounts.push({ id, quantity: most, packKg: p.packKg });
      });
    }

    let after = before;
    const write = async (sent: string[], last: boolean, request: () => ReturnType<Store["remove"]>) => {
      try {
        (await request()).forEach((outcome, i) => {
          if (!("error" in outcome)) return;
          const { error } = outcome;
          reasons.set(sent[i]!, { ...failure(error), ...(isUncertain(error) ? { status: "unknown" } : {}) });
        });
        after = await shop.cart(checking, { delivery: last });
      } catch (e) {
        // Whatever went wrong, something may have been written.
        throw new Unconfirmed("get_cart", e);
      }
    };
    const toRemove = changes.filter((c) => !c.quantity && (lineOf(before, c.id) || asideOf(before, c.id))).map((c) => c.id);
    if (amounts.length) await write(amounts.map((a) => a.id), !toRemove.length, () => shop.put(amounts, before, writing));
    if (toRemove.length) {
      // A failed swap must not lose the old product. An amount that the store has cut is good enough.
      const isIn = (c: Change) =>
        isThere(after, { id: c.id, quantity: limits.get(c.id) ?? c.quantity }) ||
        (!reasons.has(c.id) && !isOutOfStock(after, c.id) && lineOf(after, c.id) && quantityOf(after, c.id) !== quantityOf(before, c.id));
      if (wanted.every(isIn)) await write(toRemove, true, () => shop.remove(toRemove, after, writing));
      else for (const id of toRemove) reasons.set(id, { status: "not_attempted", reason: "Kept, because something else could not be added. Repeat the removal alone if it is still wanted." });
    }

    const done: object[] = [];
    const problems: ({ status: string } & Record<string, unknown>)[] = [];
    for (const { id, quantity } of changes) {
      const bag = before.bags?.find((b) => b.id === id);
      const line = lineOf(after, id);
      const [had, now] = [before, after].map((cart) => bag?.quantity ?? quantityOf(cart, id));
      const title = (line ?? asideOf(after, id) ?? lineOf(before, id) ?? asideOf(before, id) ?? bag)?.name ?? names.get(id);
      // A line whose quantity the store does not say is still a line.
      if (quantity ? isThere(after, { id, quantity }) : !line && !asideOf(after, id) && !bag) {
        done.push({ id, name: title, quantity, sum: line?.sum, approx: line?.approx });
        continue;
      }
      const why = reasons.get(id);
      const outOfStock = isOutOfStock(after, id);
      const cut = limits.has(id) && now === limits.get(id);
      problems.push({
        id,
        name: title,
        requested: quantity,
        quantity: now,
        status: why && why.status !== "failed" ? why.status : (now === had && !cut) || outOfStock ? "failed" : "adjusted",
        reason: why?.reason ?? (outOfStock && quantity ? "In the cart, but out of stock." : cut ? `at most ${now} can be ordered` : now === had ? "The store did not apply the change." : "The store changed the quantity itself: pack size or stock."),
        siteMessage: why?.siteMessage,
      });
    }
    return {
      store: name,
      done,
      problems: unlessEmpty(problems),
      otherChanges: unlessEmpty(changedLines(before, after, ids)),
      otherItems: after.items.filter((i) => !ids.includes(i.id)).length || undefined,
      unavailable: unlessEmpty([...after.items, ...(after.unavailable ?? [])].filter((i) => !ids.includes(i.id) && isOutOfStock(after, i.id)).map((i) => i.name)),
      goodsTotal: after.goodsTotal,
      delivery: after.delivery,
      cartUrl: after.cartUrl,
      note: after.note,
      warning: shop.cartWarning,
    };
  }, { signal: writing });
}

/** Switches to a saved address. Prices, stock and so the cart depend on it. */
export async function setAddress(name: StoreName, shop: AddressStore, savedId: string, signal: AbortSignal, { lock = withLock, writeMs = WRITE_MS }: Options = {}) {
  const writing = within(writeMs, signal);
  const checking = AbortSignal.timeout(CHECK_MS);
  return lock(name, async () => {
    const old = await shop.deliveryAddress(writing);
    if (!old.saved.some((a) => a.id === savedId)) throw new ShopError(NO_SAVED_ADDRESS);
    const answer = ({ type, active, branch, note }: typeof old) => ({ store: name, type, active, branch, note });
    if (old.active?.id === savedId) return { ...answer(old), unchanged: true };

    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    let refused: ShopError | undefined;
    try {
      await shop.chooseAddress(savedId, writing);
    } catch (e) {
      if (!(e instanceof ShopError) || !isUncertain(e)) throw e;
      refused = e;
    }
    let now: typeof old;
    try {
      now = await shop.deliveryAddress(checking);
    } catch (e) {
      throw new Unconfirmed("get_delivery_address", e);
    }
    // Without an answer the switch may still come.
    if (now.active?.id !== savedId) throw refused ? new Unconfirmed("get_delivery_address", refused) : new ShopError(`${LABEL[name]} did not switch the address.`);
    let after: Cart;
    try {
      after = await shop.cart(checking);
    } catch (e) {
      return { ...answer(now), note: `The address is switched, but the cart could not be read. Call get_cart and tell the user what changed. ${failure(e).reason}` };
    }
    return { ...answer(now), cartChanges: unlessEmpty(changedLines(before, after)), goodsTotal: after.goodsTotal, goodsTotalBefore: before.goodsTotal, delivery: after.delivery };
  }, { signal: writing });
}
````

Change `src/errors.ts`:

````diff
diff --git a/src/errors.ts b/src/errors.ts
--- a/src/errors.ts
+++ b/src/errors.ts
@@ -55,6 +55,23 @@ export class NotAttempted extends ShopError {
   }
 }
 
+/** The cart cannot be changed before the user has a delivery address. */
+export class AddressRequired extends ShopError {
+  override readonly status = "address_required";
+}
+
+/** Something was sent, and nobody knows what became of it. */
+export class Unconfirmed extends ShopError {
+  override readonly status = "unknown";
+  constructor(check: string, cause: unknown) {
+    const { reason, siteMessage } = failure(cause);
+    super(`The change may have been made, but it could not be checked. Call ${check} before you repeat anything. ${reason}`, undefined, siteMessage);
+  }
+}
+
+/** No answer, or a broken one: the site may have done what it was asked for all the same. */
+export const isUncertain = (e: ShopError) => e instanceof Unreachable || e instanceof SiteChanged || (e.http ?? 0) >= 500;
+
 /** Another process, or another call, is changing the same store. */
 export class Busy extends ShopError {
   override readonly status = "busy";
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 218`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: change a cart or an address and report what really happened"
```

---

### Task 6: The tools, the docs and a live check

**Files:**
- Modify: `src/index.ts`, `README.md`, `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`
- Test: `test/server.test.ts`

**Interfaces:**
- Consumes: `updateCart` and `setAddress` from Task 5
- Produces: the MCP tools `update_cart` (all stores) and `set_delivery_address` (Gippo and Green)

Both are marked `destructiveHint` and `idempotentHint`. `update_cart` is an error only when nothing asked for has happened.

- [ ] **Step 1: Write the failing tests**

Change `test/server.test.ts`:

````diff
diff --git a/test/server.test.ts b/test/server.test.ts
--- a/test/server.test.ts
+++ b/test/server.test.ts
@@ -43,14 +43,16 @@ test("--stores limits the stores and refuses unknown names", () => {
   assert.throws(() => parseStores(["--stores"]), /argument missing/);
 });
 
-test("the server offers the reading tools with plain schemas", { timeout: 20_000 }, () =>
+test("the server offers its tools with plain schemas", { timeout: 20_000 }, () =>
   withServer([], async (request) => {
     const { tools } = await request("tools/list", {});
-    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["compare_basket", "get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products"]);
+    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["compare_basket", "get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products", "set_delivery_address", "update_cart"]);
     assert.doesNotMatch(JSON.stringify(tools), /anyOf|oneOf|\$ref|exclusiveM/);
-    assert.ok(tools.filter((t: any) => t.name !== "login").every((t: any) => t.annotations.readOnlyHint));
-    // The definitions are in the context of every conversation.
-    assert.ok(JSON.stringify(tools).length < 8_000, `${JSON.stringify(tools).length} characters`);
+    // So that a client can allow reading without asking, and ask before each change.
+    assert.deepEqual(tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => [t.name, t.annotations.destructiveHint]), [["update_cart", true], ["login", false], ["set_delivery_address", true]]);
+    // These parts of a definition are in the context of every conversation.
+    const size = JSON.stringify(tools.map(({ name, description, inputSchema }: any) => ({ name, description, inputSchema }))).length;
+    assert.ok(size < 8_000, `${size} characters`);
 
     const cart = await request("tools/call", { name: "get_cart", arguments: {} });
     assert.equal(cart.isError, true);
@@ -61,6 +63,12 @@ test("the server offers the reading tools with plain schemas", { timeout: 20_000
     assert.equal(wrong.isError, true);
     assert.match(wrong.content[0].text, /not an id of gippo/);
 
+    // Nobody is signed in here, so nothing can be written.
+    const update = async (items: object[]) => request("tools/call", { name: "update_cart", arguments: { store: "gippo", items } });
+    const refused = await update([{ id: "994675c5-ee2e-48f8-9678-be6f27d280f8", quantity: 1 }]);
+    assert.deepEqual([refused.isError, JSON.parse(refused.content[0].text).status], [true, "login_required"]);
+    assert.match((await update([{ id: "149747", quantity: 1 }])).content[0].text, /not an id of gippo/);
+
     const picks = [{ store: "gippo", id: "149747", quantity: 1, match: "exact" }];
     const basket = await request("tools/call", { name: "compare_basket", arguments: { items: [{ name: "молоко", picks }] } });
     assert.equal(basket.isError, true);
@@ -70,7 +78,7 @@ test("the server offers the reading tools with plain schemas", { timeout: 20_000
 test("a server with one store has no tools and names of the others", { timeout: 20_000 }, () =>
   withServer(["--stores", "edostavka"], async (request) => {
     const { tools } = await request("tools/list", {});
-    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["get_cart", "get_orders", "get_product", "login", "search_products"]);
+    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["get_cart", "get_orders", "get_product", "login", "search_products", "update_cart"]);
     assert.doesNotMatch(JSON.stringify(tools), /gippo|green/i);
   }));
 
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: two tests fail: the lists of tools have no `update_cart` and no `set_delivery_address`

- [ ] **Step 3: Write the code**

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -3,6 +3,7 @@ import { McpServer } from "@modelcontextprotocol/server";
 import { serveStdio } from "@modelcontextprotocol/server/stdio";
 import * as z from "zod";
 import { compareBasket } from "./basket.js";
+import { setAddress, updateCart } from "./cart.js";
 import { MATCHES } from "./compare.js";
 import { type Failure, failure, ShopError } from "./errors.js";
 import { LoginAttempt } from "./login/attempt.js";
@@ -16,7 +17,7 @@ import { LABEL, type SearchResult, SORT_NAMES, type Store, type StoreName } from
 import { cardView, searchText } from "./stores/view.js";
 import { within } from "./time.js";
 
-/** Some clients give up after a minute: no request starts after this, and one request takes at most 10 seconds. */
+/** Some clients give up after a minute: no reading request starts after this, and one request takes at most 10 seconds. */
 const READ_MS = 45_000;
 /** Before the 30 seconds of waiting for a login, so that both fit into a minute. */
 const SIGNED_IN_MS = 15_000;
@@ -73,6 +74,8 @@ function createServer(enabled: StoreName[]) {
   const evroopt = when("edostavka", " Evroopt (Евроопт) is the store edostavka.");
   const byPrice = enabled.filter((s) => s !== "gippo").join(" and ");
   const read = { readOnlyHint: true, openWorldHint: true };
+  // A final amount or an address can be set twice without harm.
+  const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
 
   const server = new McpServer(
     { name: "beldostavki", version: "0.1.0" },
@@ -90,7 +93,7 @@ function createServer(enabled: StoreName[]) {
       title: "Search products",
       description:
         `Searches ${names}.${evroopt} Queries are in Russian, one product each; send a whole shopping list in one call. No login is needed. ` +
-        "The answer is a table for each store, an empty cell means nothing special. price is per piece, or per kg when per is kg: then goods are sold in packs of about pack for packPrice. priceWithCard needs the store's loyalty card. " +
+        "The answer has one table per store. price is per piece, or per kg when per is kg: then goods are sold in packs of about pack for packPrice. priceWithCard needs the store's loyalty card. " +
         "unitPrice compares pack sizes. total is how many the store found; use limit and page for more. " +
         "Search is loose, so check that a product is what was asked. " +
         when("edostavka", "sort rating or popular works in edostavka. ") +
@@ -119,7 +122,7 @@ function createServer(enabled: StoreName[]) {
       description:
         "Ingredients, nutrition, storage, stock and link of one product." +
         when("edostavka", " In edostavka also reviews: mention how many there are and any complaints."),
-      inputSchema: z.object({ store, id: z.string().min(1).max(50).describe("id from search_products of the same store") }),
+      inputSchema: z.object({ store, id: z.string().describe("id from search_products of the same store") }),
       annotations: read,
     },
     ({ store: name, id }, ctx) =>
@@ -144,14 +147,14 @@ function createServer(enabled: StoreName[]) {
           "candidates are not counted: pick one and call again, or leave the item out. Only an empty candidates list means that nothing similar was found. " +
           "Compare stores by common, which has only the items found in every store. split takes each item where it is cheapest, without substitutes and card prices, weighed goods by price per kg: weigh it against the number of deliveries. " +
           "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. goodsTotalWithCard needs the loyalty card. " +
-          "Totals are without bags and delivery; delivery null means unknown, minOrder lists the minimums of different time slots. Nothing is put into a cart.",
+          "Totals are without bags and delivery; delivery is as in get_cart. To put the picks into a cart, use update_cart.",
         inputSchema: z.object({
           items: z
             .array(
               z.object({
                 name: z.string().trim().min(1).max(100).describe("What the user wants, for example 'молоко 2,5%'"),
                 picks: z
-                  .array(z.object({ store, id: z.string().min(1).max(50), quantity: z.number().int().min(1).max(999).describe("Pieces, or packs of weighed goods"), match: z.enum(MATCHES) }))
+                  .array(z.object({ store, id: z.string(), quantity: z.number().int().min(1).max(999).describe("Pieces, or packs of weighed goods"), match: z.enum(MATCHES) }))
                   .min(1)
                   .max(enabled.length),
               }),
@@ -185,14 +188,34 @@ function createServer(enabled: StoreName[]) {
     ({ stores: list }, ctx) => askAll(chosen(list), (shop) => shop.cart(inTime(ctx.mcpReq.signal))),
   );
 
+  server.registerTool(
+    "update_cart",
+    {
+      title: "Change a cart",
+      description:
+        "Sets the final quantity of products in the cart of one store: 0 removes, everything else in the cart stays. Use it only when the user wants that, with all products in one call. " +
+        "done is what the cart really holds now. Tell the user about problems, otherChanges, unavailable and warning. adjusted means the store took another quantity. " +
+        "For not_attempted repeat the same call: it writes only what is missing. For unknown call get_cart first. " +
+        "goodsTotal includes the otherItems that were not in this call. The user checks out at cartUrl.",
+      inputSchema: z.object({
+        store,
+        items: z
+          .array(z.object({ id: z.string(), quantity: z.number().int().min(0).max(999).describe("Pieces, or packs of weighed goods") }))
+          .min(1)
+          .max(50),
+      }),
+      annotations: write,
+    },
+    ({ store: name, items }, ctx) => askOne(() => updateCart(name, shops[name], items, ctx.mcpReq.signal), (result) => !result.done.length && !result.problems?.some((p) => p.status === "adjusted")),
+  );
+
   server.registerTool(
     "get_orders",
     {
       title: "Past orders",
       description:
         "Products of the last orders, to learn what the user usually buys. quantity is in the units of get_cart. Cancelled orders are not purchases. " +
-        when("edostavka", "edostavka does not say which orders were cancelled. ") +
-        "If something is not there, ask instead of guessing.",
+        when("edostavka", "edostavka does not say which orders were cancelled."),
       inputSchema: z.object({ stores, last: z.number().int().min(1).max(8).default(3).describe("Orders per store") }),
       annotations: read,
     },
@@ -233,6 +256,18 @@ function createServer(enabled: StoreName[]) {
       },
       ({ store: name }, ctx) => askOne(async () => ({ store: name, ...(await shops[name].deliveryAddress(inTime(ctx.mcpReq.signal))) })),
     );
+    server.registerTool(
+      "set_delivery_address",
+      {
+        title: "Change the delivery address",
+        description:
+          "Switches one store to another saved address, only when the user asks. New ones are added by the user on the site. " +
+          "Prices and stock change too: tell the user about cartChanges and goodsTotal.",
+        inputSchema: z.object({ store: z.enum(withAddress), savedId: z.string().describe("id from saved in get_delivery_address") }),
+        annotations: write,
+      },
+      ({ store: name, savedId }, ctx) => askOne(() => setAddress(name, shops[name], savedId, ctx.mcpReq.signal)),
+    );
   }
   return server;
 }
````

Change `README.md`:

````diff
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,12 +1,12 @@
 # beldostavki-mcp
 
-One local MCP server for three Belarusian grocery deliveries: Edostavka (Evroopt), Gippo and Green. An agent can search all of them at once, read product cards, carts and past orders. It cannot place or pay for an order.
+One local MCP server for three Belarusian grocery deliveries: Edostavka (Evroopt), Gippo and Green. An agent can search all of them at once, compare a shopping list, read past orders and fill carts. It cannot place or pay for an order.
 
 This is an unofficial project. The stores do not support it and can change their sites at any time.
 
 ## Status
 
-Reading and comparing work. Changing carts is planned; until then change carts with the separate servers.
+Everything below works. The three separate servers are no longer needed. Do not connect one of them to a store that this server fills too: they do not know its lock.
 
 ## Install
 
@@ -34,9 +34,13 @@ claude mcp add --scope user beldostavki -- node "<path>/beldostavki-mcp/dist/src
 | `get_product` | ingredients, nutrition, stock, reviews (Edostavka) |
 | `compare_basket` | prices one shopping list in several stores; not offered with a single store |
 | `get_cart` | carts with totals and known delivery terms |
+| `update_cart` | sets quantities in the cart of one store and reports what the cart really holds afterwards |
 | `get_orders` | products of past orders |
 | `login` | opens a window where you sign in yourself |
 | `get_delivery_address` | saved addresses (Gippo and Green) |
+| `set_delivery_address` | switches to another saved address (Gippo and Green) |
+
+Only `update_cart`, `set_delivery_address` and `login` change anything. The others are marked as read-only, so a client can allow them without asking.
 
 ## Signing in
 
@@ -52,6 +56,16 @@ For an item without a pick in some store, the server looks there itself: by a re
 
 Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file.
 
+## Filling a cart
+
+The agent sends the final quantity of each product: pieces, or packs for goods sold by weight. Other goods in the cart stay. Something is removed only after everything new is in the cart. The answer lists what is really in the cart, what did not work and why, and lines that somebody else changed meanwhile.
+
+- **Green** keeps a copy of the cart in your browser. If that copy is not empty, opening the site replaces the cart the agent filled. Open the site in a private window and sign in there, or empty the cart on the site first.
+- **Gippo** resets the payment method when the address changes. You pick it at checkout anyway.
+- **Edostavka** asks for a delivery address first. You set it in the window that `login` opens.
+
+Only one change of a store runs at a time, also when Claude, Pi and T3 each run their own copy of this server. That works on Windows. On other systems two copies can overwrite each other's changes in Green. Your own browser and phone are never locked out.
+
 ## When Edostavka stops answering
 
 Edostavka sometimes shows a browser check or limits requests. The server then leaves it alone for one hour and says when it will try again. It does not try to get around the check. The other stores keep working.
````

Change `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`:

````diff
diff --git a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
--- a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
+++ b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
@@ -55,6 +55,8 @@ The server does not cut the number of products to save tokens. The agent chooses
 
 A long list across three stores can exceed the result size Claude Code accepts by default, so `search_products` declares a higher limit with `anthropic/maxResultSizeChars`.
 
+The answer of `search_products` is text, not JSON: one table per store, with the field names in its first line and a heading for each query. Every other answer is JSON. Measured on 139 products: 8,023 tokens instead of 11,502. Two models answered 19 questions about each format without a mistake.
+
 Search needs no login. The tool description says not to call `login` just to search. Without a login or an address, prices come from the store's default location and the response carries a note.
 
 ### Sorting and ratings
@@ -83,7 +85,7 @@ Every field must help choose a product or prevent a mistake. Empty values are om
 | Product card | everything useful: link, stock, ingredients, nutrition, storage, reviews | the site's internal fields |
 | Cart | `id`, `name`, `quantity`, `sum`, `size`, `unitPrice`, `available: false`, totals, delivery terms, `cartUrl` | other product card fields, the user's address |
 | Orders | `date`, `kind`, `status`, products with `id`, `name` and `quantity` in cart units | receiver, address, phone |
-| `update_cart` | requested products, any other line that changed, `status`, `reason`, new total, `cartUrl`, warnings | the full cart |
+| `update_cart` | `done` and `problems` for the requested products, `otherChanges`, the number of `otherItems`, new total, delivery terms, `cartUrl`, warnings | the full cart |
 
 The store name and notes appear once per store, not on every product.
 
@@ -91,7 +93,9 @@ The store name and notes appear once per store, not on every product.
 
 The user's address is returned only by the address tools. `last` in `get_orders` is 1 to 8 per store, 3 by default. Green also includes in-store purchases made with its card, marked in `kind`. Cancelled orders keep their status, so they are not taken for purchases.
 
-Guideline: at most 80 tokens per product on average in search results. The old servers use about 150 for Gippo and 80 for Green; the trimmed format measured 68 and 41. A test checks the field set and the response size.
+Guideline: at most 80 tokens per product on average in search results. The old servers use about 150 for Gippo and 80 for Green. The table takes 58 on average over the three stores. A test checks the field set and the table.
+
+Names, descriptions and input schemas of all tools together stay under 8,000 characters, because they are in the context of every conversation. A test checks this.
 
 ## Units
 
@@ -205,26 +209,33 @@ These numbers are not hardcoded. The server reads them from the site and treats
 ## Cart
 
 - `update_cart` sets the final quantity. 0 removes the product. Other products are left alone.
-- Additions are written before removals. If an addition fails, removals are skipped, so a failed swap does not lose the old product.
+- Each product to add is looked up first. What cannot be ordered is not sent. More than the store allows is cut to its limit and reported as `adjusted`. A quantity below the minimum or between two steps is refused.
+- What the cart already holds is not sent again, so repeating a call is cheap and safe.
+- Additions are written before removals. If any wanted product is then missing, out of stock or refused, removals are skipped, so a failed swap does not lose the old product. An amount cut to the store's limit is good enough.
+- `done` lists what the cart holds as asked. `problems` lists the rest with `requested`, `quantity`, `status` and `reason`.
 - After writing, the server reads the cart again, even if the call was cancelled, and compares the whole cart. A line the agent did not ask about that changed or vanished is reported.
-- Statuses: `ok`, `adjusted`, `failed`, `unknown` and `not_attempted`.
+- Statuses in `problems`: `adjusted`, `failed`, `unknown` and `not_attempted`.
+- Before a change Edostavka is asked for the account again, not from memory. Without a clear answer nothing is written.
+- If the cart cannot be read after a write, the whole answer is `unknown` and tells the agent to call `get_cart` first.
 - A write that timed out is `unknown` unless the cart already shows the wanted quantity. It is never repeated.
 - A product kept in the cart but out of stock is reported as unavailable, not as a plain `ok`.
 - The Green warning that the browser may overwrite the cart is kept.
-- Bags are listed separately, cannot be edited and are left out of past orders. Green's write must still send them, because it replaces the whole cart.
-- An address change is verified against the requested id. The response lists cart products that became unavailable.
+- Bags are listed separately with their ids, cannot be edited and are left out of past orders. Green's write must still send them, because it replaces the whole cart.
+- An address change is verified against the requested id. The response lists the cart lines that changed or ran out, and the total before and after. The active address is not sent again. If only the cart cannot be read afterwards, the answer still has the new address, with a note.
 
-**Lock.** Claude, Pi and T3 each start their own server process. Green replaces the whole cart on every write, so two writes at once can lose products; the review reproduced this. The server holds a Windows named pipe, `\\.\pipe\beldostavki-mcp-<store>`, while it changes a cart or an address or saves a login. A second process cannot open the same pipe, and Windows releases it if the owner dies. Another process waits up to 5 seconds, then answers `busy` with nothing written. On other systems version 1 has no lock between processes, and the README says so. The lock cannot stop the user's own browser or phone.
+**Lock.** Claude, Pi and T3 each start their own server process. Green replaces the whole cart on every write, so two writes at once can lose products; the review reproduced this. The server holds a Windows named pipe, `\\.\pipe\beldostavki-mcp-<store>`, while it changes a cart or an address or saves a login. A second process cannot open the same pipe, and Windows releases it if the owner dies. Another process waits up to 15 seconds, then answers `busy` with nothing written. Calls within one process wait in the same way, because agents send several at once. On other systems version 1 has no lock between processes, and the README says so. The lock cannot stop the user's own browser or phone.
 
-The saved login is read once per operation, so a login in another client cannot split one update across two accounts.
+A login is saved under the same lock, so a login in another client cannot split one update across two accounts.
 
 ## Time budget
 
 Requests to one store run one at a time, and some clients give up after about 60 seconds. Adding 50 new products to Gippo takes 152 requests, so a call must be able to stop cleanly.
 
 - Every call has 55 seconds, including the wait for the lock. One request has 10.
+- A time limit is a timer of its own. `AbortSignal.timeout` inside `AbortSignal.any` is not used: Node.js 22 can collect it as garbage, and the limit never comes.
 - Reads start no request after 45 seconds.
-- Writes start none after 35, then the cart is checked.
+- Writes start none after 35, then the cart is checked. The check starts no request after 48.
+- Looking up the products to add takes at most 15 of these, so a slow store still gets the products it has answered for.
 - Queries and items that were not reached are returned as `not_attempted`.
 
 ## Failures
@@ -278,6 +289,7 @@ A new package: Node.js 22+, TypeScript, the same dependencies (`@modelcontextpro
 | `src/stores/shared.ts` | helpers that keep the three stores alike |
 | `src/stores/view.ts` | which product fields the model sees |
 | `src/basket.ts` | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
+| `src/cart.ts` | `update_cart` and `set_delivery_address`: checks, order of writes, report |
 | `src/compare.ts` | lines, totals, common totals and the split, no network |
 | `src/size.ts` | size and pack parsing |
 | `src/match.ts` | brand and size rules |
@@ -285,6 +297,7 @@ A new package: Node.js 22+, TypeScript, the same dependencies (`@modelcontextpro
 | `src/login/` | login page for Gippo and Green, browser window for Edostavka |
 | `src/session.ts` | saved logins |
 | `src/lock.ts` | lock between processes |
+| `src/time.ts` | time limits |
 | `src/errors.ts` | errors the model can act on |
 
 Saved logins stay where they are (`~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`), so nobody has to sign in again.
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 218`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add update_cart and set_delivery_address"
```

- [ ] **Step 6: Live check, only after the user has agreed to it**

Name the exact products, amounts and stores to the user first, and write only those. Start `node dist/src/index.js` and call the tools over stdio. Do not log the address. For each store, one after another:

1. `get_cart` and keep the answer.
2. `update_cart` with one cheap piece and one product sold by weight with quantity 2 that are not in the cart. Expected: both in `done`, `otherItems` as before, no `otherChanges`. Compare the sum of the weighed product with 2 packs, and look at the cart on the site once. For Green use a private window: the site may replace the cart with the copy in the browser.
3. The same call again. Expected: the same answer, and it is faster, because nothing is written.
4. `update_cart` with both at 0. Expected: both in `done`, and `get_cart` equals step 1.
5. No `~/.edostavka-mcp/blocked-until` appeared. If it did, stop.
6. `set_delivery_address` with the id that is already active. Expected: `unchanged: true`. Switch to another address only if the user asks for that test: in Gippo it resets the payment method.

If a cart differs from step 1 at the end, tell the user exactly what differs and restore it with their consent.

---

## After this part

- `npm test` deletes and rebuilds `dist`, which the connected clients start from. A new client session gets the new tools; a running one keeps the old server until it restarts.
- After the live check, disconnect the old `edostavka`, `gippo-market` and `greendostavka` servers. They do not know the lock, so old and new must not write to the same store. The old repositories stay.
- Known and left as it is: on systems other than Windows two server processes can overwrite each other's changes in Green. The lock cannot stop the user's own browser or phone. An out-of-stock product cannot be reduced, only removed.
