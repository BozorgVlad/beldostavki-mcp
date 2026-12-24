import { parseSize } from "../size.js";
import type { Failure } from "../errors.js";
import type { CartLine, Product, SearchResult } from "./types.js";

const letters = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/g, "");

function packOf(p: Product): string | undefined {
  if (!p.byWeight) return undefined;
  if (!p.packKg) return "unknown, cannot be ordered";
  return `${p.packMinKg ? `${p.packMinKg}-` : ""}${p.packKg} kg`;
}

/** Every field must help to choose a product or prevent a mistake. Undefined ones disappear in JSON. */
export function searchView(p: Product) {
  const sizeInName = parseSize(p.name) !== undefined;
  return {
    id: p.id,
    name: p.name,
    brand: p.brand && !letters(p.name).includes(letters(p.brand)) ? p.brand : undefined,
    price: p.price,
    priceWithCard: p.priceWithCard,
    oldPrice: p.oldPrice,
    per: p.byWeight ? "kg" : undefined,
    pack: packOf(p),
    packPrice: p.packPrice,
    // A pack range already says what the size of weighed goods says.
    size: sizeInName || (p.packKg && p.packMinKg) ? undefined : p.size,
    grossKg: sizeInName || p.size || p.byWeight ? undefined : p.grossKg,
    unitPrice: p.unitPrice,
    minQuantity: (p.minQuantity ?? 1) > 1 ? p.minQuantity : undefined,
    step: (p.step ?? 1) > 1 ? p.step : undefined,
    rating: p.ratingCount ? p.rating : undefined,
    ratingCount: p.ratingCount || undefined,
    adultsOnly: p.adultsOnly,
    available: p.available ? undefined : (false as const),
  };
}

/** Every field of a search result, in the order of the table. */
const COLUMNS = Object.keys(searchView({ id: "", name: "", byWeight: false, available: true }));
const cell = (value: unknown) => (value === undefined || value === null ? "" : String(value).replace(/\s+/g, " ").replaceAll("|", "/"));

/**
 * What the search of several stores found, as a table: field names are said once for each store.
 * Measured on 139 products: 30% fewer tokens than JSON, and models answered questions about it equally well.
 */
export function searchText(stores: Record<string, SearchResult | Failure>): string {
  const lines: string[] = [];
  const failed = (f: Failure) => `${f.status}. ${cell(f.reason)}${f.siteMessage ? ` siteMessage: ${cell(f.siteMessage)}` : ""}`;
  for (const [store, found] of Object.entries(stores)) {
    if (!("results" in found)) {
      lines.push(`# ${store}: ${failed(found)}`);
      continue;
    }
    const tables = found.results.map((r) => ("products" in r ? { ...r, rows: r.products.map((p) => Object.entries(searchView(p)).filter(([, v]) => v !== undefined)) } : r));
    const used = new Set(tables.flatMap((t) => ("rows" in t ? t.rows.flatMap((row) => row.map(([name]) => name)) : [])));
    // In the order of searchView, without the columns that would be empty.
    const columns = COLUMNS.filter((name) => used.has(name));
    lines.push(`# ${store}`);
    if (found.note) lines.push(`note: ${cell(found.note)}`);
    if (found.sortApplied) lines.push(`sortApplied: ${found.sortApplied}`);
    if (columns.length) lines.push(columns.join("|"));
    for (const t of tables) {
      if (!("rows" in t)) {
        lines.push(`## ${cell(t.query)}: ${failed(t)}`);
        continue;
      }
      const corrected = t.correctedTo ? `, searched as "${cell(t.correctedTo)}"` : "";
      lines.push(`## ${cell(t.query)}: ${t.rows.length ? `total ${cell(t.total) || "unknown"}` : "no products"}${corrected}`);
      for (const row of t.rows) {
        const values = new Map(row);
        lines.push(columns.map((name) => cell(values.get(name))).join("|").replace(/\|+$/, ""));
      }
    }
  }
  return lines.join("\n");
}

export const cardView = (p: Product) => ({ ...searchView(p), available: p.available, maxQuantity: p.maxQuantity, url: p.url });

export function cartLine(p: Product, quantity: number | undefined, sum: number | undefined): CartLine {
  const pack = p.packKg ? `pack ${packOf(p)}` : undefined;
  return {
    id: p.id,
    name: p.name,
    quantity,
    sum,
    approx: p.byWeight ? true : undefined,
    size: p.byWeight ? pack : parseSize(p.name) ? undefined : p.size,
    unitPrice: p.unitPrice,
    available: p.available ? undefined : false,
  };
}
