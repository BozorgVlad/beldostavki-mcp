import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Blocked, ShopError, Unreachable } from "../src/errors.js";
import { edostavkaSms, openerFor, resetCooldown, sessionFrom, SMS_SITES, smsLogin, type SmsSite } from "../src/login/sms.js";
import { page, phoneDigits } from "../src/login/sms-page.js";
import { EdostavkaApi } from "../src/stores/edostavka-api.js";

// The login timer never keeps the process alive by itself; here nothing else does.
const keepAlive = setInterval(() => {}, 1_000);
after(() => clearInterval(keepAlive));

test("the page is opened by a program with a full path, not by one from the current folder", { skip: process.platform !== "win32" }, () => {
  const [program, args] = openerFor("http://127.0.0.1:1/x");
  assert.match(program, /^[A-Z]:\\.*\\System32\\cmd\.exe$/i);
  assert.equal(args.at(-1), "http://127.0.0.1:1/x");
});

test("phone numbers are sent in the form the site uses", () => {
  assert.equal(SMS_SITES.gippo.phone("+375 (29) 123-45-67"), "+375291234567");
  assert.equal(SMS_SITES.gippo.phone("80291234567"), "+375291234567");
  assert.equal(SMS_SITES.gippo.phone("+7 999 123 45 67"), undefined);
  assert.equal(SMS_SITES.gippo.phone("+375 29 123 45"), undefined);
  // Pasted or typed after the "+375 " already in the field.
  assert.equal(SMS_SITES.gippo.phone("+375 +375291234567"), "+375291234567");
  assert.equal(SMS_SITES.gippo.phone("+375 80291234567"), "+375291234567");
  assert.equal(SMS_SITES.gippo.phone("+375 80 291 23 45"), undefined);
  assert.equal(SMS_SITES.green.phone("80 29 123-45-67"), "+375 29 123 45 67");
  assert.equal(SMS_SITES.green.phone("+7 999 123 45 67"), undefined);
  // Typing and deleting inside the prefix must not grow it.
  assert.deepEqual(["", "37", "+375 2", "80", "29"].map(phoneDigits), ["375", "375", "3752", "375", "37529"]);
});

test("the login page answers only on its secret path, from its own host, to JSON", { timeout: 10_000 }, async () => {
  const stop = new AbortController();
  let url = "";
  let opened = "";
  const running = smsLogin(SMS_SITES.gippo, stop.signal, (u) => (url = u), (u) => (opened = u)).catch((e: Error) => e.name);
  while (!url) await new Promise((r) => setTimeout(r, 10));
  assert.equal(opened, url);
  const post = (path: string, v: string, type = "application/json") =>
    fetch(url + path, { method: "POST", headers: { "Content-Type": type }, body: JSON.stringify({ v }) });
  try {
    assert.match(await (await fetch(url)).text(), /Получить SMS/);
    assert.equal((await fetch(url.replace(/[0-9a-f]+$/, "nope"))).status, 404);
    assert.equal((await post("/phone", "+375291234567", "text/plain")).status, 404);
    assert.match(await (await post("/phone", "12345")).text(), /белорусский номер/);
    // The site wants the user's consent, so it is never sent on their behalf.
    assert.match(await (await post("/phone", "+375291234567")).text(), /Без согласия/);
    assert.match(await (await post("/code", "1234")).text(), /Сначала получи код/);
    // DNS rebinding: a foreign name pointing at 127.0.0.1.
    const port = new URL(url).port;
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve) =>
      request({ host: "127.0.0.1", port, path: new URL(url).pathname, headers: { Host: `evil.example:${port}` } }, (res) => resolve(res.statusCode!)).end(),
    );
    assert.equal(status, 403);
  } finally {
    stop.abort();
  }
  assert.equal(await running, "AbortError");
});

