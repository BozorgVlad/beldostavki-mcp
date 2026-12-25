export interface Size { amount: number; unit: "g" | "ml" }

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

/** Names are short. A longer text is not one, and could keep these patterns busy for seconds. */
const start = (text: string | undefined) => (text ?? "").slice(0, 300).toLowerCase().replace(/[‐-―−]/g, "-");
const ranges = (text: string) => [...text.matchAll(RANGE)].map((m) => ({ min: number(m[1]!), max: number(m[2]!), unit: m[3]! })).filter(({ min, max }) => min < max);

/** Net size written in a name: "380 г", "0,93 л", "8х62.5 г". Two different sizes give nothing rather than a guess. */
export function parseSize(text: string | undefined): Size | undefined {
  const found: Size[] = [];
  let rest = start(text);
  // "300-400 г" is any size between, and "9-14 кг" says for whom the nappies are.
  if (ranges(rest).length || THOUSANDS.test(rest)) return undefined;
  const take = (pattern: string, read: (m: string[]) => Size) => {
    rest = rest.replace(new RegExp(pattern, "g"), (...m) => (found.push(read(m as string[])), " "));
  };
  // Multipacks first, or "8х62.5 г" would be read as 62.5 g.
  take(String.raw`(\d+)${TIMES}${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}${TIMES}(\d+)(?:\s*шт)?`, (m) => toSize(m[3]!, m[1]!, m[2]!));
  take(String.raw`${COUNT}(?:\s*по\s*|${TIMES})${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}`, (m) => toSize("1", m[1]!, m[2]!));
  const [first] = found;
  return first?.amount && found.every((s) => s.unit === first.unit && s.amount === first.amount) ? first : undefined;
}

/** Fat or another percentage in a name. */
export function parsePercent(text: string | undefined): number | undefined {
  const m = new RegExp(`${NUMBER}\\s*%`).exec(start(text));
  return m ? number(m[1]!) : undefined;
}

/** Weight range of a pack in kilograms: "фасовка 0.6 -0.9 кг". */
export function parseRange(text: string | undefined): { min: number; max: number } | undefined {
  const range = ranges(start(text)).find(({ unit }) => unit === "кг");
  return range && { min: range.min, max: range.max };
}

/** "10.03/kg" from a price and a size. */
export function unitPrice(price: number | undefined, size: Size | undefined): string | undefined {
  if (price === undefined || !size?.amount) return undefined;
  return `${Math.round((price / size.amount) * 100_000) / 100}/${size.unit === "g" ? "kg" : "l"}`;
}
