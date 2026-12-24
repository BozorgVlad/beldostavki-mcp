import { parsePercent, parseSize, type Size } from "./size.js";
import type { Product } from "./stores/types.js";

const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s",
  т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "i", ь: "", э: "e", ю: "iu", я: "ia", і: "i", ў: "u", y: "i",
};
/** "Махеевъ" and "Maheev" become equal. */
const plain = (s: string) => [...s.toLowerCase()].map((c) => LATIN[c] ?? c).join("").replace(/[^a-z0-9]/g, "");

/** One name may contain the other: "Савушкин" and "Савушкин продукт". */
function sameBrand(a: string, b: string): boolean {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length) as [string, string];
  return short === long ? short !== "" : short.length > 3 && long.includes(short);
}

const sameSize = (a: Size, b: Size) => a.unit === b.unit && Math.abs(a.amount - b.amount) <= 0.01 * Math.max(a.amount, b.amount);

/** Net size of one piece. */
export const sizeOf = (p: Product): Size | undefined => parseSize(p.size) ?? parseSize(p.name);

/** False only when a known size or percentage differs. */
export function mayBeSame(a: Product, b: Product): boolean {
  const [sizeA, sizeB, percentA, percentB] = [sizeOf(a), sizeOf(b), parsePercent(a.name), parsePercent(b.name)];
  return (!sizeA || !sizeB || sameSize(sizeA, sizeB)) && (percentA === undefined || percentB === undefined || percentA === percentB);
}

/** Good enough to show to the agent, not to decide: another flavour of the same brand passes too. */
export const isCandidate = (wanted: Product, p: Product) =>
  Boolean(p.available && !p.byWeight && wanted.brand && p.brand && sizeOf(wanted) && sizeOf(p)) && sameBrand(wanted.brand!, p.brand!) && mayBeSame(wanted, p);

const stems = (name: string) => new Set(name.split(/[^\p{L}]+/u).filter((w) => w.length > 3).map((w) => plain(w).slice(0, 5)));

/** The candidates whose names share the most words come first: the search of a store does not know what was picked elsewhere. */
export function closest(wanted: Product, candidates: Product[]): Product[] {
  const words = stems(wanted.name);
  const shared = (p: Product) => [...stems(p.name)].filter((w) => words.has(w)).length;
  return candidates.toSorted((a, b) => shared(b) - shared(a));
}

/** What to type into the search of another store. Nothing without a brand and a size, because no result could be a candidate. */
export function queryFor(p: Product): string | undefined {
  if (!p.brand || !sizeOf(p)) return undefined;
  const percent = parsePercent(p.name);
  const word = p.name.split(/[\s,]+/)[0]!;
  return [plain(p.brand.split(" ")[0]!) === plain(word) ? "" : word, p.brand, percent === undefined ? "" : `${percent}%`].filter(Boolean).join(" ").slice(0, 100);
}
