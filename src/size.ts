export interface Size { amount: number; unit: "g" | "ml" }

const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
// JavaScript's \b does not know Cyrillic letters.
const UNIT = String.raw`(кг|гр|г|мл|л)(?![а-яёa-z])`;
const TIMES = String.raw`\s*[xх×*]\s*`;
const COUNT = String.raw`(\d+)\s*(?:пак|пир|шт)[а-яё]*\.?`;
const number = (s: string) => Number(s.replace(",", "."));

function toSize(count: string, amount: string, unit: string): Size {
  const big = unit === "кг" || unit === "л";
  const total = number(count) * number(amount) * (big ? 1000 : 1);
  return { amount: Math.round(total * 100) / 100, unit: unit === "л" || unit === "мл" ? "ml" : "g" };
}

/** Names are short. A longer text is not one, and could keep these patterns busy for seconds. */
const start = (text: string | undefined) => (text ?? "").slice(0, 300).toLowerCase();
/** "9-14 кг" is a range, and "1 000 г" may be a number and a size. */
const UNCLEAR = new RegExp(String.raw`\d\s*[-–]\s*${NUMBER}\s*${UNIT}|(?<![\p{L}\d.,№])\d{1,3} \d{3}\s*${UNIT}`, "u");

/** Net size written in a name: "380 г", "0,93 л", "8х62.5 г". Two different sizes give nothing rather than a guess. */
export function parseSize(text: string | undefined): Size | undefined {
  const found: Size[] = [];
  let rest = start(text);
  if (UNCLEAR.test(rest)) return undefined;
  const take = (pattern: string, read: (m: string[]) => Size) => {
    rest = rest.replace(new RegExp(pattern, "g"), (...m) => (found.push(read(m as string[])), " "));
  };
  // Multipacks first, or "8х62.5 г" would be read as 62.5 g.
  take(String.raw`(\d+)${TIMES}${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}${TIMES}(\d+)(?:\s*шт)?`, (m) => toSize(m[3]!, m[1]!, m[2]!));
  take(String.raw`${COUNT}(?:\s*по\s*|${TIMES})${NUMBER}\s*${UNIT}`, (m) => toSize(m[1]!, m[2]!, m[3]!));
  take(String.raw`${NUMBER}\s*${UNIT}`, (m) => toSize("1", m[1]!, m[2]!));
  const [first] = found;
  return first && found.every((s) => s.unit === first.unit && s.amount === first.amount) ? first : undefined;
}

/** Fat or another percentage in a name. */
export function parsePercent(text: string | undefined): number | undefined {
  const m = new RegExp(`${NUMBER}\\s*%`).exec(start(text));
  return m ? number(m[1]!) : undefined;
}

/** Weight range of a pack in kilograms: "фасовка 0.6 -0.9 кг". */
export function parseRange(text: string | undefined): { min: number; max: number } | undefined {
  const m = new RegExp(String.raw`${NUMBER}\s*[-–]\s*${NUMBER}\s*кг`).exec(start(text));
  if (!m) return undefined;
  const [min, max] = [number(m[1]!), number(m[2]!)];
  return min < max ? { min, max } : undefined;
}

/** "10.03/kg" from a price and a size. */
export function unitPrice(price: number | undefined, size: Size | undefined): string | undefined {
  if (price === undefined || !size?.amount) return undefined;
  return `${Math.round((price / size.amount) * 100_000) / 100}/${size.unit === "g" ? "kg" : "l"}`;
}
