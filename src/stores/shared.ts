import { failure, LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
import type { Order, Product, QueryResult, StoreName } from "./types.js";

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Text written by a site: no control characters, limited length, "-" means unknown. */
export function clean(value: unknown, max = 1_500): string | undefined {
  const t = typeof value === "string" || typeof value === "number" ? String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim() : "";
  return t && t !== "-" ? (t.length > max ? `${t.slice(0, max)}…` : t) : undefined;
}

/** A missing list means the site changed. Never show it as "nothing found". */
export function list<T>(store: StoreName, value: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(value)) throw new SiteChanged(store, `no ${name}`);
  return value;
}

/** A missing id or quantity means the site changed. Never show it as a zero. */
export function number(store: StoreName, value: unknown, name: string): number {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new SiteChanged(store, `no ${name}`);
  return n;
}

const minskDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk" });
/** From an ISO string or from seconds. */
export function day(value: string | number | undefined): string | undefined {
  const date = new Date(typeof value === "number" ? value * 1000 : (value ?? NaN));
  return Number.isNaN(date.getTime()) ? undefined : minskDay.format(date);
}

/** Asks one query after another. One failure keeps the other results; a lost connection stops the rest. */
export async function eachQuery(
  queries: string[],
  one: (query: string) => Promise<{ total?: number | undefined; correctedTo?: string | undefined; products: Product[] }>,
): Promise<QueryResult[]> {
  const results: QueryResult[] = [];
  let first: ShopError | undefined;
  let stopped = false;
  for (const query of queries) {
    try {
      if (stopped) throw new NotAttempted();
      results.push({ query, ...(await one(query)) });
    } catch (e) {
      if (!(e instanceof ShopError)) throw e;
      first ??= e;
      if (e instanceof Unreachable || e instanceof NotAttempted) stopped = true;
      results.push({ query, ...failure(e) });
    }
  }
  if (first && results.every((r) => "status" in r)) throw first;
  return results;
}

/** Reads orders one by one. A broken one, or the end of the time, keeps the others. */
export async function eachOrder<T>(raw: T[], dateOf: (raw: T) => string | undefined, one: (raw: T) => Promise<Order> | Order): Promise<Order[]> {
  const orders: Order[] = [];
  let first: ShopError | undefined;
  let read = 0;
  for (const r of raw) {
    try {
      orders.push(await one(r));
      read++;
    } catch (e) {
      if (!(e instanceof ShopError) || e instanceof LoginRequired || e instanceof Unreachable) throw e;
      first ??= e;
      orders.push({ date: dateOf(r), status: e instanceof NotAttempted ? "not read: the time of the call ran out" : "could not be read", products: [] });
    }
  }
  if (first && !read) throw first;
  return orders;
}
