import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { EdostavkaApi } from "../src/stores/edostavka-api.js";
import { Edostavka } from "../src/stores/edostavka.js";
import { Blocked, LoginRequired, NotAttempted, SiteChanged, Unreachable } from "../src/errors.js";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const brokenBody = () => new ReadableStream({ pull: (c) => c.error(new Error("reset")) }, { highWaterMark: 0 });

/** Results of a search, as plain objects. */
const resultsOf = async (search: Promise<{ results: unknown[] }>) => (await search).results as any[];

interface Options {
  address?: boolean;
  token?: string | null;
  /** Shared by several sites to imitate several server processes. */
  pause?: { until: number };
  /** Replaces the home page, where guest sessions come from. */
  home?: () => Response;
  intervalMs?: number;
  /** Return a response, or throw, to replace the normal answer to a request. */
  intercept?: (request: { method: string; path: string; cookie: string; body: any }, seen: { method: string }[]) => Response | undefined;
}

const review = {
  ratings: { rating5Count: 3, rating4Count: 0, rating3Count: 0, rating2Count: 0, rating1Count: 1 },
  reviews: [
    { userName: "СЕКРЕТ", reviewDate: Date.parse("2026-12-22T22:30:00Z") / 1000, review: " Вкусно ".concat("а".repeat(400)), rating: 5 },
    { userName: "СЕКРЕТ", reviewDate: null, review: "", rating: 1 },
  ],
};

/** Imitates what the live site was seen doing on 2026-12-23. */
function fakeSite({ address = true, token = "user", pause = { until: 0 }, intervalMs = 0, home, intercept }: Options = {}) {
  const catalog: Record<number, { name: string; step: number; max: number; unit: string }> = {
    1: { name: "Сметана", step: 1, max: 100, unit: "шт" },
    2: { name: "Картофель", step: 2.6, max: 100, unit: "кг" },
    3: { name: "Икра", step: 1, max: 70, unit: "шт" },
  };
  const seen: { method: string; path: string; cookie: string; body: any }[] = [];
  const raw = (id: number) => {
    const p = catalog[id]!;
    return {
      productId: id, productName: p.name, messages: [], price: { discountedPrice: 2, basePrice: 2, measurePrice: p.unit === "кг" ? "0" : "9.2" },
      productRating: { productRating: 4, productRatingCount: 4 },
      restInformation: { isAvailable: id !== 3, deliveryCountMax: p.max },
      quantityInfo: { quantityInBasket: 0, quantityInOrder: 1, startOrderFrom: p.step, division: p.step, measure: p.unit },
    };
  };
  let guests = 0;
  const session = { token };
  const fetchFn = (async (url: string, init: RequestInit) => {
    const path = new URL(url).searchParams.get("path");
    // Only the headers of the home page matter: its body must not be needed.
    if (!path && home) return (guests++, home());
    if (!path) return new Response(brokenBody(), { headers: { "set-cookie": `apiToken=guest${++guests}; Path=/; HttpOnly` } });
    const cookie = (init.headers as Record<string, string>).Cookie!;
    const method = init.method!;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    seen.push({ method, path, cookie, body });
    const replaced = intercept?.({ method, path, cookie, body }, seen);
    if (replaced) return replaced;
    if (cookie === "apiToken=expired") return json({ unauthorized: true }, 401);
    if (path === "search/full") {
      const start = (body.pageNumber - 1) * body.limit;
      const products = [raw(1), raw(2), raw(3)].slice(start, start + body.limit);
      return json({ listing: { products, productsAmount: 3, pageAmount: Math.ceil(3 / body.limit) }, correction: body.query === "сметанна" ? "Сметана" : "" });
    }
    if (path.startsWith("product/")) return json({ product: { ...raw(1), customPropertyGroup: [{ propertyName: "Жирность", propertyValue: ["20%"] }, { propertyName: "Пусто", propertyValue: null }] }, review });
    if (path === "user/short-profile") return json({ dateRegistration: 1, currentRecipient: address ? { address: "СЕКРЕТ" } : null });
    if (path === "orders") return json({ orders: [{ id: 6 }, { id: 7 }] });
    if (path.startsWith("orders/")) {
      const createdAt = Date.parse("2026-12-22T22:30:00Z") / 1000;
      return json({ id: 7, createdAt, totalPrice: 9, recipient: "СЕКРЕТ", products: [raw(1)] });
    }
    if (path === "basket") return json({ availableItems: [], unavailableItems: [], basketPrice: { paymentAmount: 0 } });
    throw new Error(`unexpected ${method} ${path}`);
  }) as unknown as typeof fetch;

  const memory = { read: () => pause.until, save: (until: number) => void (pause.until = until) };
  const api = new EdostavkaApi(() => session.token ?? undefined, fetchFn, { pause: memory, intervalMs });
  return { shop: new Edostavka(api), api, seen, pause, session, homeVisits: () => guests };
}

