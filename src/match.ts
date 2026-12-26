import { type Content, parseCount, parsePercent, parseSize, type Size } from "./size.js";
import type { Product } from "./stores/types.js";

const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s",
  т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "i", ь: "", э: "e", ю: "iu", я: "ia", і: "i", ў: "u", y: "i",
};
/** "Махеевъ" and "Maheev" become equal, and so do "Слуцкий" and "Слуцкi". */
function plain(s: string): string {
  const latin = [...s.toLowerCase()].map((c) => LATIN[c] ?? c).join("");
  return latin.replace(/[^a-z0-9]/g, "").replace(/(.)\1+/g, "$1");
}

/** One name may contain the other: "Савушкин" and "Савушкин продукт". */
function sameBrand(a: string, b: string): boolean {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length) as [string, string];
  return short === long ? short !== "" : short.length > 3 && long.includes(short);
}

const sameSize = (a: Size, b: Size) => a.unit === b.unit && Math.abs(a.amount - b.amount) <= 0.01 * Math.max(a.amount, b.amount);

const sizeOf = (p: Product): Size | undefined => parseSize(p.size) ?? parseSize(p.name);
const countOf = (p: Product): number | undefined => parseCount(p.name) ?? parseCount(p.size);
/** Of one pack: the net size, or else the number of pieces. */
export function contentOf(p: Product): Content | undefined {
  const [size, count] = [sizeOf(p), countOf(p)];
  return size ?? (count ? { amount: count, unit: "pc" } : undefined);
}

function isAlike(a: Product, b: Product): boolean {
  const [sizeA, sizeB] = a.byWeight || b.byWeight ? [] : [sizeOf(a), sizeOf(b)];
  const [percentA, percentB] = [parsePercent(a.name), parsePercent(b.name)];
  return (!sizeA || !sizeB || sameSize(sizeA, sizeB)) && (percentA === undefined || percentB === undefined || percentA === percentB);
}

/** False only when a known size, number of pieces or percentage differs. Packs of weighed goods have no size to compare. */
export function mayBeSame(a: Product, b: Product): boolean {
  const [countA, countB] = a.byWeight || b.byWeight ? [] : [countOf(a), countOf(b)];
  return isAlike(a, b) && (!countA || !countB || countA === countB);
}

/** Some stores have the brand only in the name, or file the goods under the factory. */
const inName = (brand: string, p: Product) => plain(brand).length > 3 && plain(p.name).includes(plain(brand));

/** True only when both brands are known and neither product names the other's. */
export function isOtherBrand(a: Product, b: Product): boolean {
  if (!a.brand || !b.brand) return false;
  return !sameBrand(a.brand, b.brand) && !inName(a.brand, b) && !inName(b.brand, a);
}

const lettersOnly = (text: string) => text.split(/[^\p{L}]+/u);
const stem = (word: string) => plain(word).slice(0, 5);
const stems = (p: Product) => new Set(lettersOnly(`${p.brand ?? ""} ${p.name}`).filter((word) => word.length > 3).map(stem));
function countShared(words: Set<string>, p: Product): number {
  return [...stems(p)].filter((w) => words.has(w)).length;
}

/** "Лук" and "Лук репчатый" share the main word. */
function hasMainWord(wanted: Product, p: Product): boolean {
  const main = stem(wordsOf(wanted)[0]);
  return lettersOnly(p.name).some((word) => plain(word) !== "" && plain(word).startsWith(main));
}

/** Two words in common, or one if there is only one: "Сметана". A short one has to be in the name: "Чай". */
function sharesEnoughWords(wanted: Product, p: Product): boolean {
  const words = stems(wanted);
  if (!words.size) return plain(p.name).includes(plain(queryFor(wanted)));
  return countShared(words, p) >= Math.min(2, words.size);
}

/** Good enough to show to the agent, not to decide: another flavour of the same brand or number of pieces passes too. */
export function isCandidate(wanted: Product, p: Product): boolean {
  if (!p.available || !isAlike(wanted, p)) return false;
  // Weighed goods seldom have a brand, and another store may sell them in bags.
  if (wanted.byWeight) return hasMainWord(wanted, p);
  if (!wanted.brand) return !p.byWeight && sharesEnoughWords(wanted, p);
  // The same brand may be sold by weight here. That is never the same goods as a piece, only something to offer.
  return (p.brand !== undefined && sameBrand(wanted.brand, p.brand)) || inName(wanted.brand, p);
}

/** The candidates that share the most words come first, and those sold in the same way: the search of a store does not know what was picked elsewhere. */
export const closest = <T extends Product>(wanted: Product, candidates: T[]): T[] => {
  const words = stems(wanted);
  return candidates
    .map((p) => ({ p, shared: countShared(words, p), otherWay: Number(p.byWeight !== wanted.byWeight) }))
    .sort((a, b) => b.shared - a.shared || a.otherWay - b.otherWay)
    .map(({ p }) => p);
};

const GENERIC = /^(продукт|прод|изделие|изд|п\/ф|полуфабрикат)\.?$/i;
/** The words of a name without sizes, so not the "1 л" of "Молоко, 1 л". */
function wordsOf(p: Product): [string, string] {
  // A comma inside "2,5%" does not end a word.
  const all = p.name.split(/(?:\s|,(?!\d)|(?<!\d),)+/).filter(Boolean);
  // "Продукт из мяса птицы Рулет ароматный" is a "Рулет": the name itself starts with the next capital letter.
  const start = GENERIC.test(all[0] ?? "") ? all.findIndex((word, i) => i > 0 && /^["«]?\p{Lu}\p{Ll}/u.test(word)) : 0;
  const words = all.slice(Math.max(0, start));
  const isSize = (word: string) => !word.includes("%") && /^(\d.*|к?г|гр|м?л|шт)\.?$/i.test(word);
  const [first = words[0] ?? "", second = ""] = words.filter((word) => !isSize(word));
  return [first, second];
}

/** What to type into the search of another store: the first word, the brand and the percentage, or the first two words. */
export function queryFor(p: Product): string {
  const [first, second] = wordsOf(p);
  if (!p.brand) return `${first} ${second}`.trim();
  const startsWithBrand = plain(p.brand.split(" ")[0]!) === plain(first);
  const percent = parsePercent(p.name);
  const words = [startsWithBrand ? "" : first, p.brand, percent === undefined ? "" : `${percent}%`];
  return words.filter(Boolean).join(" ").slice(0, 100);
}
