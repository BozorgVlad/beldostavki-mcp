import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Blocked, NameNotFound, ShopError, unreachable } from "../errors.js";
import { saveLogin } from "../lock.js";
import { Edostavka } from "../stores/edostavka.js";
import { EdostavkaApi } from "../stores/edostavka-api.js";
import { GIPPO, Gippo } from "../stores/gippo.js";
import { GREEN, Green } from "../stores/green.js";
import { clean } from "../stores/shared.js";
import { REQUEST_MS, type Site, SiteApi, textOf, USER_AGENT } from "../stores/site-api.js";
import { LABEL, type StoreName } from "../stores/types.js";
import { page, phoneDigits } from "./sms-page.js";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const SMS_COOLDOWN_MS = 60_000;

/** Mobile codes only: the code comes by SMS. */
const mobile = (input: string) => /^375(25|29|33|44)(\d{3})(\d{2})(\d{2})$/.exec(phoneDigits(input));

/** Only the `Authorization` cookie: the rest are not needed and may not fit the session format. */
export function sessionFrom(setCookies: string[]): string {
  const pairs = setCookies.map((cookie) => cookie.split(";")[0]!.trim());
  return pairs.find((pair) => /^Authorization=./.test(pair)) ?? "";
}

/** Written for the user, in Russian. All other errors are written for the model and never reach the page. */
class PageError extends ShopError {}

const NO_ANSWER = "Магазин не отвечает. Попробуй ещё раз через минуту.";
const NO_NAME = "Компьютер не нашёл адрес магазина. Проверь интернет, VPN или DNS и попробуй ещё раз через минуту.";
const noAnswer = (e: ShopError) => new PageError(e instanceof NameNotFound ? NO_NAME : NO_ANSWER);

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
    text = await textOf(res);
  } catch (e) {
    throw noAnswer(unreachable(site.store, e));
  }
  if (text.trimStart().startsWith("<")) {
    throw new PageError(res.status >= 500 ? NO_ANSWER : "Сайт показывает проверку вместо ответа. Попробуй позже.");
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const reason = clean(site.message(data ?? {}), 300) ?? `HTTP ${res.status}`;
    throw new PageError(`Сообщение сайта: ${reason}`, res.status);
  }
  return { data, cookies: res.headers.getSetCookie() };
}

export interface SmsSite {
  store: StoreName;
  title: string;
  color: string;
  host: string;
  /** The site asks for this consent, and only the user can give it. */
  termsUrl?: string;
  /** The page offers to sign in on the store's own site, in a window. */
  window?: true;
  after?: string;
  /** The number in the form the site expects. */
  phone(input: string): string | undefined;
  sendCode(phone: string): Promise<void>;
  /** Returns a login that works, or an empty string. */
  confirm(phone: string, code: string): Promise<string>;
}

export const SMS_SITES: Record<"gippo" | "green", SmsSite> = {
  gippo: {
    store: "gippo",
    title: "ГИППО",
    color: "#ff7a24",
    host: "app.willesden.by",
    termsUrl: "https://app.willesden.by/docs/tos.pdf",
    phone: (input) => (mobile(input) ? `+${phoneDigits(input)}` : undefined),
    async sendCode(phone) {
      await auth(GIPPO, "guest/v2/auth", { phone_number: phone, personal_data_processing: true });
    },
    async confirm(phone, code) {
      const { data } = await auth(GIPPO, "guest/token", { phone_number: phone, code });
      const token: unknown = data?.token;
      if (typeof token !== "string" || !token) return "";
      const works = await new Gippo(new SiteApi(GIPPO, () => token)).signedIn();
      return works ? token : "";
    },
  },
  green: {
    store: "green",
    title: "Green",
    color: "#0da018",
    host: "green-dostavka.by",
    phone(input) {
      const parts = mobile(input)?.slice(1);
      return parts && `+375 ${parts.join(" ")}`;
    },
    async sendCode(phone) {
      await auth(GREEN, "auth/login", { phoneNumber: phone });
    },
    async confirm(phone, code) {
      const { cookies } = await auth(GREEN, "auth/verify-confirm-code/", { phoneNumber: phone, code, clientType: "web" });
      const session = sessionFrom(cookies);
      if (!session) return "";
      const works = await new Green(new SiteApi(GREEN, () => session)).signedIn();
      return works ? session : "";
    },
  },
};

function edostavkaPageError(e: ShopError): PageError {
  const { siteMessage, http } = e;
  if (siteMessage) return new PageError(`Сообщение сайта: ${siteMessage}`, http);
  if (http) return new PageError(`Сайт не принял запрос: HTTP ${http}.`, http);
  return noAnswer(e);
}

/** One login to Edostavka: it remembers the visitor's session between the number and the code. */
export function edostavkaSms(apiFor = (token: () => string | undefined) => new EdostavkaApi(token)): SmsSite {
  let session: string | undefined;
  let login: string | undefined;
  const api = apiFor(() => login);
  const step = async (path: string, body?: object) => {
    try {
      return await api.signIn(path, body, session);
    } catch (e) {
      if (e instanceof Blocked || !(e instanceof ShopError)) throw e;
      throw edostavkaPageError(e);
    }
  };
  return {
    store: "edostavka",
    title: "Едоставка",
    color: "#04ae6e",
    host: "edostavka.by",
    window: true,
    after: "Если в аккаунте нет адреса доставки, сейчас откроется окно Едоставки: укажи его там.",
    phone: (input) => (mobile(input) ? phoneDigits(input) : undefined),
    async sendCode(phone) {
      session = await step("sms-send", { phone });
    },
    async confirm(_, code) {
      login = await step(`sms-verification/${code}`);
      const state = await new Edostavka(api).accountState();
      return state === "signed_out" ? "" : login;
    },
  };
}