/** Without the check of the address, which is asked once and then cached. */
const searches = <T extends { path: string }>(seen: T[]) => seen.filter((r) => r.path === "search/full");

const first5 = { limit: 5, page: 1, sort: "relevance" } as const;

test("search works as a guest, tells how much was found and reuses one session", async () => {
  const { shop, seen } = fakeSite({ token: null });
  const [first, second] = await resultsOf(shop.search(["сметанна", "a&b=c"], { limit: 2, page: 1, sort: "relevance" }));
  assert.deepEqual(first!.products!.map((p: any) => p.name), ["Сметана", "Картофель"]);
  assert.deepEqual([first!.total, first!.correctedTo], [3, "Сметана"]);
  assert.equal(second!.query, "a&b=c");
  assert.equal(second!.correctedTo, undefined);
  assert.equal(seen[1]!.body.query, "a&b=c");
  assert.ok(seen.every((r) => r.cookie === "apiToken=guest1"));
});

test("search passes the page and always the sort, which the site would remember", async () => {
  const { shop, seen } = fakeSite();
  const [result] = await resultsOf(shop.search(["сметана"], { limit: 2, page: 2, sort: "cheap" }));
  assert.deepEqual(result!.products!.map((p: any) => p.name), ["Икра"]);
  await shop.search(["сметана"], first5);
  assert.deepEqual(searches(seen).map((r) => [r.body.pageNumber, r.body.sortId]), [[2, 2], [1, 5]]);
});

test("search falls back to a guest when the saved login has expired", async () => {
  const [result] = await resultsOf(fakeSite({ token: "expired" }).shop.search(["сметана"], first5));
  assert.equal(result!.products!.length, 3);
});

test("an expired guest session is replaced, even if the refusal is not JSON", async () => {
  const { shop, seen } = fakeSite({
    token: null,
    intercept: ({ cookie }, all) => (cookie === "apiToken=guest1" && all.length > 1 ? new Response("<html>", { status: 403 }) : undefined),
  });
  await shop.search(["сметана"], first5);
  await shop.search(["творог"], first5);
  assert.equal(seen.at(-1)!.cookie, "apiToken=guest2");
});

test("one failing query keeps the other results, all failing is an error", async () => {
  const intercept: Options["intercept"] = ({ body }) => (body?.query === "bad" ? json({}, 500) : undefined);
  const [good, bad] = await resultsOf(fakeSite({ intercept }).shop.search(["ok", "bad"], first5));
  assert.equal(good!.products!.length, 3);
  assert.match(bad!.reason!, /HTTP 500/);
  await assert.rejects(fakeSite({ intercept }).shop.search(["bad"], first5), /HTTP 500/);
});

test("a connection lost while reading the body is reported as a network problem", async () => {
  const intercept = () => new Response(brokenBody());
  await assert.rejects(fakeSite({ intercept }).shop.search(["ok"], first5), Unreachable);
});

test("a changed response is an error, not an empty cart or search", async () => {
  const { shop } = fakeSite({ intercept: () => json({}) });
  await assert.rejects(shop.cart(), SiteChanged);
  await assert.rejects(shop.search(["ok"], first5), SiteChanged);
  await assert.rejects(shop.product("1"), SiteChanged);
});

test("missing and expired tokens ask to sign in and never leak the token", async () => {
  await assert.rejects(fakeSite({ token: null }).shop.cart(), LoginRequired);
  await assert.rejects(fakeSite({ token: "expired" }).shop.cart(), (e: Error) => e instanceof LoginRequired && !e.message.includes("expired"));
  assert.equal(await fakeSite({ token: "expired" }).shop.accountState(), "signed_out");
});

test("orders come newest first, with the Minsk date and no personal data", async () => {
  const { shop, seen } = fakeSite();
  const orders = await shop.orders(1);
  assert.equal(seen.at(-1)!.path, "orders/7");
  assert.equal(orders[0]!.date, "2026-12-23");
  assert.equal(orders[0]!.products![0]!.name, "Сметана");
  assert.ok(!JSON.stringify(orders).includes("СЕКРЕТ"));
});