/** Runs a login against a fake site; requests to the local page stay real. Never saves to the home folder. */
async function withFakeSite(work: (post: (path: string, v: string) => Promise<any>, state: { saved: string[]; sms: number; result: Promise<unknown>; html: string; stop: () => void }) => Promise<void>) {
  resetCooldown();
  const real = globalThis.fetch;
  const state = { saved: [] as string[], sms: 0, result: Promise.resolve() as Promise<unknown>, html: "", stop: () => stop.abort() };
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return real(input, init);
    if (url.endsWith("/api/guest/v2/auth")) {
      assert.equal(init.redirect, "error");
      assert.deepEqual(JSON.parse(init.body), { phone_number: "+375291234567", personal_data_processing: true });
      state.sms++;
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/api/guest/token")) {
      return JSON.parse(init.body).code === "1234"
        ? new Response(JSON.stringify({ token: "12|good" }))
        : new Response(JSON.stringify({ message: "WRONG", errors: { code: ["WRONG"] } }), { status: 422 });
    }
    assert.ok(url.endsWith("/api/self"));
    return init.headers.Authorization === "Bearer 12|good" ? new Response("{}") : new Response("{}", { status: 401 });
  }) as typeof fetch;
  const stop = new AbortController();
  try {
    let url = "";
    state.result = smsLogin(SMS_SITES.gippo, stop.signal, (u) => (url = u), () => {}, async (s, wanted) => {
      // As if another call held the lock.
      await new Promise((r) => setTimeout(r, 50));
      if (wanted()) state.saved.push(s);
    }).then(() => "ok", (e: Error) => e.message);
    while (!url) await new Promise((r) => setTimeout(r, 10));
    state.html = await (await real(url)).text();
    const post = async (path: string, v: string) => (await real(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v, terms: true }) })).json();
    await work(post, state);
  } finally {
    stop.abort();
    globalThis.fetch = real;
  }
}

test("a login that ends while it waits to be saved is not saved", { timeout: 10_000 }, () =>
  withFakeSite(async (post, state) => {
    await post("/phone", "+375 29 123-45-67");
    const code = post("/code", "1234").catch(() => "closed");
    await new Promise((r) => setTimeout(r, 30));
    state.stop();
    await code;
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(state.saved, []);
  }));

test("a full login saves the token only after the site accepts the code", { timeout: 10_000 }, () =>
  withFakeSite(async (post, state) => {
    assert.match(state.html, /const phoneDigits = function phoneDigits/);
    assert.deepEqual(await post("/phone", "+375 29 123 45 67"), {});
    assert.match((await post("/code", "9999")).error, /WRONG/);
    assert.deepEqual(state.saved, []);
    assert.deepEqual(await post("/code", "1234"), {});
    assert.deepEqual(state.saved, ["12|good"]);
    assert.equal(await state.result, "ok");
  }));

test("five wrong codes end the login, so the next one opens a fresh page", { timeout: 10_000 }, () =>
  withFakeSite(async (post, state) => {
    await post("/phone", "+375291234567");
    for (let i = 0; i < 5; i++) assert.match((await post("/code", "9999")).error, /WRONG/);
    assert.match(String(await state.result), /a new page will open/);
    assert.deepEqual(state.saved, []);
  }));

test("one login page sends at most five SMS", { timeout: 10_000 }, () =>
  withFakeSite(async (post, state) => {
    for (let i = 0; i < 7; i++) {
      resetCooldown();
      await post("/phone", "+375291234567");
    }
    assert.equal(state.sms, 5);
  }));