/** When each store last sent an SMS. Kept outside a login, so a new page does not reset it. */
const lastSms = new Map<string, number>();
export const resetCooldown = () => lastSms.clear();

/** With its full path on Windows, which would otherwise start a cmd.exe lying in the folder the agent works in. */
export function openerFor(url: string): [string, string[]] {
  if (process.platform === "win32") {
    const cmd = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
    return [cmd, ["/c", "start", "", url]];
  }
  return [process.platform === "darwin" ? "open" : "xdg-open", [url]];
}

function openInBrowser(url: string) {
  try {
    spawn(...openerFor(url), { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // The URL is also shown to the user.
  }
}

function textForPage(e: unknown, site: SmsSite): string {
  if (e instanceof PageError) return e.message;
  if (e instanceof Blocked && e.until) return `${site.title} сейчас не принимает запросы от ассистента. Попробуй снова через час.`;
  if (e instanceof NameNotFound) return "Код принят, но проверить вход не удалось: компьютер не нашёл адрес магазина. Проверь интернет, VPN или DNS и попробуй с новым кодом.";
  if (e instanceof ShopError) return "Код принят, но проверить вход не удалось. Попробуй позже с новым кодом.";
  return "Внутренняя ошибка, подробности в логе сервера.";
}

/**
 * A one-time page on 127.0.0.1, opened in the user's own browser: they type
 * the number and SMS code there, this process passes them to the site and
 * keeps only the login. The model never sees the number, the code or the login.
 * `onUrl` gets the page address, to show it if no browser opened.
 * "window" means that the user would rather sign in on the site itself.
 */
export async function smsLogin(
  site: SmsSite,
  signal: AbortSignal,
  onUrl: (url: string) => void = () => {},
  open = openInBrowser,
  save: (session: string, wanted: () => boolean) => unknown = (session, wanted) => saveLogin(site.store, session, wanted),
): Promise<"window" | undefined> {
  const secret = randomBytes(16).toString("hex");
  let phone: string | undefined;
  let smsLeft = 5;
  let codesLeft = 5;
  let checking = 0;
  let ended = false;
  let done = (_end?: ShopError | "window") => {};
  const finished = new Promise<ShopError | "window" | undefined>((resolve) => (done = resolve));

  const sendSms = async (input: string, termsAccepted: boolean) => {
    const number = site.phone(input);
    if (!number) throw new PageError("Нужен белорусский номер: +375 XX XXX XX XX.");
    if (site.termsUrl && !termsAccepted) throw new PageError(`Без согласия с условиями ${site.title} не отправит код.`);
    const nextSmsAt = (lastSms.get(site.store) ?? 0) + SMS_COOLDOWN_MS;
    const waitSeconds = Math.ceil((nextSmsAt - Date.now()) / 1000);
    if (waitSeconds > 0) throw new PageError(`Подожди ${waitSeconds} с перед новым SMS.`);
    if (smsLeft <= 0) throw new PageError("Слишком много SMS. Попроси ассистента начать вход заново.");
    // Counted before the request, so parallel ones cannot slip past.
    smsLeft--;
    lastSms.set(site.store, Date.now());
    await site.sendCode(number);
    phone = number;
  };

  const signInWith = async (code: string) => {
    if (!phone) throw new PageError("Сначала получи код.");
    if (!/^\d{3,8}$/.test(code)) throw new PageError("Введи цифры кода из SMS.");
    if (codesLeft <= 0) throw new PageError("Попытки закончились. Попроси ассистента начать вход заново.");
    codesLeft--;
    checking++;
    const session = await site.confirm(phone, code).finally(() => checking--);
    if (!ended && !session) throw new PageError("Сайт принял код, но вход не работает. Возможно, сайт изменился.");
    // The page may have been closed or timed out meanwhile, also while the login waits to be saved.
    if (!ended && session) await save(session, () => !ended);
    if (ended) throw new PageError("Этот вход уже завершён. Попроси ассистента начать вход заново.");
    // A right code that was the last one allowed must not end the login as failed.
    codesLeft = Infinity;
  };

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
      const input = String(body.v ?? "").trim();
      if (req.url === `/${secret}/phone`) {
        await sendSms(input, body.terms === true);
        return send(200, "{}");
      }
      if (site.window && req.url === `/${secret}/window`) {
        send(200, "{}");
        return done("window");
      }
      if (req.url === `/${secret}/code`) {
        await signInWith(input);
        send(200, "{}");
        return done();
      }
      send(404, "{}");
    } catch (e) {
      if (!(e instanceof ShopError)) console.error(e);
      send(200, JSON.stringify({ error: textForPage(e, site) }));
      // Only Edostavka says until when: nothing will work before that, so the agent has to know.
      if (e instanceof Blocked && e.until) done(e);
    } finally {
      // Ends this login, so that the next call opens a fresh page instead of rejoining a locked one.
      // Other codes may still be checked: one of them can be right.
      if (codesLeft <= 0 && checking === 0) {
        done(new ShopError(`Five code attempts for ${LABEL[site.store]} failed. Call login again: a new page will open.`));
      }
    }
  });

  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`;
    onUrl(url);
    open(url);
    const timeout = sleep(LOGIN_TIMEOUT_MS, "timeout" as const, { signal, ref: false });
    const end = await Promise.race([finished, timeout]);
    if (end === "timeout") {
      throw new ShopError(`Nobody signed in to ${LABEL[site.store]} in 10 minutes. Call login again: a new page will open.`);
    }
    if (end instanceof ShopError) throw end;
    return end;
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
