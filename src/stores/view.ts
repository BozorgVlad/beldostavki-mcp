import type { Failure } from "../errors.js";
import { parseSize } from "../size.js";
import { cell, columnsOf, rowText } from "../text.js";
import { round3 } from "./shared.js";
import type { CartLine, Product, QueryResult, SearchResult } from "./types.js";

type AnsweredQuery = Extract<QueryResult, { products: Product[] }>;

const letters = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/g, "");

/** Of one pack, or of several together. */
function packOf(p: Product, packs = 1): string | undefined {
  if (!p.byWeight) return undefined;
  if (!p.packKg) return "unknown, cannot be ordered";
  const lightest = p.packMinKg ? `${round3(p.packMinKg * packs)}-` : "";
  return `${lightest}${round3(p.packKg * packs)} kg`;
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

const COLUMNS = Object.keys(searchView({ id: "", name: "", byWeight: false, available: true }));

const failureText = (f: Failure) => `${f.status}. ${cell(f.reason)}${f.siteMessage ? ` siteMessage: ${cell(f.siteMessage)}` : ""}`;

/** `shown` has the ids that earlier queries of this store have listed. */
function queryHeading({ query, total, correctedTo, products }: AnsweredQuery, shown: ReadonlySet<string>): string {
  const count = products.length ? `total ${cell(total) || "unknown"}` : "no products";
  const corrected = correctedTo ? `, searched as "${cell(correctedTo)}"` : "";
  const repeated = products.map((p) => p.id).filter((id) => shown.has(id));
  const again = repeated.length ? `, also from above: ${repeated.join(" ")}` : "";
  return `## ${cell(query)}: ${count}${corrected}${again}`;
}

function storeLines(store: string, { note, sortApplied, results }: SearchResult): string[] {
  const products = results.flatMap((r) => ("products" in r ? r.products : []));
  const used = new Set(columnsOf(products.map(searchView)));
  // In the order of searchView, without the columns that would be empty.
  const columns = COLUMNS.filter((name) => used.has(name));

  const lines = [`# ${store}`];
  if (note) lines.push(`note: ${cell(note)}`);
  if (sortApplied) lines.push(`sortApplied: ${sortApplied}`);
  if (columns.length) lines.push(columns.join("|"));

  const shown = new Set<string>();
  for (const result of results) {
    if (!("products" in result)) {
      lines.push(`## ${cell(result.query)}: ${failureText(result)}`);
      continue;
    }
    lines.push(queryHeading(result, shown));
    for (const p of result.products) {
      if (shown.has(p.id)) continue;
      shown.add(p.id);
      lines.push(rowText(columns, searchView(p)));
    }
  }
  return lines;
}

/** What the search of several stores found, as a table: field names are said once for each store, and so is each product. */
export function searchText(stores: Record<string, SearchResult | Failure>): string {
  return Object.entries(stores)
    .flatMap(([store, found]) => ("results" in found ? storeLines(store, found) : [`# ${store}: ${failureText(found)}`]))
    .join("\n");
}

export const cardView = (p: Product) => ({ ...searchView(p), available: p.available, maxQuantity: p.maxQuantity, url: p.url });

export function cartLine(p: Product, quantity: number | undefined, sum: number | undefined): CartLine {
  const pack = p.packKg ? `pack ${packOf(p)}` : undefined;
  const sizeNotInName = parseSize(p.name) ? undefined : p.size;
  return {
    id: p.id,
    name: p.name,
    quantity,
    amount: p.packKg && quantity ? packOf(p, quantity) : undefined,
    sum,
    approx: p.byWeight ? true : undefined,
    size: p.byWeight ? pack : sizeNotInName,
    unitPrice: p.unitPrice,
    available: p.available ? undefined : false,
  };
}
