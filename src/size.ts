export interface Size { amount: number; unit: "g" | "ml" }
/** What a pack holds: by weight or volume, or else in pieces. */
export interface Content { amount: number; unit: Size["unit"] | "pc" }

const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
// JavaScript's \b does not know Cyrillic letters.
const UNIT = String.raw`(кг|гр|г|мл|л)(?![а-яёa-z])`;
const TIMES = String.raw`\s*[xх×*]\s*`;
const COUNT = String.raw`(\d+)\s*(?:пак|пир|шт)[а-яё]*\.?`;
/** Where a number of its own starts: not inside another one, nor the end of "№5" or "3 в 1". */
const START = String.raw`(?<!\d|\d[.,]|№\s*|\d\s*в\s*)`;
const RANGE = new RegExp(String.raw`${START}${NUMBER}\s*-\s*${NUMBER}\s*${UNIT}`, "g");
/** "1 500 г" may be 1.5 kg, or 500 g after some other number. "1.500 г" is hardly a gram and a half. The end of a code or a grade, as in "41/50 330 г", is no such number, but "6х1 500 мл" has one. */
const THOUSANDS = new RegExp(String.raw`(?:${START}(?<![a-wyzа-фц-яё]|\d[/-])\d{1,3}(?:\s+\d{3})+\s*|\d[.,]\d{3}\s*(?=г|мл))${UNIT}`);
const number = (s: string) => Number(s.replace(",", "."));

function toSize(count: string, amount: string, unit: string): Size {
  const big = unit === "кг" || unit === "л";
  const total = number(count) * number(amount) * (big ? 1000 : 1);
  return { amount: Math.round(total * 100) / 100, unit: unit === "л" || unit === "мл" ? "ml" : "g" };
}

/** Names are short. A longer text is not one, and could keep these patterns busy for seconds. A site may give something else than a text. */
const prepared = (text: unknown) => (typeof text === "string" ? text : "").slice(0, 300).toLowerCase().replace(/[‐-―−]/g, "-");
const ranges = (text: string) =>
  [...text.matchAll(RANGE)]
    .map(([, min, max, unit]) => ({ min: number(min!), max: number(max!), unit: unit! }))
    .filter(({ min, max }) => min < max);

/** Net size written in a name: "380 г", "0,93 л", "8х62.5 г". Two different sizes give nothing rather than a guess. */
export function parseSize(text: string | undefined): Size | undefined {
  const found: Size[] = [];
  let rest = prepared(text);
  // "300-400 г" is any size between, and "9-14 кг" says for whom the nappies are.
  if (ranges(rest).length || THOUSANDS.test(rest)) return undefined;
  /** Reads all that fits the pattern and cuts it out, so that the next patterns do not see it. */
  const take = (pattern: string, read: (m: string[]) => Size) => {
    rest = rest.replace(new RegExp(pattern, "g"), (...m) => {
      found.push(read(m as string[]));
      return " ";
    });
  };
  // Multipacks first, or "8х62.5 г" would be read as 62.5 g.
  take(String.raw`(\d+)${TIMES}${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}${TIMES}(\d+)(?:\s*шт)?`, (m) => toSize(m[3]!, m[1]!, m[2]!));
  take(String.raw`${COUNT}(?:\s*по\s*|${TIMES})${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}`, (m) => toSize("1", m[1]!, m[2]!));
  const [first] = found;
  return first?.amount && found.every((s) => s.unit === first.unit && s.amount === first.amount) ? first : undefined;
}

const PIECES = String.raw`(?:шт(?:ук[аи]?)?|рул(?:он[а-яё]*)?|капс(?:ул[а-яё]*)?|пак(?:ет[а-яё]*)?)(?![а-яёa-z])`;
/** "3х100 шт", but neither the end of "8-10 шт" nor of "10+2 шт". */
const COUNTED = new RegExp(String.raw`(?<!\d|\d[.,/]|\d\s*[-+]\s*)(?:(\d+)${TIMES})?(\d+)\s*${PIECES}(?:\.?${TIMES}(\d+))?`, "g");
/** "3 упаковки по 10 шт": how many there are in all is not certain. */
const PACKS = new RegExp(String.raw`\d\s*(?:уп|пач)|(?<![а-яё])по\s*\d+\s*${PIECES}`);
const HAS_SIZE = new RegExp(`${NUMBER}\\s*${UNIT}`);
const MANY = new RegExp(String.raw`\d\s+\d{3}\s*${PIECES}`);

/** Pieces in a pack, if the name has no weight or volume: "10 шт", "8 рулонов". A single piece says nothing about its size. */
export function parseCount(text: string | undefined): number | undefined {
  // No pack weighs "9-14 кг": that is for whom the nappies are.
  const rest = prepared(text).replace(RANGE, (range, min, _max, unit) => (unit === "кг" && number(min) >= 2 ? " " : range));
  if ([HAS_SIZE, MANY, PACKS].some((unclear) => unclear.test(rest))) return undefined;
  const counts = [...rest.matchAll(COUNTED)].map(([, times = "1", count, again = "1"]) => Number(times) * Number(count) * Number(again));
  const [first = 0, ...others] = new Set(counts);
  return !others.length && first > 1 ? first : undefined;
}

/** Fat or another percentage in a name. */
export function parsePercent(text: string | undefined): number | undefined {
  const m = new RegExp(`${NUMBER}\\s*%`).exec(prepared(text));
  return m ? number(m[1]!) : undefined;
}

/** Weight range of a pack in kilograms: "фасовка 0.6 -0.9 кг". */
export function parseRange(text: string | undefined): { min: number; max: number } | undefined {
  const range = ranges(prepared(text)).find(({ unit }) => unit === "кг");
  return range && { min: range.min, max: range.max };
}

/** "10.03/kg" from a price and a size. */
export function unitPrice(price: number | undefined, size: Size | undefined): string | undefined {
  if (price === undefined || !size?.amount) return undefined;
  return `${Math.round((price / size.amount) * 100_000) / 100}/${size.unit === "g" ? "kg" : "l"}`;
}