/** Opens a login of a fake store and gives the test its page. */
async function withPage(site: SmsSite, work: (post: (path: string, body: object) => Promise<any>) => Promise<void>) {
  const stop = new AbortController();
  let url = "";
  const saved: string[] = [];
  const running = smsLogin(site, stop.signal, (u) => (url = u), () => {}, (s) => saved.push(s)).then((end) => end ?? "done", (e: Error) => e.message);
  while (!url) await new Promise((r) => setTimeout(r, 5));
  const post = async (path: string, body: object) =>
    (await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  try {
    await work(post);
  } finally {
    stop.abort();
  }
  return { result: await running, saved };
}
const fakeStore = (over: Partial<SmsSite> = {}): SmsSite => ({ ...SMS_SITES.green, sendCode: async () => {}, confirm: async () => "Authorization=x", ...over });

test("codes sent at the same time cannot exceed the limit of five", { timeout: 10_000 }, async () => {
  resetCooldown();
  let asked = 0;
  const site = fakeStore({
    confirm: async () => {
      asked++;
      await new Promise((r) => setTimeout(r, 20));
      throw new ShopError("wrong code");
    },
  });
  await withPage(site, async (post) => {
    await post("/phone", { v: "+375291234567" });
    await Promise.allSettled(Array.from({ length: 12 }, () => post("/code", { v: "1234" })));
  });
  assert.equal(asked, 5);
});

test("nothing is saved after the login has ended", { timeout: 10_000 }, async () => {
  resetCooldown();
  let confirm = (_: string) => {};
  const site = fakeStore({ confirm: () => new Promise((resolve) => (confirm = resolve)) });
  const { saved } = await withPage(site, async (post) => {
    await post("/phone", { v: "+375291234567" });
    void post("/code", { v: "1234" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
  });
  confirm("Authorization=late");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(saved, []);
});

test("a second SMS has to wait, also on a new page", { timeout: 10_000 }, async () => {
  let sent = 0;
  const site = fakeStore({ sendCode: async () => void sent++ });
  resetCooldown();
  await withPage(site, async (post) => {
    assert.deepEqual(await post("/phone", { v: "+375291234567" }), {});
    assert.match((await post("/phone", { v: "+375291234567" })).error, /Подожди/);
  });
  await withPage(site, async (post) => assert.match((await post("/phone", { v: "+375291234567" })).error, /Подожди/));
  assert.equal(sent, 1);
});

test("a failure after the code is explained to the user in Russian, not with the text for the model", { timeout: 10_000 }, async () => {
  resetCooldown();
  const { saved } = await withPage(fakeStore({ confirm: async () => { throw new Unreachable("green"); } }), async (post) => {
    await post("/phone", { v: "+375291234567" });
    const { error } = await post("/code", { v: "1234" });
    assert.match(error, /Код принят/);
    assert.doesNotMatch(error, /[a-z]{3}/i);
  });
  assert.deepEqual(saved, []);
});

test("only the Authorization cookie is kept", () => {
  assert.equal(sessionFrom(["x=1|2; Secure", "Authorization=a.b-c; Path=/; HttpOnly"]), "Authorization=a.b-c");
  assert.equal(sessionFrom(["x=1"]), "");
});

test("Green: a full login saves the cookie, and a page instead of data is not a sent SMS", { timeout: 10_000 }, async () => {
  const real = globalThis.fetch;
  let check = true;
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return real(input, init);
    if (url.endsWith("auth/login")) {
      assert.equal(init.redirect, "error");
      assert.deepEqual(JSON.parse(init.body), { phoneNumber: "+375 29 123 45 67" });
      return new Response(check ? "<html>check</html>" : "{}");
    }
    if (url.endsWith("auth/verify-confirm-code/")) {
      return JSON.parse(init.body).code === "1234"
        ? new Response("{}", { headers: { "set-cookie": "Authorization=good; HttpOnly" } })
        : new Response(JSON.stringify({ errors: [{ message: "WRONG" }] }), { status: 400 });
    }
    assert.ok(url.endsWith("users/me"));
    return init.headers.Cookie === "Authorization=good" ? new Response("{}") : new Response("{}", { status: 401 });
  }) as typeof fetch;
  try {
    resetCooldown();
    const { result, saved } = await withPage(SMS_SITES.green, async (post) => {
      assert.match((await post("/phone", { v: "+375291234567" })).error, /проверку/);
      assert.match((await post("/code", { v: "1234" })).error, /Сначала получи код/);
      check = false;
      resetCooldown();
      assert.deepEqual(await post("/phone", { v: "+375291234567" }), {});
      assert.match((await post("/code", { v: "9999" })).error, /WRONG/);
      assert.deepEqual(await post("/code", { v: "1234" }), {});
    });
    assert.deepEqual([result, saved], ["done", ["Authorization=good"]]);
  } finally {
    globalThis.fetch = real;
  }
});

/** Edostavka as its own sign-in page uses it: the code belongs to the visitor's session that asked for it. */
function fakeEdostavka({ fresh = false, blocked = false } = {}) {
  const seen: { path: string; cookie: string; body: unknown }[] = [];
  let guests = 0;
  let member = "";
  const pause = { until: 0 };
  const fetchFn = (async (url: string, init: RequestInit) => {
    const path = new URL(url).searchParams.get("path");
    if (!path) return new Response("", { headers: { "set-cookie": `apiToken=guest${++guests}; Path=/; HttpOnly` } });
    const cookie = (init.headers as Record<string, string>).Cookie!;
    seen.push({ path, cookie, body: init.body && JSON.parse(init.body as string) });
    if (blocked) return new Response("<html>check</html>", { status: 403 });
    if (path === "sms-send") return new Response(null, { status: 204 });
    if (path === "sms-verification/1234") {
      member = fresh ? "apiToken=member" : cookie;
      return new Response("{}", { headers: fresh ? { "set-cookie": "apiToken=member; Path=/; HttpOnly" } : {} });
    }
    if (path.startsWith("sms-verification/")) return new Response(JSON.stringify([{ message: "WRONG" }]), { status: 400 });
    assert.equal(path, "user/short-profile");
    return new Response(JSON.stringify(cookie === member ? { dateRegistration: 1, currentRecipient: null } : {}));
  }) as unknown as typeof fetch;
  const apiFor = (token: () => string | undefined) => new EdostavkaApi(token, fetchFn, { pause: { read: () => pause.until, save: (until) => void (pause.until = until) }, intervalMs: 0 });
  return { site: edostavkaSms(apiFor), seen, pause };
}

for (const fresh of [false, true])
  test(`Edostavka: the code is checked in the session that asked for it, and ${fresh ? "the new" : "that"} session is saved`, { timeout: 10_000 }, async () => {
    resetCooldown();
    const { site, seen } = fakeEdostavka({ fresh });
    const { result, saved } = await withPage(site, async (post) => {
      assert.deepEqual(await post("/phone", { v: "+375 29 123 45 67" }), {});
      assert.match((await post("/code", { v: "9999" })).error, /WRONG/);
      assert.deepEqual(await post("/code", { v: "1234" }), {});
    });
    assert.deepEqual([result, saved], ["done", [fresh ? "member" : "guest1"]]);
    assert.deepEqual(seen.slice(0, 3), [
      { path: "sms-send", cookie: "apiToken=guest1", body: { phone: "375291234567" } },
      { path: "sms-verification/9999", cookie: "apiToken=guest1", body: undefined },
      { path: "sms-verification/1234", cookie: "apiToken=guest1", body: undefined },
    ]);
  });

test("Edostavka: a block ends the login and starts the pause", { timeout: 10_000 }, async () => {
  resetCooldown();
  const { site, seen, pause } = fakeEdostavka({ blocked: true });
  const { result, saved } = await withPage(site, async (post) => {
    const { error } = await post("/phone", { v: "+375291234567" });
    assert.match(error, /не принимает запросы/);
    assert.doesNotMatch(error, /[a-z]{3}/i);
  });
  assert.equal(result, new Blocked("edostavka", pause.until).message);
  assert.deepEqual([saved, seen.length, pause.until > Date.now()], [[], 1, true]);
});

test("only the page of Edostavka offers the store's own window", { timeout: 10_000 }, async () => {
  const { site, seen } = fakeEdostavka();
  const { result, saved } = await withPage(site, async (post) => assert.deepEqual(await post("/window", {}), {}));
  assert.deepEqual([result, saved, seen], ["window", [], []]);
  assert.match(page(site), /id="window"/);
  assert.doesNotMatch(page(SMS_SITES.green), /id="window"/);
});

test("a page with a server error means that the store is down, any other page is a check", async () => {
  const real = globalThis.fetch;
  try {
    for (const [status, message] of [[502, /Магазин не отвечает/], [403, /показывает проверку/]] as const) {
      globalThis.fetch = (async () => new Response("<html>", { status })) as typeof fetch;
      await assert.rejects(SMS_SITES.green.sendCode("+375 29 123 45 67"), message);
      await assert.rejects(SMS_SITES.gippo.sendCode("+375291234567"), message);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("the page says that the store's name was not found, before and after the code", { timeout: 10_000 }, async () => {
  const real = globalThis.fetch;
  let code = "";
  /** Requests whose path has this in it fail; an empty text fails all of them. */
  let lostAt = "";
  const store = (async (input: any, init: any) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return real(input, init);
    const path = new URL(url).searchParams.get("path") ?? new URL(url).pathname;
    if (path.includes(lostAt)) throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    return new Response(JSON.stringify({ token: "good" }), { headers: [["set-cookie", "Authorization=good"], ["set-cookie", "apiToken=good"]] });
  }) as typeof fetch;
  const pause = { until: 0 };
  const edostavka = () =>
    edostavkaSms((token) => new EdostavkaApi(token, store, { pause: { read: () => pause.until, save: (until) => void (pause.until = until) }, intervalMs: 0 }));
  globalThis.fetch = store;
  try {
    for (const [site, sms, check] of [
      [() => SMS_SITES.gippo, "guest/v2/auth", "self"],
      [() => SMS_SITES.green, "auth/login", "users/me"],
      [edostavka, "sms-send", "user/short-profile"],
    ] as const) {
      for (const [failure, message] of [["ENOTFOUND", /не нашёл адрес магазина.*интернет, VPN или DNS/], ["EAI_AGAIN", /не нашёл адрес магазина/], ["ECONNRESET", /^Магазин не отвечает/]] as const) {
        code = failure;
        // Edostavka is asked for its home page first.
        for (lostAt of ["", sms]) {
          resetCooldown();
          await withPage(site(), async (post) => assert.match((await post("/phone", { v: "+375291234567", terms: true })).error, message));
        }
      }
      for (const [failure, message] of [["ENOTFOUND", /^Код принят.*не нашёл адрес магазина/], ["ECONNRESET", /^Код принят, но проверить вход не удалось\. Попробуй позже с новым кодом\.$/]] as const) {
        code = failure;
        lostAt = check;
        resetCooldown();
        const { saved } = await withPage(site(), async (post) => {
          assert.deepEqual(await post("/phone", { v: "+375291234567", terms: true }), {});
          assert.match((await post("/code", { v: "1234" })).error, message);
        });
        assert.deepEqual(saved, []);
      }
    }
    assert.equal(pause.until, 0);
  } finally {
    globalThis.fetch = real;
  }
});
