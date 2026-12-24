import { failure, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
import type { Product, QueryResult, StoreName } from "./types.js";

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
