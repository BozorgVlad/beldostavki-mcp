import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { LABEL, ShopError } from "../errors.js";
import { sessions } from "../session.js";
import { Gippo } from "../stores/gippo.js";
import { Green } from "../stores/green.js";
import { clean } from "../stores/shared.js";
import { GIPPO, GREEN, REQUEST_MS, type Site, SiteApi, USER_AGENT } from "../stores/site-api.js";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const SMS_COOLDOWN_MS = 60_000;

/**
 * Digits of a Belarusian number from any usual form, even pasted after the
 * page's own `+375`. Also runs in the page, so it must not use anything outside.
 */
export function phoneDigits(input: string): string {
  return input
    .replace(/\D/g, "")
    .replace(/^(?:375|80)?(?:375|80)/, "375")
    .replace(/^(?:3|37)?$/, "375")
    .replace(/^(?!375)/, "375")
    .slice(0, 12);
}

/** Mobile codes only: the code comes by SMS. */
const mobile = (input: string) => /^375(25|29|33|44)(\d{3})(\d{2})(\d{2})$/.exec(phoneDigits(input));

/** Only the `Authorization` cookie: the rest are not needed and may not fit the session format. */
export function sessionFrom(setCookies: string[]): string {
  return setCookies.map((c) => c.split(";")[0]!.trim()).find((c) => /^Authorization=./.test(c)) ?? "";
}

/** Written for the user, in Russian. All other errors are written for the model and never reach the page. */
class PageError extends ShopError {}

async function auth(site: Site, path: string, body: object): Promise<{ data: any; cookies: string[] }> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(new URL(path, site.base), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": USER_AGENT, ...site.headers },
      body: JSON.stringify(body),
      // A redirect would carry the number and the code to another address.
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    text = await res.text();
  } catch {
    throw new PageError("Магазин не отвечает. Попробуй ещё раз через минуту.");
  }
  if (text.trimStart().startsWith("<")) throw new PageError("Сайт показывает проверку вместо ответа. Попробуй позже.");
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new PageError(`Сообщение сайта: ${clean(site.message(data ?? {}), 300) ?? `HTTP ${res.status}`}`, res.status);
  return { data, cookies: res.headers.getSetCookie() };
}

export interface SmsSite {
  store: "gippo" | "green";
  /** Shown on the page. */
  title: string;
  color: string;
  host: string;
  /** The site asks for this consent, and only the user can give it. */
  termsUrl?: string;
  /** The number in the form the site expects. */
  phone(input: string): string | undefined;
  sendCode(phone: string): Promise<void>;
  /** Returns a login that works, or an empty string. */
  confirm(phone: string, code: string): Promise<string>;
}