test("one broken order keeps the others", async () => {
  const orders = await fakeSite({ intercept: ({ path }) => (path === "orders/7" ? json({}, 404) : undefined) }).shop.orders(2);
  assert.ok(orders[0]!.error);
  assert.equal(orders[1]!.goodsTotal, 9);
});

const checkPage = (status = 200) => new Response("<!DOCTYPE html><title>Verification</title>", { status });

for (const [name, page] of [
  ["a browser check", () => checkPage()],
  ["an HTML refusal", () => checkPage(403)],
  ["a rate limit", () => json({}, 429)],
] as const) {
  test(`${name} is a block, not a missing login`, async () => {
    const { shop, seen } = fakeSite({ intercept: page, home: checkPage });
    await assert.rejects(shop.cart(), (e: Error) => e instanceof Blocked && !(e instanceof LoginRequired) && /do not call login/.test(e.message));
    await assert.rejects(shop.accountState(), Blocked);
    assert.equal(seen.length, 1);
  });
}

test("a JSON refusal still means a missing login, and a failing server is not a block", async () => {
  await assert.rejects(fakeSite({ intercept: () => json({}, 403) }).shop.cart(), LoginRequired);
  const { shop, pause } = fakeSite({ intercept: () => checkPage(502) });
  await assert.rejects(shop.cart(), Unreachable);
  assert.equal(pause.until, 0);
  // Nor does it get the rest of a list.
  const down = fakeSite({ intercept: () => checkPage(502) });
  await down.shop.products(["1", "2", "3"]);
  assert.equal(down.seen.filter((r) => r.path.startsWith("product/")).length, 1);
});

test("a blocked search sends one request, not one per query", async () => {
  const { shop, seen } = fakeSite({ intercept: () => checkPage() });
  await assert.rejects(shop.search(Array.from({ length: 20 }, (_, i) => `q${i}`), first5), Blocked);
  assert.equal(seen.length, 1);
});

test("an expired login refused with a page still leads to a new login, not to a pause", async () => {
  const intercept: Options["intercept"] = ({ cookie }) => (cookie === "apiToken=old" ? checkPage(403) : undefined);
  const { shop, pause } = fakeSite({ token: "old", intercept });
  assert.equal((await resultsOf(shop.search(["ok"], first5)))[0]!.products!.length, 3);
  await assert.rejects(shop.cart(), LoginRequired);
  assert.equal(await shop.accountState(), "signed_out");
  assert.equal(pause.until, 0);
});

test("an expired login is not tried again for every query", async () => {
  const { shop, seen } = fakeSite({ token: "expired" });
  await shop.search(["a", "b", "c"], first5);
  assert.equal(seen.filter((r) => r.cookie === "apiToken=expired").length, 1);
});

test("a login refused once by mistake is used again after it works", async () => {
  let refuse = true;
  const { shop, seen } = fakeSite({ intercept: ({ cookie }) => (refuse && cookie === "apiToken=user" ? json({}, 403) : undefined) });
  await shop.search(["ok"], first5);
  refuse = false;
  await shop.cart();
  await shop.search(["later"], first5);
  assert.deepEqual([seen.at(-1)!.path, seen.at(-1)!.cookie], ["search/full", "apiToken=user"]);
});

test("a login refused once by mistake is tried again by searches after a while", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    let refuse = true;
    const { shop, seen } = fakeSite({ intercept: ({ cookie }) => (refuse && cookie === "apiToken=user" ? json({}, 403) : undefined) });
    await shop.search(["ok"], first5);
    refuse = false;
    mock.timers.tick(5 * 60_000);
    await shop.search(["ok"], first5);
    assert.equal(seen.at(-1)!.cookie, "apiToken=user");
  } finally {
    mock.timers.reset();
  }
});

test("a search answered for a guest says so as long as it comes from the cache", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    const { shop } = fakeSite({ token: "expired" });
    await shop.search(["ok"], first5);
    mock.timers.tick(5 * 60_000 - 1);
    assert.match((await shop.search(["milk"], first5)).note!, /Not signed in/);
    mock.timers.tick(2);
    assert.match((await shop.search(["milk"], first5)).note!, /Not signed in/);
  } finally {
    mock.timers.reset();
  }
});

test("when the time of the call ends, no further request of it is sent", async () => {
  const time = new AbortController();
  const { shop, seen, homeVisits } = fakeSite({ token: "expired", intercept: () => (time.abort(), undefined) });
  await assert.rejects(shop.search(["ok"], first5, time.signal), NotAttempted);
  assert.deepEqual([seen.length, homeVisits()], [1, 0]);
});

