import type { Failure } from "../errors.js";
import { parseSize } from "../size.js";
import { cell, columnsOf, rowText } from "../text.js";
import { round3 } from "./shared.js";
import type { CartLine, Product, SearchResult } from "./types.js";

const letters = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/g, "");

/** Of one pack, or of several together. */
function packOf(p: Product, packs = 1): string | undefined {
  if (!p.byWeight) return undefined;
  if (!p.packKg) return "unknown, cannot be ordered";
  return `${p.packMinKg ? `${round3(p.packMinKg * packs)}-` : ""}${round3(p.packKg * packs)} kg`;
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

/**
 * What the search of several stores found, as a table: field names are said once for each store, and so is each product.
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
    const used = new Set(columnsOf(found.results.flatMap((r) => ("products" in r ? r.products.map(searchView) : []))));
    // In the order of searchView, without the columns that would be empty.
    const columns = COLUMNS.filter((name) => used.has(name));
    const shown = new Set<string>();
    lines.push(`# ${store}`);
    if (found.note) lines.push(`note: ${cell(found.note)}`);
    if (found.sortApplied) lines.push(`sortApplied: ${found.sortApplied}`);
    if (columns.length) lines.push(columns.join("|"));
    for (const r of found.results) {
      if (!("products" in r)) {
        lines.push(`## ${cell(r.query)}: ${failed(r)}`);
        continue;
      }
      const corrected = r.correctedTo ? `, searched as "${cell(r.correctedTo)}"` : "";
      const again = r.products.filter((p) => shown.has(p.id)).map((p) => p.id);
      lines.push(`## ${cell(r.query)}: ${r.products.length ? `total ${cell(r.total) || "unknown"}` : "no products"}${corrected}${again.length ? `, also from above: ${again.join(" ")}` : ""}`);
      for (const p of r.products) {
        if (shown.has(p.id)) continue;
        shown.add(p.id);
        lines.push(rowText(columns, searchView(p)));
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
    amount: p.packKg && quantity ? packOf(p, quantity) : undefined,
    sum,
    approx: p.byWeight ? true : undefined,
    size: p.byWeight ? pack : parseSize(p.name) ? undefined : p.size,
    unitPrice: p.unitPrice,
    available: p.available ? undefined : false,
  };
}
