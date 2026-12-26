import { failure, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
import { type Amount, LABEL, type Order, type Outcome, type Product, type QueryResult, type SourceName, type Store, type StoreName } from "./types.js";

/** 38.83 * 2.5 * 3 is 291.22499… in floating point, but 291.23 in the shop. */
export const round2 = (n: number) => Math.round(n * 100 + 1e-6) / 100;
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** An empty list has nothing to say in an answer. */
export const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

/** Characters that show nothing. They could carry a text that the user does not see and the model does. */
const INVISIBLE = /[\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+/gu;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;
/** Text written by a site: no control or invisible characters, limited length, "-" means unknown. */
export function clean(value: unknown, max = 1_500): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).replace(INVISIBLE, "").replace(CONTROL, " ").trim();
  if (!text || text === "-") return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** A missing list, or a gap in it, means the site changed. Never show it as "nothing found". */
export function list<T>(store: SourceName, value: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(value)) throw new SiteChanged(store, `no ${name}`);
  if (value.some((entry) => entry == null)) throw new SiteChanged(store, `an empty entry in ${name}`);
  return value;
}

/** A missing id or quantity means the site changed. Never show it as a zero. */
export function number(store: SourceName, value: unknown, name: string): number {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new SiteChanged(store, `no ${name}`);
  return n;
}

export function checkId(shop: Store, store: StoreName, id: string) {
  if (!shop.isId(id)) throw new ShopError(`"${id}" is not an id of ${store}. Take the id from search_products of the same store.`);
}

/** The answer for one product, with a plain error when the store has none. */
export async function found<T>(store: StoreName, answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (e) {
    if (e instanceof ShopError && e.http === 404) throw new ShopError(`${LABEL[store]} has no such product. Take the id from search_products.`, 404);
    throw e;
  }
}

/** For past orders: the store weighed the goods, so the kilograms are not a whole number of packs. */
export const wholePacks = (packs: number | undefined) => packs && Math.max(1, Math.round(packs));

const BARCODE = /^(\d{8}|\d{12,14})$/;
const IN_STORE_CODE = /^(0?2\d{12}|[02]\d{7})$/;
/** Codes that mean the same goods in every store. Those starting with 2, and short ones starting with 0, are given by the store itself. */
export const realBarcodes = (codes: unknown[]) => [...new Set(codes.map(String))].filter((code) => BARCODE.test(code) && !IN_STORE_CODE.test(code));

const minskDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk" });
/** From an ISO string or from seconds. */
export function day(value: string | number | undefined): string | undefined {
  const date = new Date(typeof value === "number" ? value * 1000 : (value ?? NaN));
  return Number.isNaN(date.getTime()) ? undefined : minskDay.format(date);
}

/** Kilograms or pieces, as Edostavka and Gippo count them. 3 * 2.6 is not exact in floating point. */
export const siteAmount = ({ quantity, packKg = 1 }: Amount) => round3(quantity * packKg);

/** Unknown rather than wrong: null would count as zero, and text would be joined to a number instead of added. */
export const known = (value: unknown) => (typeof value === "number" ? value : undefined);

/** The browser of the user has a login of its own. */
export const CHECKOUT = "Tell the user to sign in at cartUrl with the same phone number as here: without that, or in another account, they see another cart or an empty one.";

/** Goes with every note that prices and stock are not those of the user's address: an agent took what a guest sees for what the user can buy. */
export const MAY_DIFFER =
  "They may differ at the user's address: before you say what the store has or pick goods to compare, offer to sign in or choose an address. This is optional: without it go on with these.";

/** The units that Edostavka and Gippo write next to a price, as the model sees them. */
export const UNITS: Record<string, string> = { кг: "kg", л: "l", шт: "pc" };

type AddressPart = string | null | undefined;
export const addressText = (parts: AddressPart[], flat: AddressPart) => clean([...parts, flat && `кв. ${flat}`].filter(Boolean).join(", "), 300);

export const NO_SAVED_ADDRESS = "There is no saved address with this id. Take the id from get_delivery_address.";

/**
 * Asks for one item after another, or for `atOnce` of them together. Writes always go one by one.
 * One failure keeps the other results; a lost connection or login stops what has not been asked yet.
 */
export async function each<I, T>(items: I[], one: (item: I) => Promise<T>, atOnce = 1): Promise<Outcome<T>[]> {
  const outcomes: Outcome<T>[] = Array(items.length);
  const left = items.entries();
  let stopped = false;
  const worker = async () => {
    // All workers take from the same iterator.
    for (const [i, item] of left) {
      try {
        if (stopped) throw new NotAttempted();
        outcomes[i] = { value: await one(item) };
      } catch (e) {
        if (!(e instanceof ShopError)) {
          stopped = true;
          throw e;
        }
        if (e instanceof Unreachable || e instanceof NotAttempted || e instanceof LoginRequired) stopped = true;
        outcomes[i] = { error: e };
      }
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return outcomes;
}

/** One request for all items: they share its outcome. */
export async function together<I>(items: I[], request: () => Promise<unknown>): Promise<Outcome<unknown>[]> {
  const [outcome] = await each([items], request);
  return items.map(() => outcome!);
}

export const errorsOf = (outcomes: Outcome<unknown>[]) => outcomes.filter((o) => "error" in o).map((o) => o.error);

/** `each` for searches, where nothing but failures is an error of the store. */
export async function eachQuery(
  queries: string[],
  one: (query: string) => Promise<{ total?: number; correctedTo?: string; products: Product[] }>,
  atOnce = 1,
): Promise<QueryResult[]> {
  const outcomes = await each(queries, one, atOnce);
  const errors = errorsOf(outcomes);
  if (errors[0] && errors.length === queries.length) throw errors[0];
  return outcomes.map((o, i) => ({ query: queries[i]!, ...("error" in o ? failure(o.error) : o.value) }));
}

/** Reads orders one by one. A broken one, a lost connection or the end of the time keeps the others. */
export async function eachOrder<T>(raw: T[], dateOf: (raw: T) => string | undefined, one: (raw: T) => Promise<Order> | Order): Promise<Order[]> {
  const outcomes = await each(raw, async (r) => one(r));
  const errors = errorsOf(outcomes);
  const signedOut = errors.find((e) => e instanceof LoginRequired);
  if (signedOut) throw signedOut;
  // What was not asked for because the store is gone says so too.
  const lost = errors.find((e) => e instanceof Unreachable);
  if (errors[0] && errors.length === raw.length) throw lost ?? errors[0];
  const reasonOf = (error: ShopError) => (error instanceof NotAttempted && lost ? lost : error).message;
  return outcomes.map((o, i) => ("value" in o ? o.value : { date: dateOf(raw[i]!), error: reasonOf(o.error) }));
}

export function dataOf(store: SourceName, { status, ok, text }: { status: number; ok: boolean; text: string }, messageOf: (data: any) => unknown): unknown {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    if (status >= 500) throw new Unreachable(store);
    throw new SiteChanged(store, `HTTP ${status}`);
  }
  if (ok) return data;
  throw new ShopError(`${LABEL[store]} refused the request: HTTP ${status}.`, status, clean(messageOf(data), 300));
}