test("reviews are cut, dated in Minsk time and counted by stars", async () => {
  const { details } = await fakeSite().shop.product("1");
  assert.deepEqual(details.ratingsByStars, { 5: 3, 1: 1 });
  assert.equal(details.latestReviews.length, 1);
  assert.equal(details.latestReviews[0]!.date, "2026-12-23");
  assert.ok(details.latestReviews[0]!.text!.length <= 301);
  assert.doesNotMatch(JSON.stringify(details), /СЕКРЕТ/);
});

test("a block of the data alone is not an expired login, even if the home page works", async () => {
  const { shop, pause, homeVisits } = fakeSite({ intercept: () => checkPage(403) });
  await assert.rejects(shop.cart(), Blocked);
  assert.equal(homeVisits(), 1);
  assert.ok(pause.until > Date.now());
});

test("a new guest session refused in JSON is a block too, not a loop", async () => {
  const { shop, seen, homeVisits } = fakeSite({ token: null, intercept: () => json({}, 403) });
  await assert.rejects(shop.search(["a", "b", "c"], first5), Blocked);
  assert.deepEqual([seen.length, homeVisits()], [1, 1]);
});

test("a search from before a login is not reused after it", async () => {
  const site = fakeSite({ token: null, intercept: ({ body }) => void (body?.query === "later" && site.api.clearCache()) });
  const { shop, session, seen } = site;
  await shop.search(["ok"], first5);
  session.token = "user";
  await shop.search(["ok"], first5);
  assert.equal(searches(seen).at(-1)!.cookie, "apiToken=user");

  await shop.search(["later"], first5);
  await shop.search(["later"], first5);
  assert.equal(searches(seen).length, 4);
});

test("a guest refused twice is blocked after at most two searches", async () => {
  const { shop, seen } = fakeSite({ token: null, intercept: (_, all) => (all.length > 1 ? checkPage(403) : undefined) });
  await shop.search(["ok"], first5);
  await assert.rejects(shop.search(["a", "b", "c"], first5), Blocked);
  assert.equal(seen.length, 3);
});

test("a home page without a guest session is a block", async () => {
  let requests = 0;
  const pause = { read: () => 0, save: () => {} };
  const fetchFn = (async () => (requests++, checkPage())) as unknown as typeof fetch;
  const shop = new Edostavka(new EdostavkaApi(() => undefined, fetchFn, { pause, intervalMs: 0 }));
  await assert.rejects(shop.search(["a", "b"], first5), Blocked);
  assert.equal(requests, 1);
});

test("a block in the middle of a search keeps the results found before it", async () => {
  const { shop, seen } = fakeSite({ intercept: ({ body }) => (body.query === "bad" ? checkPage() : undefined) });
  const [good, bad, unsent] = await resultsOf(shop.search(["ok", "bad", "later"], first5));
  assert.equal(good!.products!.length, 3);
  assert.match(bad!.reason!, /not accepting requests/);
  assert.match(unsent!.reason!, /Not asked/);
  assert.equal(seen.length, 2);
});

test("a block stops past orders", async () => {
  const orders = fakeSite({ intercept: ({ path }) => (path.startsWith("orders/") ? checkPage() : undefined) });
  await assert.rejects(orders.shop.orders(2), Blocked);
  assert.equal(orders.seen.length, 2);
});

test("after a block every process leaves the site alone for an hour, then tries once", async () => {
  const pause = { until: 0 };
  const first = fakeSite({ pause, intercept: () => checkPage() });
  await assert.rejects(first.shop.cart(), Blocked);
  assert.ok(Math.abs(pause.until - Date.now() - 3_600_000) < 5_000);

  const second = fakeSite({ pause });
  await assert.rejects(second.shop.search(["ok"], first5), Blocked);
  assert.equal(second.seen.length, 0);

  pause.until = Date.now() - 1;
  assert.equal((await resultsOf(second.shop.search(["ok"], first5)))[0]!.products!.length, 3);
});

test("requests keep a distance from each other, also between the shop and the login window", async () => {
  const times: number[] = [];
  const intercept = () => void times.push(performance.now());
  const [shop, login] = [fakeSite({ intervalMs: 40, intercept }).shop, fakeSite({ intervalMs: 40, intercept }).shop];
  const began = performance.now();
  await Promise.all([shop.search(["a", "b"], first5), login.accountState()]);
  times.sort((a, b) => a - b);
  assert.equal(times.length, 4);
  // Counted from the start: a late timer brings the next request nearer. Timers may also fire a moment early.
  assert.ok(times.every((t, i) => t - began >= 40 * i - 10), times.join());
});

