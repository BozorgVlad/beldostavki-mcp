import assert from "node:assert/strict";
import { test } from "node:test";
import { Blocked, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../src/errors.js";
import { EdostavkaApi } from "../src/stores/edostavka-api.js";
import { GIPPO } from "../src/stores/gippo.js";
import { GREEN } from "../src/stores/green.js";
import { SiteApi } from "../src/stores/site-api.js";

const answer = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test("a login never reaches another host or a public request", async () => {
  const seen: { host: string; headers: Record<string, string>; redirect: string | undefined }[] = [];
  const fetchFn = (async (url: URL, init: RequestInit) => {
    seen.push({ host: new URL(url).host, headers: init.headers as Record<string, string>, redirect: init.redirect });
    return new Response("{}");
  }) as unknown as typeof fetch;
  const green = new SiteApi(GREEN, () => "Authorization=secret", fetchFn);
  const gippo = new SiteApi(GIPPO, () => "secret", fetchFn);
  await green.call("GET", "https://sort.diginetica.net/search", { guest: true });
  await green.call("GET", "products", { guest: true });
  await gippo.call("GET", "guest/shop/products", { guest: true });
  assert.doesNotMatch(JSON.stringify(seen), /secret/);
  await assert.rejects(green.call("GET", "https://sort.diginetica.net/search"), /login for https:\/\/sort/);
  await green.call("GET", "users/me");
  await gippo.call("GET", "self");
  assert.ok(seen.every((s) => s.redirect === "error"));
  assert.deepEqual(seen.slice(3).map((s) => [s.host, s.headers.Cookie, s.headers.Authorization]), [
    ["green-dostavka.by", "Authorization=secret", undefined],
    ["app.willesden.by", undefined, "Bearer secret"],
  ]);
});

test("every request has a time limit, and an endless answer is cut off", async () => {
  const limits: unknown[] = [];
  const fetchFn = (async (_: URL, init: RequestInit) => (limits.push(init.signal), new Response("{}", { headers: { "set-cookie": "apiToken=guest" } }))) as unknown as typeof fetch;
  await new SiteApi(GIPPO, () => "t", fetchFn).call("GET", "self");
  await new EdostavkaApi(() => "t", fetchFn, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 }).call("GET", "basket");
  assert.deepEqual(limits.map((s) => s instanceof AbortSignal), [true, true]);

  let sent = 0;
  const endless = (async () => new Response(new ReadableStream({ pull: (c) => { sent++; c.enqueue(new Uint8Array(1_000_000)); } }))) as unknown as typeof fetch;
  await assert.rejects(new SiteApi(GIPPO, () => "t", endless).call("GET", "self"), Unreachable);
  await assert.rejects(new EdostavkaApi(() => "t", endless, { pause: { read: () => 0, save: () => {} }, intervalMs: 0 }).call("GET", "basket"), Unreachable);
  assert.ok(sent < 40, String(sent));
});

test("each kind of bad answer has its own error", async () => {
  const call = (body: string, status: number) => new SiteApi(GIPPO, () => "t", answer(body, status)).call("GET", "self");
  await assert.rejects(call("{}", 401), LoginRequired);
  await assert.rejects(call("<html>check</html>", 200), Blocked);
  await assert.rejects(call("<html>check</html>", 401), Blocked);
  await assert.rejects(call("{}", 429), Blocked);
  // A guest has no login that could be refused.
  await assert.rejects(new SiteApi(GIPPO, () => undefined, answer("{}", 403)).call("GET", "guest/x", { guest: true }), Blocked);
  await assert.rejects(call("<html>bad gateway</html>", 502), (e) => e instanceof Unreachable && !(e instanceof Blocked));
  await assert.rejects(call("Bad Gateway", 502), Unreachable);
  await assert.rejects(call("", 503), Unreachable);
  await assert.rejects(call("oops", 200), SiteChanged);
  await assert.rejects(call(JSON.stringify({ message: "Нет товара\u0007" }), 404), (e) => e instanceof ShopError && e.http === 404 && e.siteMessage === "Нет товара");
  await assert.rejects(new SiteApi(GIPPO, () => undefined, answer("{}")).call("GET", "self"), LoginRequired);
});

test("a site never gets more than three requests at the same time", async () => {
  let running = 0;
  let most = 0;
  const fetchFn = (async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return new Response("{}");
  }) as unknown as typeof fetch;
  const api = new SiteApi(GIPPO, () => "t", fetchFn);
  await Promise.all(Array.from({ length: 10 }, () => api.call("GET", "self")));
  assert.equal(most, 3);
});

test("nothing is sent after the time of the call has ended", async () => {
  let sent = 0;
  const api = new SiteApi(GIPPO, () => "t", (async () => (sent++, new Response("{}"))) as unknown as typeof fetch);
  await assert.rejects(api.call("GET", "self", { signal: AbortSignal.abort() }), NotAttempted);
  assert.equal(sent, 0);
});

test("a store whose name is not found is unreachable because of the computer's network, not silent", async () => {
  const failing = (code: string) => (async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); }) as unknown as typeof fetch;
  let pauses = 0;
  const edostavka = (token: string | undefined, code: string) =>
    new EdostavkaApi(() => token, failing(code), { pause: { read: () => 0, save: () => void pauses++ }, intervalMs: 0 });
  const calls: [name: string, call: (code: string) => Promise<unknown>][] = [
    ["Gippo", (code) => new SiteApi(GIPPO, () => "t", failing(code)).call("GET", "self")],
    ["Green", (code) => new SiteApi(GREEN, () => "t", failing(code)).call("GET", "users/me")],
    ["Edostavka", (code) => edostavka("t", code).call("GET", "basket")],
    // A guest starts with the home page.
    ["Edostavka", (code) => edostavka(undefined, code).call("POST", "search/full", { guestAllowed: true })],
  ];
  for (const [name, call] of calls) {
    for (const [code, message] of [["ENOTFOUND", /could not find .*DNS/], ["EAI_AGAIN", /could not find .*DNS/], ["ECONNRESET", /is not responding/]] as const) {
      await assert.rejects(call(code), (e) => {
        assert.ok(e instanceof Unreachable && !(e instanceof Blocked));
        assert.match(e.message, message);
        assert.ok(e.message.includes(name));
        return true;
      });
    }
  }
  assert.equal(pauses, 0);
});
