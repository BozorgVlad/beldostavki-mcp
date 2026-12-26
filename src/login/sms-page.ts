import type { SmsSite } from "./sms.js";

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

const styles = (color: string) => `
* { box-sizing: border-box }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #f7f7f7;
  color: #282828;
  font: 16px/1.4 Roboto, "Segoe UI", Arial, sans-serif
}
.card {
  width: min(400px, calc(100vw - 32px));
  background: #fff;
  border-radius: 8px;
  padding: 32px;
  box-shadow: 0 4px 24px rgba(0, 0, 0, .08)
}
.brand { font-weight: 700; font-size: 20px; color: ${color}; margin-bottom: 24px }
.brand span { color: #282828; font-weight: 400 }
h1 { font-size: 24px; line-height: 1.2; margin: 0 0 24px }
label { display: block; font-size: 14px; color: #5b5b5b; margin-bottom: 6px }
input {
  width: 100%;
  height: 48px;
  padding: 0 14px;
  border: 1px solid #cacaca;
  border-radius: 4px;
  font: inherit;
  font-size: 18px;
  color: #282828;
  outline: none
}
input:focus { border-color: ${color} }
button {
  width: 100%;
  height: 48px;
  margin-top: 16px;
  border: 0;
  border-radius: 4px;
  background: ${color};
  color: #fff;
  font: inherit;
  font-weight: 500;
  cursor: pointer
}
button:hover { filter: brightness(1.08) }
button:disabled { background: #e8e8e8; color: #9f9f9f; cursor: default; filter: none }
.terms { display: flex; gap: 10px; margin: 16px 0 0; font-size: 14px }
.terms input { width: 18px; height: 18px; margin: 1px 0 0; flex: none; accent-color: ${color} }
.terms a { color: inherit }
.link { background: none; color: ${color}; height: auto; margin-top: 12px; padding: 0; width: auto; font-size: 14px }
.note { font-size: 13px; color: #9f9f9f; margin: 24px 0 0 }
#msg { margin: 12px 0 0; font-size: 14px; color: #5b5b5b }
#msg:empty { display: none }
#msg.err { color: #e21d23 }
#code, #ok { display: none }
#ok { text-align: center }
#ok h1 { margin: 16px 0 8px }
#ok p { margin: 0; color: #5b5b5b }
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id), msg = $("msg");
const show = (id) => {
  for (const x of ["phone", "code", "ok"]) $(x).style.display = x === id ? "block" : "none";
};
const say = (text, err) => {
  msg.textContent = text;
  msg.className = err ? "err" : "";
};
const digits = (v) => v.replace(/\\D/g, "");
const phoneDigits = ${phoneDigits.toString()};

$("p").oninput = (e) => {
  const d = phoneDigits(e.target.value);
  const parts = [d.slice(0, 3), d.slice(3, 5), d.slice(5, 8), d.slice(8, 10), d.slice(10, 12)].filter(Boolean);
  e.target.value = "+" + parts.join(" ");
  ready();
};
const ready = () => {
  $("phone").querySelector("button").disabled =
    !($("t")?.checked ?? true) || !/^375(25|29|33|44)\\d{7}$/.test(phoneDigits($("p").value));
};
if ($("t")) $("t").onchange = ready;
$("c").oninput = (e) => {
  e.target.value = digits(e.target.value);
  $("code").querySelector("button").disabled = e.target.value.length < 3;
};
$("back").onclick = () => {
  show("phone");
  say("");
  $("p").focus();
};

if ($("window")) $("window").onclick = async () => {
  try {
    await fetch(location.pathname + "/window", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    show("");
    say("Открываю окно магазина. Эту вкладку можно закрыть.");
  } catch {
    say("Сервер входа не отвечает. Попроси ассистента начать вход заново.", true);
  }
};

for (const form of [$("phone"), $("code")]) form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  say("Подождите…");
  try {
    const r = await fetch(location.pathname + "/" + form.id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v: form.v.value, terms: ($("t")?.checked ?? true) })
    });
    const { error } = await r.json();
    if (error) return say(error, true);
    say("");
    if (form.id === "phone") {
      $("to").textContent = form.v.value;
      $("c").value = "";
      show("code");
      $("c").focus();
    } else {
      show("ok");
      document.querySelector(".note").remove();
    }
  } catch {
    say("Сервер входа не отвечает. Попроси ассистента начать вход заново.", true);
  } finally {
    button.disabled = false;
  }
};
`;

const termsCheckbox = (site: SmsSite) => `
  <label class="terms">
    <input id="t" type="checkbox" required>
    <span>Принимаю <a href="${site.termsUrl}" target="_blank" rel="noreferrer">условия пользовательского соглашения</a>
      ${site.title} и согласен на обработку персональных данных</span>
  </label>`;

const windowButton = (site: SmsSite) => `
  <button type="button" class="link" id="window">Войти на сайте ${site.title} в отдельном окне</button>`;

// Each store's colour, so the page feels familiar; it still says it is not the site.
export const page = (site: SmsSite) => `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Вход · ${site.title}</title>
<style>${styles(site.color)}</style>
<div class="card">
<div class="brand">${site.title}${site.store === "edostavka" ? "" : " <span>доставка</span>"}</div>
<form id="phone">
  <h1>Войти в профиль</h1>
  <label for="p">Мобильный телефон</label>
  <input id="p" name="v" type="tel" value="+375 " autocomplete="tel" placeholder="+375 00 000 00 00" required autofocus>
  ${site.termsUrl ? termsCheckbox(site) : ""}
  <button disabled>Получить SMS с кодом</button>
  ${site.window ? windowButton(site) : ""}
</form>
<form id="code">
  <h1>Введите код</h1>
  <label for="c">Код из SMS на номер <b id="to"></b></label>
  <input id="c" name="v" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required>
  <button disabled>Войти</button>
  <button type="button" class="link" id="back">Изменить номер</button>
</form>
<div id="ok">
  <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="32" fill="${site.color}"/>
    <path d="M19 33l9 9 17-19" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
  <h1>Вход выполнен</h1>
  <p>Можно закрыть вкладку и вернуться к ассистенту.${site.after ? ` ${site.after}` : ""}</p>
</div>
<p id="msg"></p>
<p class="note">Неофициальный вход. Номер и код уходят только на ${site.host}, ассистент их не видит.</p>
</div>
<script>${SCRIPT}</script>`;