export const SMS_SITES: Record<"gippo" | "green", SmsSite> = {
  gippo: {
    store: "gippo", title: "ГИППО", color: "#ff7a24", host: "app.willesden.by", termsUrl: "https://app.willesden.by/docs/tos.pdf",
    phone: (input) => (mobile(input) ? `+${phoneDigits(input)}` : undefined),
    sendCode: async (phone) => void (await auth(GIPPO, "guest/v2/auth", { phone_number: phone, personal_data_processing: true })),
    async confirm(phone, code) {
      const token = (await auth(GIPPO, "guest/token", { phone_number: phone, code })).data?.token;
      return typeof token === "string" && token && (await new Gippo(new SiteApi(GIPPO, () => token)).signedIn()) ? token : "";
    },
  },
  green: {
    store: "green", title: "Green", color: "#0da018", host: "green-dostavka.by",
    phone(input) {
      const m = mobile(input);
      return m ? `+375 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : undefined;
    },
    sendCode: async (phone) => void (await auth(GREEN, "auth/login", { phoneNumber: phone })),
    async confirm(phone, code) {
      const session = sessionFrom((await auth(GREEN, "auth/verify-confirm-code/", { phoneNumber: phone, code, clientType: "web" })).cookies);
      return session && (await new Green(new SiteApi(GREEN, () => session)).signedIn()) ? session : "";
    },
  },
};

/** When each store last sent an SMS. Kept outside a login, so a new page does not reset it. */
const lastSms = new Map<string, number>();
export const resetCooldown = () => lastSms.clear();

function openInBrowser(url: string) {
  const [cmd, args]: [string, string[]] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // The URL is also shown to the user.
  }
}

// Each store's colour, so the page feels familiar; it still says it is not the site.
const page = (site: SmsSite) => `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Вход · ${site.title}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f7;color:#282828;font:16px/1.4 Roboto,"Segoe UI",Arial,sans-serif}
.card{width:min(400px,calc(100vw - 32px));background:#fff;border-radius:8px;padding:32px;box-shadow:0 4px 24px rgba(0,0,0,.08)}
.brand{font-weight:700;font-size:20px;color:${site.color};margin-bottom:24px}.brand span{color:#282828;font-weight:400}
h1{font-size:24px;line-height:1.2;margin:0 0 24px}
label{display:block;font-size:14px;color:#5b5b5b;margin-bottom:6px}
input{width:100%;height:48px;padding:0 14px;border:1px solid #cacaca;border-radius:4px;font:inherit;font-size:18px;color:#282828;outline:none}
input:focus{border-color:${site.color}}
button{width:100%;height:48px;margin-top:16px;border:0;border-radius:4px;background:${site.color};color:#fff;font:inherit;font-weight:500;cursor:pointer}
button:hover{filter:brightness(1.08)}button:disabled{background:#e8e8e8;color:#9f9f9f;cursor:default;filter:none}
.terms{display:flex;gap:10px;margin:16px 0 0;font-size:14px}.terms input{width:18px;height:18px;margin:1px 0 0;flex:none;accent-color:${site.color}}.terms a{color:inherit}
.link{background:none;color:${site.color};height:auto;margin-top:12px;padding:0;width:auto;font-size:14px}
.note{font-size:13px;color:#9f9f9f;margin:24px 0 0}
#msg{margin:12px 0 0;font-size:14px;color:#5b5b5b}#msg:empty{display:none}#msg.err{color:#e21d23}
#code,#ok{display:none}#ok{text-align:center}#ok h1{margin:16px 0 8px}#ok p{margin:0;color:#5b5b5b}
</style>
<div class="card">
<div class="brand">${site.title} <span>доставка</span></div>
<form id="phone"><h1>Войти в профиль</h1>
<label for="p">Мобильный телефон</label><input id="p" name="v" type="tel" value="+375 " autocomplete="tel" placeholder="+375 00 000 00 00" required autofocus>
${site.termsUrl ? `<label class="terms"><input id="t" type="checkbox" required><span>Принимаю <a href="${site.termsUrl}" target="_blank" rel="noreferrer">условия пользовательского соглашения</a> ${site.title} и согласен на обработку персональных данных</span></label>` : ""}
<button disabled>Получить SMS с кодом</button></form>
<form id="code"><h1>Введите код</h1>
<label for="c">Код из SMS на номер <b id="to"></b></label><input id="c" name="v" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required>
<button disabled>Войти</button><button type="button" class="link" id="back">Изменить номер</button></form>
<div id="ok"><svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="32" fill="${site.color}"/><path d="M19 33l9 9 17-19" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg><h1>Вход выполнен</h1><p>Можно закрыть вкладку и вернуться к ассистенту.</p></div>
<p id="msg"></p>
<p class="note">Неофициальный вход. Номер и код уходят только на ${site.host}, ассистент их не видит.</p>
</div>
<script>
const $ = (id) => document.getElementById(id), msg = $("msg");
const show = (id) => { for (const x of ["phone", "code", "ok"]) $(x).style.display = x === id ? "block" : "none"; };
const say = (text, err) => { msg.textContent = text; msg.className = err ? "err" : ""; };
const digits = (v) => v.replace(/\\D/g, "");
const phoneDigits = ${phoneDigits.toString()};
$("p").oninput = (e) => {
  const d = phoneDigits(e.target.value);
  const parts = [d.slice(0, 3), d.slice(3, 5), d.slice(5, 8), d.slice(8, 10), d.slice(10, 12)].filter(Boolean);
  e.target.value = "+" + parts.join(" ");
  ready();
};
const ready = () => { $("phone").querySelector("button").disabled = !($("t")?.checked ?? true) || !/^375(25|29|33|44)\\d{7}$/.test(phoneDigits($("p").value)); };
if ($("t")) $("t").onchange = ready;
$("c").oninput = (e) => { e.target.value = digits(e.target.value); $("code").querySelector("button").disabled = e.target.value.length < 3; };
$("back").onclick = () => { show("phone"); say(""); $("p").focus(); };
for (const form of [$("phone"), $("code")]) form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true; say("Подождите…");
  try {
    const r = await fetch(location.pathname + "/" + form.id, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v: form.v.value, terms: ($("t")?.checked ?? true) }) });
    const { error } = await r.json();
    if (error) return say(error, true);
    say("");
    if (form.id === "phone") { $("to").textContent = form.v.value; $("c").value = ""; show("code"); $("c").focus(); }
    else { show("ok"); document.querySelector(".note").remove(); }
  } catch { say("Сервер входа не отвечает. Попроси ассистента начать вход заново.", true); }
  finally { button.disabled = false; }
};
</script>`;

/**
 * A one-time page on 127.0.0.1, opened in the user's own browser: they type
 * the number and SMS code there, this process passes them to the site and
 * keeps only the login. The model never sees the number, the code or the login.
 * `onUrl` gets the page address, to show it if no browser opened.
 */
export async function smsLogin(
  site: SmsSite,
  signal: AbortSignal,
  onUrl: (url: string) => void = () => {},
  open = openInBrowser,
  save: (session: string) => void = sessions[site.store].save,
): Promise<void> {
  const secret = randomBytes(16).toString("hex");
  let phone: string | undefined;
  let codesLeft = 5;
  let checking = 0;
  let ended = false;
  let smsLeft = 5;
  let done = (_failure?: ShopError) => {};
  const finished = new Promise<ShopError | undefined>((resolve) => (done = resolve));

  const server = createServer(async (req, res) => {
    const send = (status: number, body: string, type = "application/json") => {
      res.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Frame-Options": "DENY" });
      res.end(body);
    };
    // Other local pages cannot reach us: they would need the secret path, and a
    // JSON POST from another origin is stopped by the CORS preflight we never answer.
    // The Host check stops DNS rebinding.
    const { port } = server.address() as AddressInfo;
    if (req.headers.host !== `127.0.0.1:${port}`) return send(403, "{}");
    try {
      if (req.method === "GET" && req.url === `/${secret}`) return send(200, page(site), "text/html");
      if (req.method !== "POST" || req.headers["content-type"] !== "application/json") return send(404, "{}");
      const body = await readJson(req);
      const v = String(body.v ?? "").trim();
      if (req.url === `/${secret}/phone`) {
        const p = site.phone(v);
        if (!p) return send(200, JSON.stringify({ error: "Нужен белорусский номер: +375 XX XXX XX XX." }));
        if (site.termsUrl && body.terms !== true) return send(200, JSON.stringify({ error: `Без согласия с условиями ${site.title} не отправит код.` }));
        const wait = Math.ceil(((lastSms.get(site.store) ?? 0) + SMS_COOLDOWN_MS - Date.now()) / 1000);
        if (wait > 0) return send(200, JSON.stringify({ error: `Подожди ${wait} с перед новым SMS.` }));
        if (smsLeft <= 0) return send(200, JSON.stringify({ error: "Слишком много SMS. Попроси ассистента начать вход заново." }));
        // Counted before the request, so parallel ones cannot slip past.
        smsLeft--;
        lastSms.set(site.store, Date.now());
        await site.sendCode(p);
        phone = p;
        return send(200, "{}");
      }
      if (req.url === `/${secret}/code`) {
        if (!phone) return send(200, JSON.stringify({ error: "Сначала получи код." }));
        if (!/^\d{3,8}$/.test(v)) return send(200, JSON.stringify({ error: "Введи цифры кода из SMS." }));
        if (codesLeft <= 0) return send(200, JSON.stringify({ error: "Попытки закончились. Попроси ассистента начать вход заново." }));
        codesLeft--;
        checking++;
        const session = await site.confirm(phone, v).finally(() => checking--);
        // The page may have been closed or timed out meanwhile.
        if (ended) return send(200, JSON.stringify({ error: "Этот вход уже завершён. Попроси ассистента начать вход заново." }));
        if (!session) return send(200, JSON.stringify({ error: "Сайт принял код, но вход не работает. Возможно, сайт изменился." }));
        save(session);
        codesLeft = Infinity;
        send(200, "{}");
        return done();
      }
      send(404, "{}");
    } catch (e) {
      if (!(e instanceof ShopError)) console.error(e);
      const error =
        e instanceof PageError ? e.message
        : e instanceof ShopError ? "Код принят, но проверить вход не удалось. Попробуй позже с новым кодом."
        : "Внутренняя ошибка, подробности в логе сервера.";
      send(200, JSON.stringify({ error }));
    } finally {
      // Ends this login, so that the next call opens a fresh page instead of rejoining a locked one.
      // Other codes may still be checked: one of them can be right.
      if (codesLeft <= 0 && checking === 0) done(new ShopError(`Five code attempts for ${LABEL[site.store]} failed. Call login again: a new page will open.`));
    }
  });

  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`;
    onUrl(url);
    open(url);
    const timeout = sleep(LOGIN_TIMEOUT_MS, "timeout" as const, { signal, ref: false });
    const failure = await Promise.race([finished, timeout]);
    if (failure === "timeout") throw new ShopError(`Nobody signed in to ${LABEL[site.store]} in 10 minutes. Call login again: a new page will open.`);
    if (failure) throw failure;
  } finally {
    ended = true;
    server.closeAllConnections();
    server.close();
  }
}

async function readJson(req: IncomingMessage): Promise<{ v?: unknown; terms?: unknown }> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000) throw new PageError("Слишком длинный запрос.");
  }
  try {
    return JSON.parse(body) ?? {};
  } catch {
    return {};
  }
}