test("the same search is not sent twice, until the cache is cleared", async () => {
  const { shop, api, seen } = fakeSite();
  const again = [await shop.search(["ok"], first5), await shop.search(["ok"], first5)];
  assert.deepEqual(again[0], again[1]);
  assert.equal(searches(seen).length, 1);
  await shop.search(["ok"], { ...first5, page: 2 });
  assert.equal(searches(seen).length, 2);
  api.clearCache();
  await shop.search(["ok"], first5);
  assert.equal(searches(seen).length, 3);
});

test("a cached search is asked again after five minutes", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    const { shop, seen } = fakeSite();
    await shop.search(["ok"], first5);
    mock.timers.tick(5 * 60_000 - 1);
    await shop.search(["ok"], first5);
    assert.equal(searches(seen).length, 1);
    mock.timers.tick(1);
    await shop.search(["ok"], first5);
    assert.equal(searches(seen).length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("a failed search and the cart are never cached", async () => {
  let fail = true;
  const { shop, seen } = fakeSite({ intercept: ({ path }) => (path === "search/full" && fail ? json({}, 500) : undefined) });
  await assert.rejects(shop.search(["ok"], first5));
  fail = false;
  await shop.search(["ok"], first5);
  await shop.cart();
  await shop.cart();
  // Two searches, two carts with their slots, and the address once.
  assert.equal(seen.length, 7);
});

test("a redirect of a request with a login is refused and is not a block", async () => {
  const seen: { path: string | null; redirect: string | undefined }[] = [];
  const pause = { until: 0 };
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ path: new URL(url).searchParams.get("path"), redirect: init.redirect });
    throw new TypeError("unexpected redirect");
  }) as unknown as typeof fetch;
  const api = new EdostavkaApi(() => "user", fetchFn, { pause: { read: () => pause.until, save: (until) => void (pause.until = until) }, intervalMs: 0 });
  await assert.rejects(api.call("GET", "basket"), (e) => e instanceof Unreachable && !(e instanceof Blocked));
  assert.deepEqual(seen, [{ path: "basket", redirect: "error" }]);
  assert.equal(pause.until, 0);
});

test("orders read before the time ended are kept", async () => {
  const time = new AbortController();
  const { shop } = fakeSite({ intercept: ({ path }) => (path === "orders/7" && time.abort(), undefined) });
  const orders = await shop.orders(2, time.signal);
  assert.equal(orders[0]!.products!.length, 1);
  assert.match(orders[1]!.error!, /ran out of time/);
});

test("goods that were out of stock are asked for again, the others are not", async () => {
  const { shop, seen } = fakeSite();
  await shop.search(["ok"], first5);
  const available = async () => (await shop.products(["1", "3"])).products.map((o) => "value" in o && o.value.available);
  assert.deepEqual(await available(), [true, true]);
  assert.deepEqual(seen.filter((r) => r.path.startsWith("product/")).map((r) => r.path), ["product/3"]);
  // The latest search counts, not an older one or a card from before.
  let left = true;
  const card = (id: number) => ({ productId: id, productName: "Икра", price: { discountedPrice: 2 }, restInformation: { isAvailable: left } });
  const sold = fakeSite({ intercept: ({ path }) => (path === "search/full" ? json({ listing: { products: left ? [card(7)] : [card(7), card(8)] } }) : path.startsWith("product/") ? json({ product: card(Number(path.slice(8))) }) : undefined) });
  const inStock = async (id: string) => (await sold.shop.products([id])).products.map((o) => "value" in o && o.value.available)[0];
  await sold.shop.search(["a"], first5);
  assert.deepEqual([await inStock("7"), await inStock("8")], [true, true]);
  left = false;
  await sold.shop.search(["b"], first5);
  assert.deepEqual([await inStock("7"), await inStock("8")], [false, false]);
  // An answer "out of stock" is not kept either.
  const gone = fakeSite({ intercept: ({ path }) => (path === "product/3" ? json({ product: { productId: 3, productName: "Икра", restInformation: { isAvailable: false } } }) : undefined) });
  for (let i = 0; i < 2; i++) await gone.shop.products(["1", "3"]);
  assert.deepEqual(gone.seen.filter((r) => r.path.startsWith("product/")).map((r) => r.path), ["product/1", "product/3", "product/3"]);
});
