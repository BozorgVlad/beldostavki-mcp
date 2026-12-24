import { parseSize } from "../size.js";
import type { CartLine, Product } from "./types.js";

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
