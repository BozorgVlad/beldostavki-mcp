# beldostavki-mcp, part 4: fixes after real use. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair what went wrong in the first real session: the account of a store can be switched, the same goods are found in other stores with one call, reading is about twice as fast, and the same work costs about a third fewer tokens.

**Architecture:** No new tools. `login` gets `switchAccount` and `compare_basket` gets `find`. Gippo and Green read up to three things at once, Edostavka stays at one. Answers become lines and tables in one new file, `src/text.ts`; the code that thinks about carts and prices does not change its results. Gippo's long ids are replaced by short ones at the edge of its adapter.

**Tech Stack:** Node.js 22+, TypeScript, `@modelcontextprotocol/server` ^2.6.0, `zod` ^4.6.7, `node --test`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`. Task 7 brings it up to date.

**Start:** branch `feat/real-use` from `master` (`db6314d`), 218 tests pass.

**Built on 2026-12-25.** The reviews found faults in the code below. They are repaired in the three `fix:` commits after it, so the source differs from this text in `src/login/attempt.ts`, `src/match.ts`, `src/basket.ts`, `src/stores/short-ids.ts` and `src/text.ts`. The live checks of Task 7 passed: Gippo takes one request for a new pack, and the Edostavka window saved a new login.

## What went wrong and what repairs it

From the session of 2026-12-25 with a real order of 30 products:

| Seen | Repair | Task |
|---|---|---|
| The user signed in to another Edostavka account in the browser, the server stayed in the old one and `login` could not change it | `login` with `switchAccount`; without it the answer says that no window was opened | 1 |
| Two searches sent together took 41 of the 45 seconds a call has | three reads at once in Gippo and Green | 2 |
| `compare_basket` was never used: the agent typed 90 searches by hand | one call takes a past order or a cart and finds the goods in the other stores; the descriptions say so | 3 |
| Long queries with size and type pushed the right product down | the description asks for brand and variety | 3 |
| 27 products for Gippo took 3 calls and 99 seconds | one request for a new product instead of two | 4 |
| The agent added goods to a cart that was not empty, without asking | the description tells it to ask first | 5 |
| The same reason was repeated for each product that was not written | one line for each reason | 5 |

## Tokens

Counted with Claude Sonnet on the answers and arguments of that session, old format against new:

| Part of the session | Before | After | |
|---|---|---|---|
| searches | 73,628 | 53,674 | −27% |
| past orders | 5,631 | 4,070 | −28% |
| carts | 6,369 | 4,203 | −34% |
| answers of `update_cart` | 5,750 | 2,078 | −64% |
| arguments of `update_cart` | 2,400 | 1,444 | −40% |
| **all** | **93,778** | **65,469** | **−30%** |

An answer of `compare_basket` for the same order goes from 8,911 to 5,624 tokens (−37%). In searches, short ids alone save 20% and listing a product once alone saves 12%. Part 3 measured only 1% for short ids on another search and left them out; on this session they are the largest single saving, so that decision is changed.

This is the format alone. Fewer calls save more. The same task for an agent (Sonnet, live catalogs, pretend accounts), one run each:

| | Time | Turns | Characters of answers | Cost |
|---|---|---|---|---|
| before | 158 s | 7 | 87k | $0.47 |
| after | 101 s | 5 | 36k | $0.31 |

## How far this code is checked

The code below was written and run in a copy of the repository on 2026-12-25. After each task the tests passed with the numbers given there.

- 28 deliberate mistakes were put into the changed code. The final tests catch all of them.
- 12,000 random changes ran through the real store classes against sites in memory, with lost answers, refusals and writes that landed without an answer. The reported amounts were always those in the cart.
- Live and read only, on the real order of 30 products: `compare_basket` offered the right product for 9 of 9 in Gippo and 15 of 18 in Green. Before it was 5 of 9 and 15 of 18.
- Queries with brand and variety had the right product among the first five for 26 of 27 products, long queries for 22 of 27.
- 15 queries at once took about 5 seconds in Gippo and 9 to 11 in Green, 2.4 to 2.7 times faster than one by one, without a refusal.
- With pretend carts an agent filled Gippo with 30 products in one `update_cart`, and asked about the goods that were already in the Green cart before it wrote there.
- The code was rebuilt from this text alone, with the same test results in every step.
- Live in Gippo, with the user's consent: one new pack was put into the cart with one request, because the answer of the site contains the cart. After its removal the cart was the same as before.

**Was not checked when the plan was written (Task 7, Step 4):**

- Switching the Edostavka account in a real browser window. The tests cover the logic around the window, not the window.

**Known and left as it is:** a product that a store files under its factory, without the brand in the name, is not found. Another flavour of the same brand can be offered as a candidate. Goods sold by weight are left to the agent. Candidates are never counted until the agent picks them.

## Global Constraints

- Code, comments, docs, tool descriptions, field names, enum values and error messages are in English. The login page stays in Russian.
- Store names are exactly `edostavka`, `gippo`, `green`, in this order.
- `quantity` is the final amount in pieces, or packs for goods sold by weight. Edostavka and Gippo get kilograms, Green gets packs.
- A write that got no answer is never repeated. A cancelled or late call still reads the cart again. Writes go one by one.
- No write starts later than 35 seconds after the call began, no check later than 48. One request has 10 seconds.
- Edostavka gets one request at a time. Gippo and Green get at most three.
- Tool schemas contain no `anyOf`, `oneOf`, `$ref` or `exclusiveMinimum`. Names, descriptions and input schemas together stay under 8,000 characters.
- Never call `basket/set-slot`. Never place or pay for an order.
- Do not bypass Edostavka's browser check: no forged cookies or headers, no retries after a block.
- **Tests and trial runs never write to a real cart or address, and never touch a real login.** Ask the user before every live write.
- No attribution lines in commit messages. Do not push.

## File structure

| File | Responsibility |
|---|---|
| `src/text.ts` (new) | answers as lines and tables |
| `src/stores/short-ids.ts` (new) | short ids for Gippo and the file that leads back to the long ones |
| `src/login/attempt.ts` | whether a call reports a saved login, joins a running one or starts one |
| `src/stores/shared.ts`, `site-api.ts` | several reads at once, and the limit for each site |
| `src/match.ts`, `src/basket.ts` | what counts as similar, what to search for, `find` |
| `src/stores/view.ts` | the search table; a product found twice is listed once |
| `src/index.ts` | inputs, descriptions, which text each tool answers with |

Changes to existing files are given as diffs. `git apply --ignore-whitespace` accepts them, also with Windows line endings.

### Task 1: Switch the account of a store

**Files:**
- Modify: `src/index.ts`, `src/login/attempt.ts`, `src/login/edostavka.ts`
- Test: `test/login-edostavka.test.ts`

**Interfaces:**
- Consumes: `LoginAttempt` in `src/login/attempt.ts`, `loginEdostavka` in `src/login/edostavka.ts`, `signedIn(signal?)` of each store
- Produces: `LoginAttempt.signIn(signedIn: () => Promise<boolean>, switching: boolean): Promise<"saved" | "new" | "waiting">`, `LoginAttempt.wait(switching?: boolean): Promise<boolean>`, `loginEdostavka(signal: AbortSignal, switching?: boolean): Promise<void>`; the input `switchAccount` of the tool `login`

The old login stays in use until the new one works. A login that ends between two calls is remembered for two minutes, because the agent repeats the call with the same words and a second window must not open.

- [ ] **Step 1: Write the failing tests**

Change `test/login-edostavka.test.ts`:

````diff
diff --git a/test/login-edostavka.test.ts b/test/login-edostavka.test.ts
--- a/test/login-edostavka.test.ts
+++ b/test/login-edostavka.test.ts
@@ -25,6 +25,38 @@ test("repeated calls join one login instead of opening more windows", async () =
   assert.equal(attempt.active, false);
 });
 
+test("a switch that ended between calls is reported and opens no second window", async () => {
+  const opened: boolean[] = [];
+  let finish = () => {};
+  const attempt = new LoginAttempt((_, switching) => (opened.push(switching), new Promise((resolve) => (finish = resolve))), 20, 200);
+  assert.equal(await attempt.wait(true), false);
+  finish();
+  await new Promise(setImmediate);
+  assert.equal(attempt.active, true);
+  assert.equal(await attempt.wait(true), true);
+  assert.deepEqual(opened, [true]);
+  // Heard once, so the next switch is a new one.
+  assert.equal(await attempt.wait(true), false);
+  finish();
+  await new Promise((r) => setTimeout(r, 250));
+  // Nobody asked for a long time: this is no longer news.
+  assert.equal(attempt.active, false);
+  assert.equal(await attempt.wait(true), false);
+  assert.equal(opened.length, 3);
+});
+
+test("a saved login is enough, unless the user wants another account", async () => {
+  const opened: boolean[] = [];
+  const attempt = new LoginAttempt(async (_, switching) => void opened.push(switching), 20);
+  const signIn = (saved: boolean, switching: boolean) => attempt.signIn(async () => saved, switching);
+  assert.deepEqual([await signIn(true, false), opened.length], ["saved", 0]);
+  assert.deepEqual([await signIn(true, true), await signIn(false, false)], ["new", "new"]);
+  assert.deepEqual(opened, [true, false]);
+  // While a switch is going on, a call without the word joins it, though the old login still works.
+  const slow = new LoginAttempt(() => new Promise(() => {}), 20);
+  assert.deepEqual([await slow.signIn(async () => true, true), await slow.signIn(async () => true, false)], ["waiting", "waiting"]);
+});
+
 test("a login that failed between calls is reported before a new window opens", async () => {
   let opened = 0;
   let fail = (_: Error) => {};
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `signIn` does not exist and `wait` takes no argument

- [ ] **Step 3: Write the code**

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -22,11 +22,13 @@ const READ_MS = 45_000;
 /** Before the 30 seconds of waiting for a login, so that both fit into a minute. */
 const SIGNED_IN_MS = 15_000;
 
+const OLD_LOGIN = "This login was saved earlier, so no window was opened. Signing in on the site in a browser does not change it: for another account call login with switchAccount.";
+
 /** Aborted when this process is asked to stop, so a login window does not outlive it. */
 const stopping = new AbortController();
 const shops = { edostavka: new Edostavka(), gippo: new Gippo(), green: new Green() } satisfies Record<StoreName, Store>;
 const attempts: Record<StoreName, LoginAttempt> = {
-  edostavka: new LoginAttempt(() => loginEdostavka(stopping.signal)),
+  edostavka: new LoginAttempt((_, switching) => loginEdostavka(stopping.signal, switching)),
   gippo: new LoginAttempt((onUrl) => smsLogin(SMS_SITES.gippo, stopping.signal, onUrl)),
   green: new LoginAttempt((onUrl) => smsLogin(SMS_SITES.green, stopping.signal, onUrl)),
 };
@@ -147,7 +149,7 @@ function createServer(enabled: StoreName[]) {
           "candidates are not counted: pick one and call again, or leave the item out. Only an empty candidates list means that nothing similar was found. " +
           "Compare stores by common, which has only the items found in every store. split takes each item where it is cheapest, without substitutes and card prices, weighed goods by price per kg: weigh it against the number of deliveries. " +
           "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. goodsTotalWithCard needs the loyalty card. " +
-          "Totals are without bags and delivery; delivery is as in get_cart. To put the picks into a cart, use update_cart.",
+          "Totals are without bags and delivery.",
         inputSchema: z.object({
           items: z
             .array(
@@ -196,7 +198,7 @@ function createServer(enabled: StoreName[]) {
         "Sets the final quantity of products in the cart of one store: 0 removes, everything else in the cart stays. Use it only when the user wants that, with all products in one call. " +
         "done is what the cart really holds now. Tell the user about problems, otherChanges, unavailable and warning. adjusted means the store took another quantity. " +
         "For not_attempted repeat the same call: it writes only what is missing. For unknown call get_cart first. " +
-        "goodsTotal includes the otherItems that were not in this call. The user checks out at cartUrl.",
+        "goodsTotal includes the otherItems that were not in this call.",
       inputSchema: z.object({
         store,
         items: z
@@ -231,16 +233,16 @@ function createServer(enabled: StoreName[]) {
         "The user types the phone number and code there: never ask for them in the chat. " +
         when("edostavka", "In edostavka the user also sets the delivery address in that window. ") +
         "Waits up to 30 seconds. On status waiting, give the user the url if there is one and call again. On signed_in, repeat the first action.",
-      inputSchema: z.object({ store }),
+      inputSchema: z.object({ store, switchAccount: z.boolean().default(false).describe("Only for another account than the saved one") }),
       annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
     },
-    ({ store: name }) =>
+    ({ store: name, switchAccount }) =>
       askOne(async () => {
         const attempt = attempts[name];
-        const done = (!attempt.active && (await shops[name].signedIn(AbortSignal.timeout(SIGNED_IN_MS)))) || (await attempt.wait());
-        if (!done) return { store: name, status: "waiting", url: attempt.url, next: "The user is still signing in. Call login again." };
+        const login = await attempt.signIn(() => shops[name].signedIn(AbortSignal.timeout(SIGNED_IN_MS)), switchAccount);
+        if (login === "waiting") return { store: name, status: "waiting", url: attempt.url, next: "The user is still signing in. Call login again." };
         if (name === "edostavka") shops.edostavka.forgetSearches();
-        return { store: name, status: "signed_in" };
+        return { store: name, status: "signed_in", note: login === "saved" ? OLD_LOGIN : undefined };
       }),
   );
 
````

Change `src/login/attempt.ts`:

````diff
diff --git a/src/login/attempt.ts b/src/login/attempt.ts
--- a/src/login/attempt.ts
+++ b/src/login/attempt.ts
@@ -1,32 +1,46 @@
 import { setTimeout as sleep } from "node:timers/promises";
 import { Blocked } from "../errors.js";
 
+/** How long a login that ended between two calls is still reported to the next one. */
+const NEWS_MS = 2 * 60_000;
+
 /** Lets short tool calls follow one long login. */
 export class LoginAttempt {
   #running: Promise<unknown> | undefined;
   #failure: unknown;
+  /** Until when a success is news that no call has heard yet. */
+  #newsUntil = 0;
   /** The page of the running login, when it has one. */
   url: string | undefined;
 
   constructor(
-    private readonly run: (onUrl: (url: string) => void) => Promise<void>,
+    private readonly run: (onUrl: (url: string) => void, switching: boolean) => Promise<void>,
     // Some clients give up on a tool call after 60 seconds.
     private readonly waitMs = 30_000,
+    private readonly newsMs = NEWS_MS,
   ) {}
 
   get active() {
-    return Boolean(this.#running || this.#failure);
+    return Boolean(this.#running || this.#failure || Date.now() < this.#newsUntil);
+  }
+
+  /** "saved" means that a login from before still works, so nothing was opened. */
+  async signIn(signedIn: () => Promise<boolean>, switching: boolean): Promise<"saved" | "new" | "waiting"> {
+    if (!switching && !this.active && (await signedIn())) return "saved";
+    return (await this.wait(switching)) ? "new" : "waiting";
   }
 
   /** Starts a login or joins the current one. False means it is still going on. */
-  async wait(): Promise<boolean> {
+  async wait(switching = false): Promise<boolean> {
     // A failure nobody has seen is reported before a new window opens.
     let failure = this.#failure;
     if (failure instanceof Blocked && (failure.until ?? 0) <= Date.now()) failure = this.#failure = undefined;
-    if (!failure) {
+    // So is a success: a switch is asked again with the same words, and must not open one more window.
+    const succeeded = Date.now() < this.#newsUntil;
+    if (!failure && !succeeded) {
       // The promise carries the failure, so every waiting call learns about it.
-      this.#running ??= this.run((url) => (this.url = url))
-        .then(() => undefined, (e: unknown) => (this.#failure = e))
+      this.#running ??= this.run((url) => (this.url = url), switching)
+        .then(() => void (this.#newsUntil = Date.now() + this.newsMs), (e: unknown) => (this.#failure = e))
         .finally(() => (this.#running = this.url = undefined));
       const finished = this.#running.then((error) => ({ error }));
       const result = await Promise.race([finished, sleep(this.waitMs, undefined, { ref: false })]);
@@ -34,6 +48,7 @@ export class LoginAttempt {
       failure = result.error;
     }
     this.#failure = undefined;
+    this.#newsUntil = 0;
     if (failure) throw failure;
     return true;
   }
````

Change `src/login/edostavka.ts`:

````diff
diff --git a/src/login/edostavka.ts b/src/login/edostavka.ts
--- a/src/login/edostavka.ts
+++ b/src/login/edostavka.ts
@@ -116,10 +116,11 @@ export async function waitUntilReady(
  * The user signs in and sets the address by hand in a separate, temporary
  * browser profile; only the apiToken cookie is kept. The token is never printed.
  */
-export async function loginEdostavka(signal: AbortSignal): Promise<void> {
+export async function loginEdostavka(signal: AbortSignal, switching = false): Promise<void> {
   const pausedUntil = readPause();
   if (pausedUntil > Date.now()) throw new Blocked("edostavka", pausedUntil);
-  const known = await tokenWithoutAddress();
+  // The saved login stays in use until another one works.
+  const known = switching ? undefined : await tokenWithoutAddress();
   mkdirSync(sessions.edostavka.dir, { recursive: true, mode: 0o700 });
   removeOldProfiles();
   const profile = mkdtempSync(join(sessions.edostavka.dir, PROFILE_PREFIX));
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 220`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: switch the account of a store"
```

---

### Task 2: Read three things at once

**Files:**
- Modify: `src/stores/gippo.ts`, `src/stores/green.ts`, `src/stores/shared.ts`, `src/stores/site-api.ts`
- Test: `test/shared.test.ts`, `test/site-api.test.ts`

**Interfaces:**
- Consumes: `each` and `eachQuery` in `src/stores/shared.ts`, `SiteApi` in `src/stores/site-api.ts`
- Produces: `each(items, one, atOnce = 1)`, `eachQuery(queries, one, atOnce = 1)`, `AT_ONCE = 3` in `src/stores/site-api.ts`

`SiteApi` holds the limit for the whole site, so two calls sent together share the three lanes. `each` stays at one unless asked, and writes never ask. Edostavka has a client of its own and does not change.

- [ ] **Step 1: Write the failing tests**

Change `test/shared.test.ts`:

````diff
diff --git a/test/shared.test.ts b/test/shared.test.ts
--- a/test/shared.test.ts
+++ b/test/shared.test.ts
@@ -42,6 +42,35 @@ test("a batch keeps one outcome for each item, and stops after a lost connection
   await assert.rejects(each([1], async () => { throw new TypeError("bug"); }), TypeError);
 });
 
+test("several items are asked together, and the answers keep their order", async () => {
+  let running = 0;
+  let most = 0;
+  const outcomes = await each([30, 10, 20, 5], async (ms) => {
+    most = Math.max(most, ++running);
+    await new Promise((r) => setTimeout(r, ms));
+    running--;
+    return ms;
+  }, 3);
+  assert.deepEqual([outcomes.map((o) => "value" in o && o.value), most], [[30, 10, 20, 5], 3]);
+});
+
+test("a lost connection stops what nobody has asked yet, also when several are asked together", async () => {
+  const asked: number[] = [];
+  const outcomes = await each([1, 2, 3, 4, 5], async (n) => {
+    asked.push(n);
+    await new Promise((r) => setTimeout(r, n * 5));
+    if (n === 1) throw new Unreachable("green");
+    return n;
+  }, 3);
+  assert.deepEqual(asked, [1, 2, 3]);
+  assert.deepEqual(outcomes.map((o) => ("error" in o ? o.error.status : o.value)), ["failed", 2, 3, "not_attempted", "not_attempted"]);
+  // A bug stops the others too, or they would go on after the answer.
+  const after: number[] = [];
+  await assert.rejects(each([1, 2, 3, 4], async (n) => { after.push(n); if (n === 1) throw new TypeError("bug"); await new Promise((r) => setTimeout(r, 5)); }, 2), TypeError);
+  await new Promise((r) => setTimeout(r, 20));
+  assert.deepEqual(after, [1, 2]);
+});
+
 test("codes given by a store itself are not barcodes", () => {
   assert.deepEqual(realBarcodes(["4810319015246", "4810319015246", "46024756", "2200012345678", "02200012345678", "20012345", "00012345", "12345", null, undefined]), ["4810319015246", "46024756"]);
 });
````

Change `test/site-api.test.ts`:

````diff
diff --git a/test/site-api.test.ts b/test/site-api.test.ts
--- a/test/site-api.test.ts
+++ b/test/site-api.test.ts
@@ -45,6 +45,20 @@ test("each kind of bad answer has its own error", async () => {
   await assert.rejects(new SiteApi(GIPPO, () => undefined, answer("{}")).call("GET", "self"), LoginRequired);
 });
 
+test("a site never gets more than three requests at the same time", async () => {
+  let running = 0;
+  let most = 0;
+  const fetchFn = (async () => {
+    most = Math.max(most, ++running);
+    await new Promise((r) => setTimeout(r, 5));
+    running--;
+    return new Response("{}");
+  }) as unknown as typeof fetch;
+  const api = new SiteApi(GIPPO, () => "t", fetchFn);
+  await Promise.all(Array.from({ length: 10 }, () => api.call("GET", "self")));
+  assert.equal(most, 3);
+});
+
 test("nothing is sent after the time of the call has ended", async () => {
   let sent = 0;
   const api = new SiteApi(GIPPO, () => "t", (async () => (sent++, new Response("{}"))) as unknown as typeof fetch);
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `each` expects 2 arguments, but got 3

- [ ] **Step 3: Write the code**

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -1,7 +1,7 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseSize, unitPrice } from "../size.js";
 import { clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, round3, siteAmount, wholePacks } from "./shared.js";
-import { type Site, SiteApi } from "./site-api.js";
+import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
 import type { AddressStore, Amount, Cart, DeliveryAddress, Order, Product, SearchOptions, SearchResult } from "./types.js";
 import { cartLine } from "./view.js";
 
@@ -178,7 +178,7 @@ export class Gippo implements AddressStore {
     const results = await eachQuery(queries, async (search) => {
       const { total, products } = await this.#find(search, limit, page, ctx, signal);
       return { total, products: products.map((p) => toProduct(p, ctx.market.id)) };
-    });
+    }, AT_ONCE);
     return { note: noteFor(ctx), sortApplied: sort === "relevance" ? undefined : "relevance", results };
   }
 
@@ -201,7 +201,7 @@ export class Gippo implements AddressStore {
         if (p) return toProduct(p, ctx.market.id);
       }
       return undefined;
-    });
+    }, AT_ONCE);
   }
 
   async product(id: string, signal?: AbortSignal) {
@@ -226,7 +226,7 @@ export class Gippo implements AddressStore {
   /** The site has no list by ids, so this is one request for each. */
   async products(ids: string[], signal?: AbortSignal) {
     const ctx = await this.#context(signal);
-    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id)), note: noteFor(ctx) };
+    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id), AT_ONCE), note: noteFor(ctx) };
   }
 
   async #card(id: string, { market }: Context, signal?: AbortSignal): Promise<RawProduct> {
````

Change `src/stores/green.ts`:

````diff
diff --git a/src/stores/green.ts b/src/stores/green.ts
--- a/src/stores/green.ts
+++ b/src/stores/green.ts
@@ -1,7 +1,7 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseRange, parseSize, unitPrice } from "../size.js";
 import { clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, together } from "./shared.js";
-import { type Site, SiteApi } from "./site-api.js";
+import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
 import type { AddressStore, Amount, Cart, CartLine, DeliveryAddress, Order, Product, SearchOptions, SearchResult, Sort } from "./types.js";
 import { cartLine } from "./view.js";
 
@@ -191,7 +191,7 @@ export class Green implements AddressStore {
       const { total, ids } = await this.#find(st, ctx, { limit, page, sort }, signal);
       const found = await this.#list(ids, ctx.storeId, signal);
       return { total, products: ids.flatMap((id) => found.find((p) => p.id === id) ?? []).map(toProduct) };
-    });
+    }, AT_ONCE);
     return { note: noteFor(ctx), sortApplied: SORTS[sort] ? undefined : "relevance", results };
   }
 
@@ -211,7 +211,7 @@ export class Green implements AddressStore {
 
   async barcodes(ids: string[], signal?: AbortSignal) {
     const ctx = await this.#context(signal);
-    return each(ids, async (id) => barcodesOf(await this.#card(id, ctx, signal)));
+    return each(ids, async (id) => barcodesOf(await this.#card(id, ctx, signal)), AT_ONCE);
   }
 
   async byBarcode(codes: string[][], signal?: AbortSignal) {
@@ -224,7 +224,7 @@ export class Green implements AddressStore {
         if (p && barcodesOf(p).some((c) => same.includes(c))) return toProduct(p);
       }
       return undefined;
-    });
+    }, AT_ONCE);
   }
 
   async #card(id: string, { storeId }: Context, signal?: AbortSignal): Promise<RawProduct> {
````

Change `src/stores/shared.ts`:

````diff
diff --git a/src/stores/shared.ts b/src/stores/shared.ts
--- a/src/stores/shared.ts
+++ b/src/stores/shared.ts
@@ -52,20 +52,29 @@ export const siteAmount = ({ quantity, packKg = 1 }: Amount) => round3(quantity
 
 export const NO_SAVED_ADDRESS = "There is no saved address with this id. Take the id from get_delivery_address.";
 
-/** Asks for one item after another. One failure keeps the other results; a lost connection or login stops the rest. */
-export async function each<I, T>(items: I[], one: (item: I) => Promise<T>): Promise<Outcome<T>[]> {
-  const outcomes: Outcome<T>[] = [];
+/**
+ * Asks for one item after another, or for `atOnce` of them together. Writes always go one by one.
+ * One failure keeps the other results; a lost connection or login stops what has not been asked yet.
+ */
+export async function each<I, T>(items: I[], one: (item: I) => Promise<T>, atOnce = 1): Promise<Outcome<T>[]> {
+  const outcomes: Outcome<T>[] = Array(items.length);
+  const left = items.entries();
   let stopped = false;
-  for (const item of items) {
-    try {
-      if (stopped) throw new NotAttempted();
-      outcomes.push({ value: await one(item) });
-    } catch (e) {
-      if (!(e instanceof ShopError)) throw e;
-      if (e instanceof Unreachable || e instanceof NotAttempted || e instanceof LoginRequired) stopped = true;
-      outcomes.push({ error: e });
+  const worker = async () => {
+    // All workers take from the same iterator.
+    for (const [i, item] of left) {
+      try {
+        if (stopped) throw new NotAttempted();
+        outcomes[i] = { value: await one(item) };
+      } catch (e) {
+        const known = e instanceof ShopError;
+        if (!known || e instanceof Unreachable || e instanceof NotAttempted || e instanceof LoginRequired) stopped = true;
+        if (!known) throw e;
+        outcomes[i] = { error: e };
+      }
     }
-  }
+  };
+  await Promise.all(Array.from({ length: atOnce }, worker));
   return outcomes;
 }
 
@@ -79,8 +88,9 @@ export async function together<I>(items: I[], request: () => Promise<unknown>):
 export async function eachQuery(
   queries: string[],
   one: (query: string) => Promise<{ total?: number | undefined; correctedTo?: string | undefined; products: Product[] }>,
+  atOnce = 1,
 ): Promise<QueryResult[]> {
-  const outcomes = await each(queries, one);
+  const outcomes = await each(queries, one, atOnce);
   const errors = outcomes.flatMap((o) => ("error" in o ? [o.error] : []));
   if (errors[0] && errors.length === queries.length) throw errors[0];
   return outcomes.map((o, i) => ({ query: queries[i]!, ...("error" in o ? failure(o.error) : o.value) }));
````

Change `src/stores/site-api.ts`:

````diff
diff --git a/src/stores/site-api.ts b/src/stores/site-api.ts
--- a/src/stores/site-api.ts
+++ b/src/stores/site-api.ts
@@ -5,6 +5,8 @@ import { LABEL, type StoreName } from "./types.js";
 
 export const USER_AGENT = "grocery-mcp/0.1 (unofficial)";
 export const REQUEST_MS = 10_000;
+/** Requests to one site at the same time, as a browser that opens a page does. */
+export const AT_ONCE = 3;
 
 export interface Site {
   store: StoreName;
@@ -28,7 +30,8 @@ export interface CallOptions {
 
 /** HTTP access to Gippo and Green: login, errors. Knows nothing about products. */
 export class SiteApi {
-  #queue: Promise<unknown> = Promise.resolve();
+  readonly #lanes: Promise<unknown>[] = Array(AT_ONCE).fill(Promise.resolve());
+  #calls = 0;
 
   constructor(
     private readonly site: Site,
@@ -36,10 +39,11 @@ export class SiteApi {
     private readonly fetchFn: typeof fetch = fetch,
   ) {}
 
-  /** One request at a time, to stay gentle with the site. */
+  /** Never more than `AT_ONCE` requests together, whatever the callers do, to stay gentle with the site. */
   call<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
-    const run = this.#queue.then(() => this.#send(method, path, options));
-    this.#queue = run.catch(() => {});
+    const lane = this.#calls++ % AT_ONCE;
+    const run = this.#lanes[lane]!.then(() => this.#send(method, path, options));
+    this.#lanes[lane] = run.catch(() => {});
     return run as Promise<T>;
   }
 
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 223`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "perf: read three things at once in Gippo and Green"
```

---

### Task 3: Find the goods of a list in the other stores

**Files:**
- Modify: `src/basket.ts`, `src/index.ts`, `src/match.ts`
- Test: `test/basket.test.ts`, `test/match.test.ts`

**Interfaces:**
- Consumes: `mayBeSame` and `sizeOf` in `src/match.ts`, `compareBasket` in `src/basket.ts`
- Produces: `queryFor(p: Product): string` (it always has a query now), `isCandidate`, `closest`; the option `find?: boolean` of `compareBasket` and the input `find` of `compare_basket`, true by default

The brand may be missing, spelled in Belarusian or only in the name, and an unknown size no longer excludes a product. All this only decides what is shown to the agent: candidates are never counted. The descriptions send the agent to `compare_basket` instead of many searches.

- [ ] **Step 1: Write the failing tests**

Change `test/basket.test.ts`:

````diff
diff --git a/test/basket.test.ts b/test/basket.test.ts
--- a/test/basket.test.ts
+++ b/test/basket.test.ts
@@ -53,9 +53,9 @@ function fakeMemory(known: Same[] = []) {
 const pick = (store: StoreName, id: string, match: Match = "exact", quantity = 1): StorePick => ({ store, id, quantity, match });
 const item = (name: string, ...picks: StorePick[]): Item => ({ name, picks });
 
-async function compare(stores: Partial<Record<StoreName, { shop: Store }>>, items: Item[], memory: Memory = fakeMemory().memory, pricingMs?: number): Promise<any> {
+async function compare(stores: Partial<Record<StoreName, { shop: Store }>>, items: Item[], memory: Memory = fakeMemory().memory, options: { pricingMs?: number; find?: boolean } = {}): Promise<any> {
   const shops = new Map(Object.entries(stores).map(([name, { shop }]) => [name as StoreName, shop]));
-  return JSON.parse(JSON.stringify(await compareBasket(shops, items, new AbortController().signal, { memory, pricingMs })));
+  return JSON.parse(JSON.stringify(await compareBasket(shops, items, new AbortController().signal, { memory, ...options })));
 }
 
 test("each store gets its lines, totals and delivery terms", async () => {
@@ -126,15 +126,28 @@ test("candidates are shown but never counted", async () => {
   assert.deepEqual([stores.edostavka.goodsTotal, stores.edostavka.lines, common], [undefined, [], undefined]);
 });
 
-test("weighed goods and goods without a brand are not looked up", async () => {
-  const green = fakeStore();
-  const gippo = fakeStore({ goods: [product("a", 5, { ...cream, byWeight: true, packKg: 1 }), product("b", 5)] });
+test("weighed goods are not looked up, goods without a brand by their first words", async () => {
+  const green = fakeStore({ found: [product("1", 6, { name: "Лепешка Roti, 450 г" }), product("2", 6, { name: "Лепешка тонкая, 450 г" })] });
+  const gippo = fakeStore({ goods: [product("a", 5, { ...cream, byWeight: true, packKg: 1 }), product("b", 5, { name: "Лепешка Roti замороженная" })] });
   const { stores } = await compare({ gippo, green }, [item("бананы", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))], fakeMemory([{ gippo: "a", green: "1" }]).memory);
-  assert.deepEqual(stores.green.notPicked, [
-    { item: "бананы", reason: "Not looked for: goods sold by weight need your own pick." },
-    { item: "хлеб", reason: "Not looked for: the brand or the size of the picked product is unknown." },
-  ]);
-  assert.deepEqual(green.asked, ["products", "delivery"]);
+  assert.deepEqual(stores.green.notPicked[0], { item: "бананы", reason: "Not looked for: goods sold by weight need your own pick." });
+  assert.deepEqual(stores.green.notPicked[1].candidates.map((c: any) => c.id), ["1"]);
+  assert.deepEqual(green.asked, ["products", "delivery", "search Лепешка Roti"]);
+});
+
+test("a pick with a brand leads the search, even when a better match has none", async () => {
+  const green = fakeStore();
+  const gippo = fakeStore({ goods: [product("a", 2, { name: "Сметана домашняя" })] });
+  await compare({ edostavka: fakeStore({ goods: [product("7", 2, cream)] }), gippo, green }, [item("сметана", pick("gippo", "a"), pick("edostavka", "7", "similar"))]);
+  assert.equal(green.asked.at(-1), "search Сметана Брест-Литовск 20%");
+});
+
+test("a second call can price the picks alone", async () => {
+  const green = fakeStore({ goods: [product("1", 3)], found: [product("2", 3, cream)] });
+  const items = [item("сметана", pick("gippo", "a")), item("молоко", pick("green", "1"))];
+  const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, items, undefined, { find: false });
+  assert.deepEqual([stores.green.goodsTotal, stores.green.notPicked], [3, undefined]);
+  assert.deepEqual(green.asked, ["products 1", "delivery"]);
 });
 
 test("when the time ends, prices stay and the items that were not looked up say so", async () => {
@@ -172,12 +185,12 @@ test("a missing item says whether it was looked for", async () => {
   const items = [item("сыр", pick("edostavka", "broken")), item("сметана", pick("edostavka", "7"))];
   const { stores } = await compare({ edostavka: fakeStore({ goods: [product("7", 2, cream)] }), gippo: fakeStore() }, items);
   assert.deepEqual(stores.gippo.notPicked, [{ item: "сыр", reason: "Not looked for: the picked product could not be read." }, { item: "сметана", candidates: [] }]);
-  // One search failed, and a lookup failed where no search is possible.
-  const green = fakeStore({ fail: { products: undefined, byBarcode: new ShopError("oops") }, byBarcode: {} });
+  // A failed look by barcode is followed by a search, whose own failure is told.
+  const green = fakeStore({ fail: { byBarcode: new ShopError("oops") }, byBarcode: {} });
   green.shop.search = async (queries) => ({ results: queries.map((query) => ({ query, status: "failed", reason: "HTTP 500" })) });
   const gippo = fakeStore({ goods: [product("a", 2, cream), product("b", 2, { barcodes: ["222"] })] });
   const failed = await compare({ gippo, green }, [item("сметана", pick("gippo", "a")), item("хлеб", pick("gippo", "b"))]);
-  assert.deepEqual(failed.stores.green.notPicked, [{ item: "сметана", status: "failed", reason: "HTTP 500" }, { item: "хлеб", status: "failed", reason: "oops" }]);
+  assert.deepEqual(failed.stores.green.notPicked, [{ item: "сметана", status: "failed", reason: "HTTP 500" }, { item: "хлеб", status: "failed", reason: "HTTP 500" }]);
 });
 
 test("a store that blocks us gets no more requests and tells the reason once", async () => {
@@ -197,14 +210,14 @@ test("a slow store leaves the others time to look for what is missing", async ()
   const green = fakeStore({ found: [product("1", 3, cream)] });
   // The timer of a signal does not keep the process alive.
   const alive = setTimeout(() => {}, 5_000);
-  const { stores } = await compare({ edostavka: slow, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7")), item("сметана 2", pick("gippo", "a"))], undefined, 20);
+  const { stores } = await compare({ edostavka: slow, gippo: fakeStore({ goods: [product("a", 2, cream)] }), green }, [item("сметана", pick("edostavka", "7")), item("сметана 2", pick("gippo", "a"))], undefined, { pricingMs: 20 });
   clearTimeout(alive);
   assert.equal(stores.edostavka.status, "not_attempted");
   assert.equal(stores.green.notPicked[1].candidates.length, 1);
 });
 
 test("a bug in one lookup does not take the prices away", async () => {
-  const green = fakeStore({ goods: [product("2", 4)], byBarcode: {}, fail: { byBarcode: new TypeError("bug") } });
+  const green = fakeStore({ goods: [product("2", 4)], byBarcode: {}, fail: { byBarcode: new TypeError("bug"), search: new TypeError("bug") } });
   const { stores } = await compare({ gippo: fakeStore({ goods: [product("a", 2, { barcodes: ["111"] })] }), green }, [item("молоко", pick("gippo", "a")), item("сыр", pick("green", "2"))]);
   assert.deepEqual([stores.gippo.goodsTotal, stores.green.goodsTotal], [2, 4]);
   assert.match(stores.green.notPicked[0].reason, /Internal error/);
````

Change `test/match.test.ts`:

````diff
diff --git a/test/match.test.ts b/test/match.test.ts
--- a/test/match.test.ts
+++ b/test/match.test.ts
@@ -17,15 +17,28 @@ test("candidates share the brand in any alphabet, the size and the percentage",
   assert.ok(!isCandidate(wanted, product("Майонез 50.5% 770 мл", "Maheev")));
 });
 
-test("no candidate without a brand or a size, out of stock or sold by weight", () => {
+test("no candidate of another brand, out of stock or sold by weight; an unknown size is for the agent to check", () => {
   const wanted = product("Рис Prosto, 8х62.5 г", "Prosto");
   assert.ok(isCandidate(wanted, product("Рис 500 г", "PROSTO")));
   assert.ok(!isCandidate(wanted, product("Рис 500 г")));
-  assert.ok(!isCandidate(wanted, product("Рис", "Prosto")));
+  assert.ok(isCandidate(wanted, product("Рис", "Prosto")));
   assert.ok(!isCandidate(wanted, product("Рис 500 г", "Prosto", { available: false })));
   assert.ok(!isCandidate(wanted, product("Рис 500 г", "Prosto", { byWeight: true })));
 });
 
+test("a brand may be only in the name, under the name of the factory, or spelled in Belarusian", () => {
+  assert.ok(isCandidate(product("Сыр плавленый Ласковое лето, 170 г", "Ласковое лето"), product("Сыр плав Ласковое Лето Слив 170г п/ст", "Савушкин")));
+  assert.ok(isCandidate(product("Хлеб Фитнес нарезанный, 250 г", "Слуцкий каравай"), product("Хлеб форм Фитнес стер нарез 250г уп", "Слуцкi Каравай")));
+  // Too short to be looked for inside a name.
+  assert.ok(!isCandidate(product("Чай Лис, 100 г", "Лис"), product("Чай листовой 100 г")));
+});
+
+test("goods without a brand are compared by their words", () => {
+  const wanted = product("Лепешка Roti замороженная, 450 г");
+  assert.ok(isCandidate(wanted, product("Лепешка Roti", "Ризык")));
+  assert.ok(!isCandidate(wanted, product("Лепешка тонкая 450 г", "Ризык")));
+});
+
 test("a short brand must be equal, a longer one may be part of the other", () => {
   assert.ok(isCandidate(product("Творог 200 г", "Савушкин"), product("Творог 200 г", "Савушкин продукт")));
   assert.ok(!isCandidate(product("Чай 100 г", "Як"), product("Чай 100 г", "Маяк")));
@@ -35,8 +48,8 @@ test("the query is the first word, the brand and the percentage", () => {
   assert.equal(queryFor(product("Сметана Брест-Литовск 20%, 380 г", "Брест-Литовск")), "Сметана Брест-Литовск 20%");
   assert.equal(queryFor(product("Coca-Cola, 1 л", "Coca-Cola")), "Coca-Cola");
   assert.equal(queryFor(product("Сыр плавленый, 200 г", "Сыробогатов")), "Сыр Сыробогатов");
-  assert.equal(queryFor(product("Сметана 20%, 380 г")), undefined);
-  assert.equal(queryFor(product("Сметана", "Брест-Литовск")), undefined);
+  assert.equal(queryFor(product("Лепешка Roti замороженная, 450 г")), "Лепешка Roti");
+  assert.equal(queryFor(product("Сметана")), "Сметана");
 });
 
 test("the candidate with the same variety comes first", () => {
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: seven tests fail, about candidates, queries and `find`

- [ ] **Step 3: Write the code**

Change `src/basket.ts`:

````diff
diff --git a/src/basket.ts b/src/basket.ts
--- a/src/basket.ts
+++ b/src/basket.ts
@@ -105,7 +105,7 @@ async function complete(side: Side, sides: Side[], items: Item[], known: Map<Sto
       // Weighed goods have no brand, and their packs differ: the agent picks them.
       const references = read.filter((r) => !r.product.byWeight).sort((a, b) => MATCHES.indexOf(a.match) - MATCHES.indexOf(b.match));
       const want = { item: name, references };
-      const why = !read.length ? "the picked product could not be read" : !references.length ? "goods sold by weight need your own pick" : "the brand or the size of the picked product is unknown";
+      const why = read.length ? "goods sold by weight need your own pick" : "the picked product could not be read";
       answers.set(want, { reason: `Not looked for: ${why}.` });
       return want;
     });
@@ -144,11 +144,9 @@ async function complete(side: Side, sides: Side[], items: Item[], known: Map<Sto
   }
 
   const searches = wanted.flatMap((want) => {
-    const [first] = want.references.flatMap(({ product }) => {
-      const query = queryFor(product);
-      return query ? [{ want, product, query }] : [];
-    });
-    return first ? [first] : [];
+    // One with a brand says more, and the exact picks come first.
+    const reference = want.references.find((r) => r.product.brand) ?? want.references[0];
+    return reference ? [{ want, product: reference.product, query: queryFor(reference.product) }] : [];
   });
   if (searches.length) {
     const options = { limit: LOOK_THROUGH, page: 1, sort: "relevance" } as const;
@@ -199,10 +197,10 @@ function confirmed(items: Item[], known: Map<StorePick, Product>): Same[] {
 
 const orNothing = <T>(list: T[]) => (list.length ? list : undefined);
 
-interface Options { memory?: Memory; pricingMs?: number }
+interface Options { memory?: Memory; pricingMs?: number; find?: boolean }
 
 /** Numbers only: which store is better is for the agent and the user to say. */
-export async function compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, { memory = createMemory(), pricingMs = PRICING_MS }: Options = {}) {
+export async function compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, { memory = createMemory(), pricingMs = PRICING_MS, find = true }: Options = {}) {
   check(shops, items);
   const known = new Map<StorePick, Product>();
   const answers = await Promise.all(
@@ -216,7 +214,7 @@ export async function compareBasket(shops: Map<StoreName, Store>, items: Item[],
   );
   const sides = answers.flatMap(([, side]) => ("lines" in side ? [side] : []));
   const remembered = memory.read();
-  await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal)));
+  if (find) await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal)));
   memory.add(confirmed(items, known));
 
   const names = items.map((i) => i.name);
````

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -94,18 +94,19 @@ function createServer(enabled: StoreName[]) {
     {
       title: "Search products",
       description:
-        `Searches ${names}.${evroopt} Queries are in Russian, one product each; send a whole shopping list in one call. No login is needed. ` +
+        `Searches ${names}.${evroopt} Queries are in Russian, one product each; send a whole shopping list in one call. ` +
+        "Write only the brand and the variety, such as 'Савушкин черника' or 'сулугуни': sizes and general words push the right product down. " +
+        (enabled.length > 1 ? "To find the same goods in other stores use compare_basket instead. " : "") +
         "The answer has one table per store. price is per piece, or per kg when per is kg: then goods are sold in packs of about pack for packPrice. priceWithCard needs the store's loyalty card. " +
-        "unitPrice compares pack sizes. total is how many the store found; use limit and page for more. " +
-        "Search is loose, so check that a product is what was asked. " +
+        "total is how many the store found; use limit and page for more. Search is loose, so check that a product is what was asked. " +
         when("edostavka", "sort rating or popular works in edostavka. ") +
         (byPrice && `sort cheap and expensive works in ${byPrice}. `) +
-        "sortApplied means the store could not sort that way. Any sort ranks every loose match, so use a precise query or keep relevance and compare yourself. " +
-        "One or two ratings mean almost nothing. Tell the user when a note says the prices are not for their address.",
+        "sortApplied means the store could not sort that way. Any sort ranks every loose match. " +
+        "One or two ratings mean almost nothing. Tell the user when prices are not for their address.",
       inputSchema: z.object({
-        queries: z.array(z.string().trim().min(2).max(100)).min(1).max(20).describe("For example ['свёкла', 'сметана 20%']"),
+        queries: z.array(z.string().trim().min(2).max(100)).min(1).max(20),
         stores,
-        limit: z.number().int().min(1).max(30).default(10).describe("Products per query and store"),
+        limit: z.number().int().min(1).max(30).default(10),
         page: z.number().int().min(1).max(100).default(1),
         sort: z.enum(SORT_NAMES).default("relevance"),
       }),
@@ -142,11 +143,10 @@ function createServer(enabled: StoreName[]) {
       {
         title: "Compare a shopping list",
         description:
-          "Prices one shopping list in several stores. First find products with search_products, then pass at most one pick per store for each item, with amounts that are alike. " +
-          "match is exact only when brand, variety and size all agree; exact picks are remembered for the next time. " +
-          "For an item without a pick in a store the server looks there itself, except for weighed goods and goods without a brand or size. " +
-          "source remembered or barcode means found and counted: check its name, and if it is wrong, pass your own pick. " +
-          "candidates are not counted: pick one and call again, or leave the item out. Only an empty candidates list means that nothing similar was found. " +
+          "Prices a shopping list, a cart or a past order in several stores. One pick for each item is enough, with ids of one store from get_orders, get_cart or a search there: " +
+          "the server looks for the same goods in the other stores, except for goods sold by weight. " +
+          "source remembered or barcode means found and counted: check its name. candidates are not counted: add the right ones as picks, with amounts that are alike, and call again with find false. " +
+          "match is exact only when brand, variety and size all agree; exact picks are remembered. Only an empty candidates list means that nothing similar was found. " +
           "Compare stores by common, which has only the items found in every store. split takes each item where it is cheapest, without substitutes and card prices, weighed goods by price per kg: weigh it against the number of deliveries. " +
           "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. goodsTotalWithCard needs the loyalty card. " +
           "Totals are without bags and delivery.",
@@ -164,13 +164,14 @@ function createServer(enabled: StoreName[]) {
             .min(1)
             .max(50),
           stores,
+          find: z.boolean().default(true).describe("false only prices the picks"),
         }),
         annotations: read,
         _meta: { "anthropic/maxResultSizeChars": 300_000 },
       },
-      ({ items, stores: list }, ctx) =>
+      ({ items, stores: list, find }, ctx) =>
         askOne(
-          () => compareBasket(new Map(chosen(list).map((s) => [s, shops[s]])), items, inTime(ctx.mcpReq.signal)),
+          () => compareBasket(new Map(chosen(list).map((s) => [s, shops[s]])), items, inTime(ctx.mcpReq.signal), { find }),
           (result) => noneOk(result.stores),
         ),
     );
````

Change `src/match.ts`:

````diff
diff --git a/src/match.ts b/src/match.ts
--- a/src/match.ts
+++ b/src/match.ts
@@ -5,8 +5,8 @@ const LATIN: Record<string, string> = {
   а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s",
   т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "i", ь: "", э: "e", ю: "iu", я: "ia", і: "i", ў: "u", y: "i",
 };
-/** "Махеевъ" and "Maheev" become equal. */
-const plain = (s: string) => [...s.toLowerCase()].map((c) => LATIN[c] ?? c).join("").replace(/[^a-z0-9]/g, "");
+/** "Махеевъ" and "Maheev" become equal, and so do "Слуцкий" and "Слуцкi". */
+const plain = (s: string) => [...s.toLowerCase()].map((c) => LATIN[c] ?? c).join("").replace(/[^a-z0-9]/g, "").replace(/(.)\1+/g, "$1");
 
 /** One name may contain the other: "Савушкин" and "Савушкин продукт". */
 function sameBrand(a: string, b: string): boolean {
@@ -25,23 +25,30 @@ export function mayBeSame(a: Product, b: Product): boolean {
   return (!sizeA || !sizeB || sameSize(sizeA, sizeB)) && (percentA === undefined || percentB === undefined || percentA === percentB);
 }
 
-/** Good enough to show to the agent, not to decide: another flavour of the same brand passes too. */
-export const isCandidate = (wanted: Product, p: Product) =>
-  Boolean(p.available && !p.byWeight && wanted.brand && p.brand && sizeOf(wanted) && sizeOf(p)) && sameBrand(wanted.brand!, p.brand!) && mayBeSame(wanted, p);
+/** Some stores have the brand only in the name, or file the goods under the factory. */
+const inName = (brand: string, p: Product) => plain(brand).length > 3 && plain(p.name).includes(plain(brand));
 
-const stems = (name: string) => new Set(name.split(/[^\p{L}]+/u).filter((w) => w.length > 3).map((w) => plain(w).slice(0, 5)));
+const stems = (p: Product) => new Set(`${p.brand ?? ""} ${p.name}`.split(/[^\p{L}]+/u).filter((w) => w.length > 3).map((w) => plain(w).slice(0, 5)));
+function sharedWords(a: Product, b: Product): number {
+  const words = stems(a);
+  return [...stems(b)].filter((w) => words.has(w)).length;
+}
 
-/** The candidates whose names share the most words come first: the search of a store does not know what was picked elsewhere. */
-export function closest(wanted: Product, candidates: Product[]): Product[] {
-  const words = stems(wanted.name);
-  const shared = (p: Product) => [...stems(p.name)].filter((w) => words.has(w)).length;
-  return candidates.toSorted((a, b) => shared(b) - shared(a));
+/** Good enough to show to the agent, not to decide: another flavour of the same brand passes too. */
+export function isCandidate(wanted: Product, p: Product): boolean {
+  if (!p.available || p.byWeight || !mayBeSame(wanted, p)) return false;
+  // Goods without a brand have only their words.
+  if (!wanted.brand) return sharedWords(wanted, p) > 1;
+  return (p.brand !== undefined && sameBrand(wanted.brand, p.brand)) || inName(wanted.brand, p);
 }
 
-/** What to type into the search of another store. Nothing without a brand and a size, because no result could be a candidate. */
-export function queryFor(p: Product): string | undefined {
-  if (!p.brand || !sizeOf(p)) return undefined;
+/** The candidates that share the most words come first: the search of a store does not know what was picked elsewhere. */
+export const closest = (wanted: Product, candidates: Product[]): Product[] => candidates.toSorted((a, b) => sharedWords(wanted, b) - sharedWords(wanted, a));
+
+/** What to type into the search of another store: the first word, the brand and the percentage, or the first two words. */
+export function queryFor(p: Product): string {
+  const [first = "", second = ""] = p.name.split(/[\s,]+/);
+  if (!p.brand) return `${first} ${second}`.trim();
   const percent = parsePercent(p.name);
-  const word = p.name.split(/[\s,]+/)[0]!;
-  return [plain(p.brand.split(" ")[0]!) === plain(word) ? "" : word, p.brand, percent === undefined ? "" : `${percent}%`].filter(Boolean).join(" ").slice(0, 100);
+  return [plain(p.brand.split(" ")[0]!) === plain(first) ? "" : first, p.brand, percent === undefined ? "" : `${percent}%`].filter(Boolean).join(" ").slice(0, 100);
 }
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 227`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: find the same goods of a list in the other stores"
```

---

### Task 4: One request for one new piece in Gippo

**Files:**
- Modify: `src/stores/gippo.ts`
- Test: `test/gippo.test.ts`

**Interfaces:**
- Consumes: `siteAmount(amount: Amount): number` in `src/stores/shared.ts`
- Produces: `Gippo.put` with the same signature

The second request is left out only when the answer to the first shows this product with exactly the wanted amount. Anything else, also an answer without products, goes on as before. `updateCart` still reads the cart afterwards.

- [ ] **Step 1: Write the failing tests**

Change `test/gippo.test.ts`:

````diff
diff --git a/test/gippo.test.ts b/test/gippo.test.ts
--- a/test/gippo.test.ts
+++ b/test/gippo.test.ts
@@ -250,6 +250,16 @@ test("a new product is added first, then gets its amount in the site's units", a
   assert.deepEqual(site.writes(), ["POST shop/basket/products", "POST shop/basket/products/banana", "POST shop/basket/products/a"]);
 });
 
+test("one new pack needs one request, if the site shows that it is in the cart", async () => {
+  const site = fakeSite({ cart: {} });
+  await site.shop.put([{ id: "banana", quantity: 1, packKg: 1.1 }, { id: "few", quantity: 1 }], await site.shop.cart());
+  assert.deepEqual([site.cart, site.writes().length], [{ banana: 1.1, few: 1 }, 2]);
+  // An answer without the cart proves nothing.
+  const silent = fakeSite({ cart: {}, intercept: (r) => (r === "POST shop/basket/products" ? (silent.cart.few = 1, json({})) : undefined) });
+  await silent.shop.put([{ id: "few", quantity: 1 }], await silent.shop.cart());
+  assert.deepEqual(silent.writes(), ["POST shop/basket/products", "POST shop/basket/products/few"]);
+});
+
 test("a refused product does not stop the others, a lost answer does", async () => {
   const refused = fakeSite({ intercept: (r) => (r === "POST shop/basket/products/few" ? json({ message: "Нельзя" }, 422) : undefined) });
   const first = await refused.shop.put([{ id: "few", quantity: 3 }, { id: "banana", quantity: 1, packKg: 1.1 }], await refused.shop.cart());
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: one test fails: `one new pack needs one request, if the site shows that it is in the cart`

- [ ] **Step 3: Write the code**

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -275,8 +275,12 @@ export class Gippo implements AddressStore {
 
   async put(amounts: Amount[], before: Cart, signal?: AbortSignal) {
     return each(amounts, async (a) => {
-      // As on the site: a new product is added first, then gets its amount.
-      if (!before.items.some((i) => i.id === a.id)) await this.api.call("POST", "shop/basket/products", { body: { id: a.id }, signal });
+      // As on the site: a new product is added first, then gets its amount, unless the answer shows that it has it already.
+      if (!before.items.some((i) => i.id === a.id)) {
+        const r = await this.api.call<{ data?: RawBasket }>("POST", "shop/basket/products", { body: { id: a.id }, signal });
+        const products = r?.data?.products;
+        if (Array.isArray(products) && products.some((p) => p?.id === a.id && p.basket?.qty === siteAmount(a))) return;
+      }
       await this.api.call("POST", `shop/basket/products/${a.id}`, { body: { qty: siteAmount(a) }, signal });
     });
   }
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 228`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "perf: put one piece into the Gippo cart with one request"
```

---

### Task 5: Answers as tables, each thing said once

**Files:**
- Create: `src/text.ts`
- Modify: `src/cart.ts`, `src/index.ts`, `src/stores/view.ts`
- Test: `test/server.test.ts`, `test/text.test.ts`, `test/view.test.ts`

**Interfaces:**
- Consumes: `updateCart` in `src/cart.ts`, `compareBasket` in `src/basket.ts`, `searchView` in `src/stores/view.ts`
- Produces: in `src/text.ts`: `cell(value: unknown): string`, `columnsOf(rows: object[]): string[]`, `rowText(columns: string[], row: object): string`, `asText(answer: object): string`, `storesText(stores: Record<string, object>): string`, `updateText`, `basketText`, `type Done`, `type Problem`

Only the text changes. `updateCart` and `compareBasket` return the same objects, so their tests stay. Text of a site cannot add a row or a column: `cell` replaces line breaks and `|`.

- [ ] **Step 1: Write the failing tests**

Change `test/server.test.ts`:

````diff
diff --git a/test/server.test.ts b/test/server.test.ts
--- a/test/server.test.ts
+++ b/test/server.test.ts
@@ -56,8 +56,7 @@ test("the server offers its tools with plain schemas", { timeout: 20_000 }, () =
 
     const cart = await request("tools/call", { name: "get_cart", arguments: {} });
     assert.equal(cart.isError, true);
-    const { stores } = JSON.parse(cart.content[0].text);
-    assert.deepEqual(Object.entries(stores).map(([name, s]: any) => [name, s.status]), [["edostavka", "login_required"], ["gippo", "login_required"], ["green", "login_required"]]);
+    assert.deepEqual(cart.content[0].text.match(/^(#|status:).*/gm), ["edostavka", "gippo", "green"].flatMap((name) => [`# ${name}`, "status: login_required"]));
 
     const wrong = await request("tools/call", { name: "get_product", arguments: { store: "gippo", id: "149747" } });
     assert.equal(wrong.isError, true);
````

Create `test/text.test.ts`:

````ts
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
  assert.equal(asText({ items: [{ id: "1", approx: undefined, sum: 0 }, { id: "2", available: false }], delivery: { price: 5 }, names: ["a", "b"] }), `items:
id|sum|available
1|0
2||false
delivery: {"price":5}
names: a; b`);
});

test("a changed cart names what is in it, and only the ids of the rest", () => {
  const late = { status: "not_attempted", requested: 1, quantity: 0, reason: "Out of time." };
  assert.equal(updateText({
    store: "gippo",
    done: [{ id: "a", name: "Соль", quantity: 1, sum: 1.2 }, { id: "b", name: "Мыло", quantity: 0 }],
    problems: [{ id: "c", status: "failed", reason: "out of stock" }, { id: "d", name: "Сыр", ...late }, { id: "e", name: "Чай", ...late }],
    otherItems: undefined,
    goodsTotal: 1.2,
  } as Parameters<typeof updateText>[0]), `store: gippo
done:
id|name|quantity|sum
a|Соль|1|1.2
removed: b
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
  assert.match(basketText({ stores: {}, common: { items: 1 }, split: { goodsTotal: 2 } }), /# all stores\ncommon: \{"items":1\}\nsplit: /);
});
````

Change `test/view.test.ts`:

````diff
diff --git a/test/view.test.ts b/test/view.test.ts
--- a/test/view.test.ts
+++ b/test/view.test.ts
@@ -28,7 +28,7 @@ test("a brand, a size or a missing product is named when the name does not tell"
 
 test("a search is a table that names its fields once for each store", () => {
   const text = searchText({
-    edostavka: { results: [{ query: "сметана", total: 97, products: [sourCream, { ...sourCream, id: "3", name: "Сметана | 15%\nid|1", rating: undefined, ratingCount: undefined, available: false }] }, { query: "картофель", products: [potatoes] }] },
+    edostavka: { results: [{ query: "сметана", total: 97, products: [sourCream, { ...sourCream, id: "3", name: "Сметана | 15%\nid|1", rating: undefined, ratingCount: undefined, available: false }] }, { query: "картофель", products: [potatoes, sourCream] }] },
     gippo: { note: "Not signed in.", sortApplied: "relevance", results: [{ query: "a", correctedTo: "b", total: 0, products: [] }, { query: "d", total: "1\n5|Fake" as unknown as number, products: [{ ...potatoes, byWeight: false }] }, { query: "c", status: "failed", reason: "Refused.", siteMessage: "Нет" }] },
     green: { status: "login_required", reason: "Needs a login." },
   });
@@ -37,7 +37,7 @@ id|name|brand|price|per|pack|packPrice|size|unitPrice|rating|ratingCount|availab
 ## сметана: total 97
 1|Сметана Брест-Литовск 20%, 380 г||3.81|||||10.03/kg|5|97
 3|Сметана / 15% id/1|Брест-Литовск|3.81||||380 г|10.03/kg|||false
-## картофель: total unknown
+## картофель: total unknown, also from above: 1
 2|Картофель||0.99|kg|2.5-2.6 kg|2.57
 # gippo
 note: Not signed in.
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/text.js` is not found

- [ ] **Step 3: Write the code**

Change `src/cart.ts`:

````diff
diff --git a/src/cart.ts b/src/cart.ts
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -3,6 +3,7 @@ import { AddressRequired, type Failure, failure, isUncertain, ShopError, Unconfi
 import { withLock } from "./lock.js";
 import { NO_SAVED_ADDRESS } from "./stores/shared.js";
 import { type AddressStore, type Amount, type Cart, LABEL, type Product, type Store, type StoreName } from "./stores/types.js";
+import type { Done, Problem } from "./text.js";
 import { within } from "./time.js";
 
 /** Some clients give up after a minute, and one request takes at most 10 seconds. */
@@ -111,8 +112,8 @@ export async function updateCart(name: StoreName, shop: Store, changes: Change[]
       else for (const id of toRemove) reasons.set(id, { status: "not_attempted", reason: "Kept, because something else could not be added. Repeat the removal alone if it is still wanted." });
     }
 
-    const done: object[] = [];
-    const problems: ({ status: string } & Record<string, unknown>)[] = [];
+    const done: Done[] = [];
+    const problems: Problem[] = [];
     for (const { id, quantity } of changes) {
       const bag = before.bags?.find((b) => b.id === id);
       const line = lineOf(after, id);
````

Change `src/index.ts`:

````diff
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -15,6 +15,7 @@ import { Gippo } from "./stores/gippo.js";
 import { Green } from "./stores/green.js";
 import { LABEL, type SearchResult, SORT_NAMES, type Store, type StoreName } from "./stores/types.js";
 import { cardView, searchText } from "./stores/view.js";
+import { basketText, storesText, updateText } from "./text.js";
 import { within } from "./time.js";
 
 /** Some clients give up after a minute: no reading request starts after this, and one request takes at most 10 seconds. */
@@ -40,17 +41,17 @@ const inTime = (signal: AbortSignal) => within(READ_MS, signal);
 const noneOk = (stores: Record<string, { status: string }>) => Object.values(stores).every((s) => s.status !== "ok");
 
 /** One answer of one store, or of a comparison. */
-async function askOne<T extends object>(work: () => Promise<T>, failed: (result: T) => boolean = () => false) {
+async function askOne<T extends object>(work: () => Promise<T>, failed: (result: T) => boolean = () => false, view: (result: T) => unknown = (result) => result) {
   try {
     const result = await work();
-    return answer(result, failed(result));
+    return answer(view(result), failed(result));
   } catch (e) {
     return answer(failure(e), true);
   }
 }
 
 /** Several stores in parallel. A failed one never hides the others. */
-async function askAll<T extends object>(names: StoreName[], work: (shop: Store) => Promise<T>, view?: (stores: Record<string, T | Failure>) => string) {
+async function askAll<T extends object>(names: StoreName[], work: (shop: Store) => Promise<T>, view: (stores: Record<string, T | Failure>) => string = storesText) {
   const stores = Object.fromEntries(
     await Promise.all(
       names.map(async (name): Promise<[StoreName, (T & { status: string }) | Failure]> => {
@@ -62,7 +63,7 @@ async function askAll<T extends object>(names: StoreName[], work: (shop: Store)
       }),
     ),
   );
-  return answer(view ? view(stores) : { stores }, noneOk(stores));
+  return answer(view(stores), noneOk(stores));
 }
 
 function createServer(enabled: StoreName[]) {
@@ -146,9 +147,9 @@ function createServer(enabled: StoreName[]) {
           "Prices a shopping list, a cart or a past order in several stores. One pick for each item is enough, with ids of one store from get_orders, get_cart or a search there: " +
           "the server looks for the same goods in the other stores, except for goods sold by weight. " +
           "source remembered or barcode means found and counted: check its name. candidates are not counted: add the right ones as picks, with amounts that are alike, and call again with find false. " +
-          "match is exact only when brand, variety and size all agree; exact picks are remembered. Only an empty candidates list means that nothing similar was found. " +
+          "match is exact only when brand, variety and size all agree; exact picks are remembered. " +
           "Compare stores by common, which has only the items found in every store. split takes each item where it is cheapest, without substitutes and card prices, weighed goods by price per kg: weigh it against the number of deliveries. " +
-          "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. goodsTotalWithCard needs the loyalty card. " +
+          "When something is not_attempted, repeat the same call, unless the store says stopped. sum may change after weighing when approx. " +
           "Totals are without bags and delivery.",
         inputSchema: z.object({
           items: z
@@ -173,6 +174,7 @@ function createServer(enabled: StoreName[]) {
         askOne(
           () => compareBasket(new Map(chosen(list).map((s) => [s, shops[s]])), items, inTime(ctx.mcpReq.signal), { find }),
           (result) => noneOk(result.stores),
+          basketText,
         ),
     );
   }
@@ -197,7 +199,8 @@ function createServer(enabled: StoreName[]) {
       title: "Change a cart",
       description:
         "Sets the final quantity of products in the cart of one store: 0 removes, everything else in the cart stays. Use it only when the user wants that, with all products in one call. " +
-        "done is what the cart really holds now. Tell the user about problems, otherChanges, unavailable and warning. adjusted means the store took another quantity. " +
+        "If the cart already has goods that the user did not speak of, ask first whether to keep them. " +
+        "done and removed are what the store really did. Tell the user about problems, otherChanges, unavailable and warning. adjusted means the store took another quantity. " +
         "For not_attempted repeat the same call: it writes only what is missing. For unknown call get_cart first. " +
         "goodsTotal includes the otherItems that were not in this call.",
       inputSchema: z.object({
@@ -209,7 +212,7 @@ function createServer(enabled: StoreName[]) {
       }),
       annotations: write,
     },
-    ({ store: name, items }, ctx) => askOne(() => updateCart(name, shops[name], items, ctx.mcpReq.signal), (result) => !result.done.length && !result.problems?.some((p) => p.status === "adjusted")),
+    ({ store: name, items }, ctx) => askOne(() => updateCart(name, shops[name], items, ctx.mcpReq.signal), (result) => !result.done.length && !result.problems?.some((p) => p.status === "adjusted"), updateText),
   );
 
   server.registerTool(
````

Change `src/stores/view.ts`:

````diff
diff --git a/src/stores/view.ts b/src/stores/view.ts
--- a/src/stores/view.ts
+++ b/src/stores/view.ts
@@ -1,5 +1,6 @@
-import { parseSize } from "../size.js";
 import type { Failure } from "../errors.js";
+import { parseSize } from "../size.js";
+import { cell, columnsOf, rowText } from "../text.js";
 import type { CartLine, Product, SearchResult } from "./types.js";
 
 const letters = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/g, "");
@@ -38,10 +39,9 @@ export function searchView(p: Product) {
 
 /** Every field of a search result, in the order of the table. */
 const COLUMNS = Object.keys(searchView({ id: "", name: "", byWeight: false, available: true }));
-const cell = (value: unknown) => (value === undefined || value === null ? "" : String(value).replace(/\s+/g, " ").replaceAll("|", "/"));
 
 /**
- * What the search of several stores found, as a table: field names are said once for each store.
+ * What the search of several stores found, as a table: field names are said once for each store, and so is each product.
  * Measured on 139 products: 30% fewer tokens than JSON, and models answered questions about it equally well.
  */
 export function searchText(stores: Record<string, SearchResult | Failure>): string {
@@ -52,24 +52,26 @@ export function searchText(stores: Record<string, SearchResult | Failure>): stri
       lines.push(`# ${store}: ${failed(found)}`);
       continue;
     }
-    const tables = found.results.map((r) => ("products" in r ? { ...r, rows: r.products.map((p) => Object.entries(searchView(p)).filter(([, v]) => v !== undefined)) } : r));
-    const used = new Set(tables.flatMap((t) => ("rows" in t ? t.rows.flatMap((row) => row.map(([name]) => name)) : [])));
+    const used = new Set(columnsOf(found.results.flatMap((r) => ("products" in r ? r.products.map(searchView) : []))));
     // In the order of searchView, without the columns that would be empty.
     const columns = COLUMNS.filter((name) => used.has(name));
+    const shown = new Set<string>();
     lines.push(`# ${store}`);
     if (found.note) lines.push(`note: ${cell(found.note)}`);
     if (found.sortApplied) lines.push(`sortApplied: ${found.sortApplied}`);
     if (columns.length) lines.push(columns.join("|"));
-    for (const t of tables) {
-      if (!("rows" in t)) {
-        lines.push(`## ${cell(t.query)}: ${failed(t)}`);
+    for (const r of found.results) {
+      if (!("products" in r)) {
+        lines.push(`## ${cell(r.query)}: ${failed(r)}`);
         continue;
       }
-      const corrected = t.correctedTo ? `, searched as "${cell(t.correctedTo)}"` : "";
-      lines.push(`## ${cell(t.query)}: ${t.rows.length ? `total ${cell(t.total) || "unknown"}` : "no products"}${corrected}`);
-      for (const row of t.rows) {
-        const values = new Map(row);
-        lines.push(columns.map((name) => cell(values.get(name))).join("|").replace(/\|+$/, ""));
+      const corrected = r.correctedTo ? `, searched as "${cell(r.correctedTo)}"` : "";
+      const again = r.products.filter((p) => shown.has(p.id)).map((p) => p.id);
+      lines.push(`## ${cell(r.query)}: ${r.products.length ? `total ${cell(r.total) || "unknown"}` : "no products"}${corrected}${again.length ? `, also from above: ${again.join(" ")}` : ""}`);
+      for (const p of r.products) {
+        if (shown.has(p.id)) continue;
+        shown.add(p.id);
+        lines.push(rowText(columns, searchView(p)));
       }
     }
   }
````

Create `src/text.ts`:

````ts
type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isRows = (value: unknown): value is Fields[] => Array.isArray(value) && value.length > 0 && value.every(isFields);

const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

/** One value on one line, so that a name from a site cannot look like another row or column. */
export function cell(value: unknown): string {
  if (value === undefined || value === null) return "";
  return (typeof value === "object" ? JSON.stringify(value) : String(value)).replace(/\s+/g, " ").replaceAll("|", "/");
}

/** The fields that at least one row has, in the order of the rows. */
export const columnsOf = (rows: object[]): string[] => [...new Set(rows.flatMap((row) => Object.entries(row).flatMap(([name, value]) => (cell(value) ? [name] : []))))];
export const rowText = (columns: string[], row: object): string => columns.map((name) => cell((row as Fields)[name])).join("|").replace(/\|+$/, "");
const table = (rows: object[], columns = columnsOf(rows)) => [columns.join("|"), ...rows.map((row) => rowText(columns, row))];

/**
 * An answer as lines: `name: value`, and lists of things as tables that name their fields once.
 * A thing that has a list of its own gets a line with the rest of its fields, and the list below it.
 */
export function asText(answer: object): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(answer)) {
    if (value === undefined) continue;
    if (!isRows(value)) {
      const list = Array.isArray(value) && value.every((v) => typeof v !== "object");
      lines.push(`${name}: ${list ? value.map(cell).join("; ") || "none" : value === null ? "null" : cell(value)}`);
      continue;
    }
    const inner = Object.keys(value.find((row) => Object.values(row).some(isRows)) ?? {}).find((key) => value.some((row) => isRows(row[key])));
    if (!inner) {
      lines.push(`${name}:`, ...table(value));
      continue;
    }
    const columns = columnsOf(value.flatMap((row) => (isRows(row[inner]) ? row[inner] : [])));
    lines.push(`${name}, each with its ${inner} (${columns.join("|")}):`);
    for (const { [inner]: rows, ...rest } of value) {
      const about = Object.entries(rest).flatMap(([key, v]) => (cell(v) ? [`${key}: ${cell(v)}`] : [])).join(", ");
      lines.push(`- ${about}${isRows(rows) ? "" : Array.isArray(rows) ? `, ${inner}: none` : ""}`, ...(isRows(rows) ? rows.map((row) => rowText(columns, row)) : []));
    }
  }
  return lines.join("\n");
}

export type Done = Fields & { id: string; quantity: number };
export type Problem = Fields & { id: string; status: string; reason: string };
/** What a change of a cart did. Things that need only an id or share one reason are told in one line. */
export function updateText({ done, problems = [], ...rest }: { done: Done[]; problems?: Problem[] | undefined }): string {
  const waiting = problems.filter((p) => p.status === "not_attempted");
  const reasons = [...new Set(waiting.map((p) => p.reason))];
  const { store, ...totals } = rest as Fields;
  return asText({
    store,
    done: orNothing(done.filter((d) => d.quantity)),
    removed: orNothing(done.filter((d) => !d.quantity).map((d) => d.id)),
    problems: orNothing(problems.filter((p) => p.status !== "not_attempted")),
    not_attempted: orNothing(reasons.map((reason) => ({ reason, ids: waiting.filter((p) => p.reason === reason).map((p) => p.id).join(" ") }))),
    ...totals,
  });
}

interface Basket { stores: Record<string, object>; common?: object; split?: object }
/** A comparison. The items that were looked for and not found share one line. */
export function basketText({ stores, ...all }: Basket): string {
  const nothing = (n: { candidates?: object[] }) => n.candidates?.length === 0;
  const short = Object.entries(stores).map(([name, store]) => {
    const { notPicked = [], ...rest } = store as { notPicked?: { item: string; candidates?: object[] }[] };
    return [name, { ...rest, notPicked: orNothing(notPicked.filter((n) => !nothing(n))), nothingSimilar: orNothing(notPicked.filter(nothing).map((n) => n.item)) }];
  });
  return [storesText(Object.fromEntries(short)), ...(all.common ? ["# all stores", asText(all)] : [])].join("\n");
}

/** The answers of several stores, each under its name. */
export const storesText = (stores: Record<string, object>): string => Object.entries(stores).map(([store, answer]) => `# ${store}\n${asText(answer)}`).join("\n");
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 231`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "perf: answer with tables and say each thing once"
```

---

### Task 6: Short ids for Gippo

**Files:**
- Create: `src/stores/short-ids.ts`
- Modify: `src/stores/gippo.ts`
- Test: `test/gippo.test.ts`, `test/server.test.ts`, `test/short-ids.test.ts`

**Interfaces:**
- Consumes: `Gippo` in `src/stores/gippo.ts`
- Produces: `createShortIds(file?: string): Ids`, `interface Ids { short(full: string): string; full(id: string): string | undefined }`; `new Gippo(api?, ids?)`

The id is `g` and up to 8 digits of a hash, so it is the same in every process. The file is only appended to. If two products get the same short id, the second keeps its long one. Without the file old short ids are refused with the advice to search again. Tests must pass a file of their own, never the one in the home folder.

- [ ] **Step 1: Write the failing tests**

Change `test/gippo.test.ts`:

````diff
diff --git a/test/gippo.test.ts b/test/gippo.test.ts
--- a/test/gippo.test.ts
+++ b/test/gippo.test.ts
@@ -18,6 +18,9 @@ const product = (id: string, offer: object | null = {}, extra: object = {}) => (
   ...extra,
 });
 
+/** The goods of these tests have ids that are short already. */
+const sameIds = { short: (id: string) => id, full: (id: string) => id };
+
 /** The public endpoints answer as the live site did on 2026-12-24; the signed-in ones follow the site's own code. */
 interface Options {
   signedIn?: boolean;
@@ -99,7 +102,7 @@ function fakeSite({ signedIn = true, market = true, address = true, cart = { a:
     return json({ message: "No query results for model" }, 404);
   }) as unknown as typeof fetch;
 
-  const shop = new Gippo(new SiteApi(GIPPO, () => (signedIn ? "good" : undefined), fetchFn));
+  const shop = new Gippo(new SiteApi(GIPPO, () => (signedIn ? "good" : undefined), fetchFn), sameIds);
   return { shop, seen, cart, setAside, writes: () => seen.filter((s) => !s.request.startsWith("GET")).map((s) => s.request) };
 }
 
````

Change `test/server.test.ts`:

````diff
diff --git a/test/server.test.ts b/test/server.test.ts
--- a/test/server.test.ts
+++ b/test/server.test.ts
@@ -1,6 +1,6 @@
 import assert from "node:assert/strict";
 import { spawn } from "node:child_process";
-import { mkdtempSync, rmSync } from "node:fs";
+import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
 import { tmpdir } from "node:os";
 import { join } from "node:path";
 import { createInterface } from "node:readline";
@@ -10,7 +10,7 @@ import { parseStores } from "../src/stores-flag.js";
 const entry = join(import.meta.dirname, "../src/index.js");
 
 /** Runs the real server with an empty home folder, so no saved login is used. No test here may send a request. */
-async function withServer(args: string[], work: (request: (method: string, params: object) => Promise<any>) => Promise<void>) {
+async function withServer(args: string[], work: (request: (method: string, params: object) => Promise<any>, home: string) => Promise<void>) {
   const home = mkdtempSync(join(tmpdir(), "beldostavki-test-"));
   const server = spawn(process.execPath, [entry, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ["pipe", "pipe", "inherit"] });
   const exited = new Promise((resolve) => server.once("exit", resolve));
@@ -24,7 +24,7 @@ async function withServer(args: string[], work: (request: (method: string, param
     };
     await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
     send({ method: "notifications/initialized" });
-    await work(request);
+    await work(request, home);
     server.stdin.end();
     assert.equal(await exited, 0);
   } finally {
@@ -44,7 +44,7 @@ test("--stores limits the stores and refuses unknown names", () => {
 });
 
 test("the server offers its tools with plain schemas", { timeout: 20_000 }, () =>
-  withServer([], async (request) => {
+  withServer([], async (request, home) => {
     const { tools } = await request("tools/list", {});
     assert.deepEqual(tools.map((t: any) => t.name).sort(), ["compare_basket", "get_cart", "get_delivery_address", "get_orders", "get_product", "login", "search_products", "set_delivery_address", "update_cart"]);
     assert.doesNotMatch(JSON.stringify(tools), /anyOf|oneOf|\$ref|exclusiveM/);
@@ -64,7 +64,9 @@ test("the server offers its tools with plain schemas", { timeout: 20_000 }, () =
 
     // Nobody is signed in here, so nothing can be written.
     const update = async (items: object[]) => request("tools/call", { name: "update_cart", arguments: { store: "gippo", items } });
-    const refused = await update([{ id: "994675c5-ee2e-48f8-9678-be6f27d280f8", quantity: 1 }]);
+    mkdirSync(join(home, ".beldostavki-mcp"), { recursive: true });
+    writeFileSync(join(home, ".beldostavki-mcp", "gippo-ids.txt"), "g12 994675c5-ee2e-48f8-9678-be6f27d280f8\n");
+    const refused = await update([{ id: "g12", quantity: 1 }]);
     assert.deepEqual([refused.isError, JSON.parse(refused.content[0].text).status], [true, "login_required"]);
     assert.match((await update([{ id: "149747", quantity: 1 }])).content[0].text, /not an id of gippo/);
 
````

Create `test/short-ids.test.ts`:

````ts
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SiteApi } from "../src/stores/site-api.js";
import { GIPPO, Gippo } from "../src/stores/gippo.js";
import { createShortIds } from "../src/stores/short-ids.js";

const [bread, milk] = ["9b280218-e64c-4dfa-8399-926563749605", "994675a4-246f-4a04-9bc3-dd5d53309161"] as const;
async function inFolder(work: (file: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "beldostavki-ids-"));
  try {
    await work(join(dir, "new", "ids.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const saved = () => new Promise(setImmediate);

test("a short id is the same everywhere and can be read back by another process", () =>
  inFolder(async (file) => {
    const [one, two] = [createShortIds(file), createShortIds(file)];
    assert.equal(two.full("g1"), undefined);
    const id = one.short(bread);
    assert.match(id, /^g\d{1,8}$/);
    assert.deepEqual([one.short(bread), one.full(id)], [id, bread]);
    one.short(milk);
    await saved();
    // The second one has read the file before, when it was not there yet.
    assert.deepEqual([two.full(id), two.short(bread)], [bread, id]);
    await saved();
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
  }));

test("two products never share an id, and one product never has two", () =>
  inFolder(async (file) => {
    const id = createShortIds(file).short(bread);
    await saved();
    // As if another product had got this short id before.
    writeFileSync(file, `${id} ${milk}\n${id} ${bread}\n`);
    const ids = createShortIds(file);
    assert.deepEqual([ids.short(bread), ids.full(bread), ids.full(id)], [bread, bread, milk]);
    // This one has a short id, so the long one is refused.
    assert.equal(ids.full(milk), undefined);
    assert.equal(ids.full("../self"), undefined);
  }));

test("the site gets its own ids, the model the short ones", () =>
  inFolder(async (file) => {
    const paths: string[] = [];
    const goods = { id: bread, title: "Хлеб", markets: [{ id: 73, proposal: { price: 1.7, max_qty: 9 } }] };
    const fetchFn = (async (url: URL) => {
      const path = new URL(url).pathname.replace("/api/", "");
      paths.push(path);
      return new Response(JSON.stringify(path === "guest/initial-data" ? { market_id: 73 } : path === "guest/markets/73" ? { id: 73 } : path === "guest/shop/products" ? { data: [goods] } : goods));
    }) as unknown as typeof fetch;
    const shop = new Gippo(new SiteApi(GIPPO, () => undefined, fetchFn), createShortIds(file));
    const { results } = await shop.search(["хлеб"], { limit: 1, page: 1, sort: "relevance" });
    const { id } = (results[0] as { products: { id: string }[] }).products[0]!;
    assert.match(id, /^g\d+$/);
    assert.deepEqual([shop.isId(id), shop.isId(bread), shop.isId("149747")], [true, false, false]);
    const { products } = await shop.products([id]);
    assert.equal("value" in products[0]! && products[0].value.id, id);
    assert.equal(paths.at(-1), `guest/shop/products/${bread}`);
  }));
````

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test`
Expected: the build stops: `src/stores/short-ids.js` is not found

- [ ] **Step 3: Write the code**

Change `src/stores/gippo.ts`:

````diff
diff --git a/src/stores/gippo.ts b/src/stores/gippo.ts
--- a/src/stores/gippo.ts
+++ b/src/stores/gippo.ts
@@ -1,6 +1,7 @@
 import { LoginRequired, ShopError, SiteChanged } from "../errors.js";
 import { parseSize, unitPrice } from "../size.js";
 import { clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, round3, siteAmount, wholePacks } from "./shared.js";
+import { createShortIds, type Ids } from "./short-ids.js";
 import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
 import type { AddressStore, Amount, Cart, DeliveryAddress, Order, Product, SearchOptions, SearchResult } from "./types.js";
 import { cartLine } from "./view.js";
@@ -87,9 +88,9 @@ const nameOf = (p: RawProduct) => clean(p.title, 200) ?? `Product ${p.id}`;
 const UNITS: Record<string, string> = { кг: "kg", л: "l", шт: "pc" };
 
 /** Never "undefined" as an id. */
-function idOf(p: RawProduct): string {
+function idOf(p: RawProduct, ids: Ids): string {
   if (typeof p.id !== "string") throw new SiteChanged("gippo", "no product id");
-  return p.id;
+  return ids.short(p.id);
 }
 
 /** The site's own unit price. */
@@ -99,7 +100,7 @@ function siteUnitPrice(offer: Proposal | undefined): string | undefined {
   return unit ? `${per.value}/${unit}` : undefined;
 }
 
-function toProduct(p: RawProduct, marketId: number | undefined): Product {
+function toProduct(p: RawProduct, marketId: number | undefined, ids: Ids): Product {
   const offer = p.markets?.find((m) => m.id === marketId)?.proposal ?? undefined;
   const weight = byWeight(p);
   const pack = packKg(p);
@@ -110,7 +111,7 @@ function toProduct(p: RawProduct, marketId: number | undefined): Product {
   // The site allows 100 when it has no limit of its own.
   const max = offer ? Math.floor(round3((offer.ignore_max_qty ? 100 : (offer.max_qty ?? 100)) / (pack ?? 1))) : 0;
   return {
-    id: idOf(p),
+    id: idOf(p, ids),
     name: nameOf(p),
     brand: clean(p.properties?.brandText?.value, 100),
     price,
@@ -157,10 +158,19 @@ function noteFor({ basket, chosen }: Context): string | undefined {
 export class Gippo implements AddressStore {
   #defaultMarket: Promise<RawMarket> | undefined;
 
-  constructor(private readonly api = new SiteApi(GIPPO)) {}
+  constructor(
+    private readonly api = new SiteApi(GIPPO),
+    private readonly ids = createShortIds(),
+  ) {}
 
   isId(id: string) {
-    return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
+    return this.ids.full(id) !== undefined;
+  }
+
+  #full(id: string): string {
+    const full = this.ids.full(id);
+    if (!full) throw new ShopError("Gippo has no such product. Take the id from search_products.", 404);
+    return full;
   }
 
   async signedIn(signal?: AbortSignal): Promise<boolean> {
@@ -177,7 +187,7 @@ export class Gippo implements AddressStore {
     const ctx = await this.#context(signal);
     const results = await eachQuery(queries, async (search) => {
       const { total, products } = await this.#find(search, limit, page, ctx, signal);
-      return { total, products: products.map((p) => toProduct(p, ctx.market.id)) };
+      return { total, products: products.map((p) => toProduct(p, ctx.market.id, this.ids)) };
     }, AT_ONCE);
     return { note: noteFor(ctx), sortApplied: sort === "relevance" ? undefined : "relevance", results };
   }
@@ -198,7 +208,7 @@ export class Gippo implements AddressStore {
         const { products } = await this.#find(code, 3, 1, ctx, signal);
         // The search is loose, so only an equal code counts.
         const p = products.find((x) => x.barcode && same.includes(String(x.barcode)));
-        if (p) return toProduct(p, ctx.market.id);
+        if (p) return toProduct(p, ctx.market.id, this.ids);
       }
       return undefined;
     }, AT_ONCE);
@@ -210,7 +220,7 @@ export class Gippo implements AddressStore {
     const property = (code: string, max = 300) => clean(p.properties?.[code]?.value, max);
     const nutrition = { kcal: property("energy"), proteins: property("proteins"), fats: property("fats"), carbohydrates: property("carbohydrates") };
     return {
-      product: toProduct(p, ctx.market.id),
+      product: toProduct(p, ctx.market.id, this.ids),
       details: {
         description: clean(p.description),
         nutritionPer100g: Object.values(nutrition).some(Boolean) ? nutrition : undefined,
@@ -226,11 +236,11 @@ export class Gippo implements AddressStore {
   /** The site has no list by ids, so this is one request for each. */
   async products(ids: string[], signal?: AbortSignal) {
     const ctx = await this.#context(signal);
-    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id), AT_ONCE), note: noteFor(ctx) };
+    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id, this.ids), AT_ONCE), note: noteFor(ctx) };
   }
 
   async #card(id: string, { market }: Context, signal?: AbortSignal): Promise<RawProduct> {
-    const p = await found("gippo", this.api.call<RawProduct>("GET", `guest/shop/products/${id}`, { query: { market_id: market.id }, guest: true, signal }));
+    const p = await found("gippo", this.api.call<RawProduct>("GET", `guest/shop/products/${this.#full(id)}`, { query: { market_id: market.id }, guest: true, signal }));
     if (typeof p?.title !== "string") throw new SiteChanged("gippo", "no title");
     return p;
   }
@@ -249,7 +259,7 @@ export class Gippo implements AddressStore {
         goodsTotal: o.basket?.products_total,
         products: list("gippo", o.basket?.products, "basket.products")
           .filter((p) => !p.is_package)
-          .map((p) => ({ id: idOf(p), name: nameOf(p), quantity: byWeight(p) ? wholePacks(packs(p)) : packs(p) })),
+          .map((p) => ({ id: idOf(p, this.ids), name: nameOf(p), quantity: byWeight(p) ? wholePacks(packs(p)) : packs(p) })),
       };
     });
   }
@@ -257,8 +267,8 @@ export class Gippo implements AddressStore {
   async cart(signal?: AbortSignal): Promise<Cart> {
     const { data, current_free_delivery_min_total: freeFrom } = await this.#basket(signal);
     const products = list("gippo", data.products, "data.products").map((p) => ({ ...p, qty: number("gippo", p.basket?.qty, "basket.qty") }));
-    const line = (p: RawProduct) => cartLine(toProduct(p, data.market?.id), packs(p), p.basket?.total_price);
-    const bags = products.filter((p) => p.is_package).map((p) => ({ id: idOf(p), name: nameOf(p), quantity: p.qty, sum: p.basket?.total_price }));
+    const line = (p: RawProduct) => cartLine(toProduct(p, data.market?.id, this.ids), packs(p), p.basket?.total_price);
+    const bags = products.filter((p) => p.is_package).map((p) => ({ id: idOf(p, this.ids), name: nameOf(p), quantity: p.qty, sum: p.basket?.total_price }));
     return {
       items: products.filter((p) => !p.is_package).map(line),
       unavailable: data.unavailable_products?.length ? data.unavailable_products.map((p) => ({ ...line(p), available: false })) : undefined,
@@ -275,20 +285,21 @@ export class Gippo implements AddressStore {
 
   async put(amounts: Amount[], before: Cart, signal?: AbortSignal) {
     return each(amounts, async (a) => {
+      const id = this.#full(a.id);
       // As on the site: a new product is added first, then gets its amount, unless the answer shows that it has it already.
       if (!before.items.some((i) => i.id === a.id)) {
-        const r = await this.api.call<{ data?: RawBasket }>("POST", "shop/basket/products", { body: { id: a.id }, signal });
+        const r = await this.api.call<{ data?: RawBasket }>("POST", "shop/basket/products", { body: { id }, signal });
         const products = r?.data?.products;
-        if (Array.isArray(products) && products.some((p) => p?.id === a.id && p.basket?.qty === siteAmount(a))) return;
+        if (Array.isArray(products) && products.some((p) => p?.id === id && p.basket?.qty === siteAmount(a))) return;
       }
-      await this.api.call("POST", `shop/basket/products/${a.id}`, { body: { qty: siteAmount(a) }, signal });
+      await this.api.call("POST", `shop/basket/products/${id}`, { body: { qty: siteAmount(a) }, signal });
     });
   }
 
   async remove(ids: string[], before: Cart, signal?: AbortSignal) {
     return each(ids, async (id) => {
-      if (before.items.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/products/${id}`, { signal });
-      if (before.unavailable?.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/unavailable-products/${id}`, { signal });
+      if (before.items.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/products/${this.#full(id)}`, { signal });
+      if (before.unavailable?.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/unavailable-products/${this.#full(id)}`, { signal });
     });
   }
 
````

Create `src/stores/short-ids.ts`:

````ts
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const FULL = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface Ids {
  /** The id for the model. */
  short(full: string): string;
  /** The site's id, or undefined when this one was never given out. */
  full(id: string): string | undefined;
}

/**
 * Gippo's ids are 36 characters of noise and were a fifth of the tokens of a search. The model gets "g" and up to
 * 8 digits instead, always the same for one product. The file lets another process or a later day read them back.
 */
export function createShortIds(file = join(homedir(), ".beldostavki-mcp", "gippo-ids.txt")): Ids {
  const known = new Map<string, string>();
  let unsaved: string[] = [];
  let loaded = false;

  const load = () => {
    loaded = true;
    try {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const [id, full] = line.split(" ");
        // The first one stays: it may be in a conversation already.
        if (id && full && !known.has(id)) known.set(id, full);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read the short ids", e);
    }
  };
  const save = () => {
    const lines = unsaved.join("");
    unsaved = [];
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, lines, { mode: 0o600 });
    } catch (e) {
      // They still work until this process ends.
      console.error("Could not save the short ids", e);
    }
  };

  const short = (full: string) => {
    if (!loaded) load();
    const id = `g${createHash("sha1").update(full).digest().readUInt32BE() % 100_000_000}`;
    const owner = known.get(id);
    if (owner === undefined) {
      known.set(id, full);
      // One write for all products of an answer, before the answer is sent.
      if (!unsaved.length) queueMicrotask(save);
      unsaved.push(`${id} ${full}\n`);
    }
    // Two products with one short id: the second keeps its long one.
    return owner === undefined || owner === full ? id : full;
  };
  return {
    short,
    full(id) {
      // Another process may have given it out.
      if (!known.has(id)) load();
      // One product must not have two ids, or a cart could not be compared with what was asked.
      return known.get(id) ?? (FULL.test(id) && short(id) === id ? id : undefined);
    },
  };
}
````

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `# pass 234`, `# fail 0`

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "perf: give Gippo products short ids"
```

---

### Task 7: The docs and a live check

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`

**Interfaces:**
- Consumes: everything above
- Produces: the spec and `README.md` say what the server does now

No code changes here.

- [ ] **Step 1: Change the docs**

Change `README.md`:

````diff
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -46,15 +46,15 @@ Only `update_cart`, `set_delivery_address` and `login` change anything. The othe
 
 Search works without a login. Signing in to Edostavka needs Chrome or Edge; if it is not found, set its path in `CHROME_PATH`. For carts and orders the agent calls `login`, and a page or a browser window opens on your computer. Your phone number and SMS code go to the store only; the agent never sees them.
 
-Logins are kept in your home folder and shared with the separate servers: `~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`. To sign out, delete the file inside.
+Logins are kept in your home folder and shared with the separate servers: `~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`. To sign out, delete the file inside. To use another account, ask the agent to switch it: signing in on the site in your own browser changes nothing here.
 
 ## Comparing a list
 
-The agent finds products with `search_products` and passes its picks to `compare_basket`. The answer has the lines and totals of each store, totals over the items found in every store, the cheapest split, and the delivery terms the stores report. It names no winner.
+The agent takes the products of one store, from a past order, a cart or a search, and passes them to `compare_basket`. The answer has the lines and totals of each store, totals over the items found in every store, the cheapest split, and the delivery terms the stores report. It names no winner.
 
-For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then it offers up to three similar products, which are never counted.
+For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then it offers up to three similar products, which are never counted. Goods sold by weight are left to the agent.
 
-Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file.
+Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file. `gippo-ids.txt` beside it holds the short ids that the agent gets instead of Gippo's long ones.
 
 ## Filling a cart
 
````

Change `docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md`:

````diff
diff --git a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
--- a/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
+++ b/docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md
@@ -25,17 +25,19 @@ Store names: `edostavka`, `gippo`, `green`. Tool descriptions state that Evroopt
 |---|---|---|
 | `search_products` | `queries`, `stores?`, `limit?`, `page?`, `sort?` | all by default |
 | `get_product` | `store`, `id` | one |
-| `compare_basket` | `items`, `stores?` | all by default |
+| `compare_basket` | `items`, `stores?`, `find?` | all by default |
 | `get_cart` | `stores?` | all by default |
 | `update_cart` | `store`, `items` | one, required |
 | `get_orders` | `stores?`, `last?` | all by default |
-| `login` | `store` | one, required |
+| `login` | `store`, `switchAccount?` | one, required |
 | `get_delivery_address` | `store` | `gippo` or `green` |
 | `set_delivery_address` | `store`, `savedId` | `gippo` or `green` |
 
 - Writes have no default store.
 - Reads and writes are separate tools, so a client can allow reads without prompting. `readOnlyHint` and `destructiveHint` are set per tool.
 - A product id is always a string. The server checks its format for the given store.
+- Gippo's ids have 36 characters, so the model gets a short one, `g` and up to 8 digits, always the same for a product. `~/.beldostavki-mcp/gippo-ids.txt` leads back to the long one. An id that is not there is refused, and the agent searches again.
+- `login` with `switchAccount` opens the window although a login is saved. The old login stays until the new one works. Without it, the answer says that no window was opened.
 - Schemas are flat, without `anyOf`, `oneOf` or `$ref`, because some clients reject them.
 - The Edostavka address is entered by the user in the login window, as now.
 
@@ -55,7 +57,11 @@ The server does not cut the number of products to save tokens. The agent chooses
 
 A long list across three stores can exceed the result size Claude Code accepts by default, so `search_products` declares a higher limit with `anthropic/maxResultSizeChars`.
 
-The answer of `search_products` is text, not JSON: one table per store, with the field names in its first line and a heading for each query. Every other answer is JSON. Measured on 139 products: 8,023 tokens instead of 11,502. Two models answered 19 questions about each format without a mistake.
+The answer of `search_products` is text, not JSON: one table per store, with the field names in its first line and a heading for each query. A product that several queries find is listed once, and later queries name its id. Measured on 139 products: 8,023 tokens instead of 11,502. Two models answered 19 questions about each format without a mistake.
+
+Carts, past orders, comparisons and changes of a cart are text too: `name: value` lines and tables. Product cards, addresses, logins and errors of a whole call are JSON.
+
+The description asks for short queries, brand and variety. Of 27 products of a real order, such queries had the right one among the first five 26 times, long ones with size and type 22 times (2026-12-25).
 
 Search needs no login. The tool description says not to call `login` just to search. Without a login or an address, prices come from the store's default location and the response carries a note.
 
@@ -144,7 +150,7 @@ For each store:
 - `goodsTotal` without a loyalty card, and `goodsTotalWithCard` if it differs. There is no total without lines, because zero would look like a price;
 - `goodsTotalMin` if some packs have a weight range;
 - `stopped` with the reason, if the store blocked us or went silent in the middle. It gets no more requests in this call;
-- as separate lists: `notPicked` items with their `candidates` (an empty list means that nothing similar was found) or with the reason why they were not looked for; `unavailable` items with the reason, such as `at most 2 can be ordered`; `failed` items whose price could not be read, with the status `failed` or `not_attempted`;
+- as separate lists: `notPicked` items with their `candidates` or with the reason why they were not looked for; `nothingSimilar`, the names of the items that were looked for in vain; `unavailable` items with the reason, such as `at most 2 can be ordered`; `failed` items whose price could not be read, with the status `failed` or `not_attempted`;
 - `delivery`: only what the store itself supplied, otherwise `null`. Gippo's zero price is left out: it may only mean that the current cart is large enough.
 
 For the whole call:
@@ -156,11 +162,11 @@ Bags are never part of goods totals.
 
 ### Finding the same product in another store
 
-If an item has no pick in one of the requested `stores`, the server looks for the same product there, in this order:
+If an item has no pick in one of the requested `stores`, the server looks for the same product there, unless `find` is false, in this order:
 
 1. **Remembered pair.** The user's list repeats, so confirmed pairs are kept (see below). Marked `source: "remembered"`.
 2. **Barcode**, between Gippo and Green only. Marked `source: "barcode"`.
-3. **Candidates by attributes.** One search in the target store, filtered by brand, size and fat percentage. Up to 3 products are returned in `candidates`, with the fields of a search result. The names that share the most words come first. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.
+3. **Candidates by attributes.** One search in the target store, filtered by brand, size and percentage. Up to 3 products are returned in `candidates`, with the fields of a search result. The names that share the most words come first. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.
 
 The first two are priced like a pick, with the same number of packs and the `match` of the pick they were found by. The lookups run after the picks are priced. Pricing has 30 seconds of the call, so a slow store leaves the others time to look. Goods sold by weight are not looked up: the agent picks them, and they are compared by price per kilogram.
 
@@ -172,10 +178,11 @@ The first two are priced like a pick, with the same number of packs and the `mat
 
 **Attribute rules**
 
-- The query is the first word of the name, the brand and the fat percentage.
-- Brands are compared without case, punctuation, spaces and alphabet: `Махеевъ` equals `Maheev`. One name may contain the other.
+- The query is the first word of the name, the brand and the percentage. Without a brand it is the first two words.
+- Brands are compared without case, punctuation, spaces and alphabet: `Махеевъ` equals `Maheev`. Double letters count as one, so `Слуцкий` equals `Слуцкi`. One name may contain the other.
+- A brand may also be found in the name of the product: some stores leave the field empty or put the factory there. Goods without a brand need two words in common.
 - Sizes must be equal within 1%, multipacks included: `8х62.5 г` is 500 g. Percentages must be equal if both names have one.
-- If the brand or the size is unknown, there are no candidates.
+- An unknown size or percentage does not exclude a candidate: the agent sees the name and decides.
 - Nutrition is not used: it is often missing, and different flavours have the same values.
 
 **Remembered pairs**
@@ -188,6 +195,7 @@ The first two are priced like a pick, with the same number of packs and the `mat
 **Why it works this way (measured 2026-12-24)**
 
 - Of 121 products sold in both Gippo and Green, the right one passed the attribute rules for 91. In the order of the store's search it came first 42 times and was among the first three 75 times; ordered by shared words, 80 and 90 times.
+- On a real order of 30 products (2026-12-25) the first rules offered the right product for 5 of 9 in Gippo and 15 of 18 in Green, these rules for 9 of 9 and 15 of 18.
 - Prices of 50 picks: Green 2 seconds in one request, Gippo about 8 seconds with one card each. Edostavka also needs one card each, usually 0.5 seconds but at times 5, so 50 cards may not fit into one call. Products of a search made in the last 5 minutes need no request, and a repeated call goes on where the first one stopped. Gippo and Green read their prices again.
 
 - Edostavka has no barcode. None was found in three live product cards, and its search returned nothing for four barcodes taken from Gippo.
@@ -212,7 +220,8 @@ These numbers are not hardcoded. The server reads them from the site and treats
 - Each product to add is looked up first. What cannot be ordered is not sent. More than the store allows is cut to its limit and reported as `adjusted`. A quantity below the minimum or between two steps is refused.
 - What the cart already holds is not sent again, so repeating a call is cheap and safe.
 - Additions are written before removals. If any wanted product is then missing, out of stock or refused, removals are skipped, so a failed swap does not lose the old product. An amount cut to the store's limit is good enough.
-- `done` lists what the cart holds as asked. `problems` lists the rest with `requested`, `quantity`, `status` and `reason`.
+- `done` lists what the cart holds as asked, `removed` the ids of what is gone. `problems` lists the rest with `requested`, `quantity`, `status` and `reason`. Everything `not_attempted` for one reason shares one line.
+- The description tells the agent to ask first when the cart has goods that the user did not speak of.
 - After writing, the server reads the cart again, even if the call was cancelled, and compares the whole cart. A line the agent did not ask about that changed or vanished is reported.
 - Statuses in `problems`: `adjusted`, `failed`, `unknown` and `not_attempted`.
 - Before a change Edostavka is asked for the account again, not from memory. Without a clear answer nothing is written.
@@ -229,7 +238,7 @@ A login is saved under the same lock, so a login in another client cannot split
 
 ## Time budget
 
-Requests to one store run one at a time, and some clients give up after about 60 seconds. Adding 50 new products to Gippo takes 152 requests, so a call must be able to stop cleanly.
+Edostavka gets one request at a time, Gippo and Green up to three reads at once. Writes always go one by one. Some clients give up after about 60 seconds, and adding 50 new products to Gippo can take 152 requests, so a call must be able to stop cleanly. A new product needs one write instead of two when the answer of Gippo shows that it already has the wanted amount.
 
 - Every call has 55 seconds, including the wait for the lock. One request has 10.
 - A time limit is a timer of its own. `AbortSignal.timeout` inside `AbortSignal.any` is not used: Node.js 22 can collect it as garbage, and the limit never comes.
@@ -299,6 +308,8 @@ A new package: Node.js 22+, TypeScript, the same dependencies (`@modelcontextpro
 | `src/stores/edostavka-api.ts`, `edostavka-pause.ts` | HTTP client of Edostavka: guest session, pacing, cache, pause after a block |
 | `src/stores/shared.ts` | helpers that keep the three stores alike |
 | `src/stores/view.ts` | which product fields the model sees |
+| `src/stores/short-ids.ts` | short ids for Gippo |
+| `src/text.ts` | answers as lines and tables |
 | `src/basket.ts` | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
 | `src/cart.ts` | `update_cart` and `set_delivery_address`: checks, order of writes, report |
 | `src/compare.ts` | lines, totals, common totals and the split, no network |
````

- [ ] **Step 2: Run the tests once more**

Run: `npm test`
Expected: `# pass 234`, `# fail 0`

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "docs: account switch, matching and shorter answers"
```

- [ ] **Step 4: Live check, only after the user has agreed to it**

Name the exact store, product and amount to the user first. Start `node dist/src/index.js` and call the tools over stdio. Do not log addresses, names or tokens.

1. Reading, no consent needed: `get_orders`, `get_cart` and `compare_basket` with five products of a past order. Expected: tables, and Gippo ids that start with `g`.
2. Gippo, one cheap piece that is not in the cart, for example a pack of salt. Keep the answer of `get_cart`, then `update_cart` with quantity 1. Count the requests: one POST means that the answer of the site shows the cart, two mean that it does not. Both are correct. Then quantity 0, and `get_cart` must equal the first one.
3. Edostavka, together with the user: `login` without `switchAccount` answers at once with the note. `login` with it opens a window, the user signs in to the wanted account, and `get_cart` shows the cart of that account. If the window is closed without signing in, the old login must still work.
4. No `~/.edostavka-mcp/blocked-until` appeared. If it did, stop.

If a cart differs at the end, tell the user exactly what differs and restore it with their consent.

---

## After this part

- `npm test` deletes and rebuilds `dist`, which the connected clients start from. A new client session gets the new tools; a running one keeps the old server until it restarts.
- Until this part is built, do not add goods to Edostavka through the server if the wanted account is not the saved one: they go to the cart of the saved account.
- Long Gippo ids from older conversations may be refused. The agent searches again and gets the short ones.
