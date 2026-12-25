import { sizeOf } from "./match.js";
import type { Size } from "./size.js";
import { round2, round3 } from "./stores/shared.js";
import type { Product, StoreName } from "./stores/types.js";

export const MATCHES = ["exact", "similar", "substitute"] as const;
export type Match = (typeof MATCHES)[number];

/** A product chosen for one item of the list. `quantity` is in pieces or packs. */
export interface Choice {
  item: string;
  product: Product;
  quantity: number;
  match: Match;
  /** Found by the server, not picked by the agent. */
  source?: "remembered" | "barcode";
}
/** What each store that answered can sell. */
export type Choices = Map<StoreName, Choice[]>;

/** Why this much of a product cannot be ordered now. */
export function problem(p: Product, quantity: number): string | undefined {
  const { minQuantity: min = 1, step = 1, maxQuantity: max = Infinity } = p;
  if (!p.available || max <= 0) return "out of stock";
  // The site may also give null or zero.
  if (!p.price) return p.priceWithCard ? "only the price with the loyalty card is known" : "no price";
  if (p.byWeight && !p.packKg) return "the weight of a pack is unknown, so it cannot be ordered";
  if (quantity > max) return `at most ${max} can be ordered`;
  if (quantity < min) return `sold from ${min}`;
  return quantity % step ? `sold by ${step}` : undefined;
}

const cost = ({ product: p, quantity }: Choice, price = p.price!, packKg = p.packKg!) => round2(price * (p.byWeight ? packKg : 1) * quantity);
const sum = (numbers: number[]) => round2(numbers.reduce((a, b) => a + b, 0));

function amountOf({ product: p, quantity }: Choice): Size | undefined {
  const one = p.byWeight ? ({ amount: p.packKg! * 1000, unit: "g" } as const) : sizeOf(p);
  return one && { unit: one.unit, amount: one.amount * quantity };
}

const withCard = (c: Choice) => (c.product.priceWithCard ? cost(c, c.product.priceWithCard) : undefined);
const lightest = (c: Choice) => (c.product.packMinKg ? cost(c, c.product.price, c.product.packMinKg) : undefined);

export function lineView(c: Choice) {
  const amount = amountOf(c);
  return {
    item: c.item,
    id: c.product.id,
    // The agent knows the names of its own picks.
    name: c.source && c.product.name,
    quantity: c.quantity,
    match: c.match,
    source: c.source,
    sum: cost(c),
    sumWithCard: withCard(c),
    sumMin: lightest(c),
    approx: c.product.byWeight ? true : undefined,
    amount: amount && `${round3(amount.amount / 1000)} ${amount.unit === "g" ? "kg" : "l"}`,
  };
}

/** Without bags and delivery. */
export function totals(choices: Choice[]) {
  const total = (special: (c: Choice) => number | undefined) =>
    choices.some((c) => special(c) !== undefined) ? sum(choices.map((c) => special(c) ?? cost(c))) : undefined;
  return { goodsTotal: sum(choices.map((c) => cost(c))), goodsTotalWithCard: total(withCard), goodsTotalMin: total(lightest) };
}

/** Totals over the same items in every store, the only ones that can be compared with each other. */
export function common(items: string[], choices: Choices) {
  const shared = items.filter((item) => [...choices.values()].every((list) => list.some((c) => c.item === item)));
  return {
    items: shared.length,
    leftOut: items.filter((item) => !shared.includes(item)),
    stores: shared.length ? Object.fromEntries([...choices].map(([store, list]) => [store, totals(list.filter((c) => shared.includes(c.item)))])) : undefined,
  };
}

function perKg(p: Product): number | undefined {
  if (p.byWeight) return p.price;
  const size = sizeOf(p);
  return size?.unit === "g" ? (p.price! / size.amount) * 1000 : undefined;
}

/** Each item where it is cheapest, in as few stores as equal prices allow. Card prices are left out. */
export function split(items: string[], choices: Choices) {
  const offers = items.map((item) => {
    const all = [...choices].flatMap(([store, list]) => list.filter((c) => c.item === item).map((c) => ({ store, c })));
    const real = all.filter(({ c }) => c.match !== "substitute");
    const pool = real.length ? real : all;
    // Packs of weighed goods differ between stores, so the smaller one must not win.
    const byKg = pool.some(({ c }) => c.product.byWeight) && pool.every(({ c }) => perKg(c.product) !== undefined);
    const prices = pool.map(({ c }) => (byKg ? perKg(c.product)! : cost(c)));
    return { item, cheapest: pool.filter((_, i) => prices[i] === Math.min(...prices)) };
  });
  const chosen: Choices = new Map();
  // Items with one cheapest store decide where to go anyway; the ties then join them.
  for (const { cheapest } of offers.toSorted((a, b) => a.cheapest.length - b.cheapest.length)) {
    const best = cheapest.find((o) => chosen.has(o.store)) ?? cheapest[0];
    if (best) chosen.set(best.store, [...(chosen.get(best.store) ?? []), best.c]);
  }
  const missing = offers.filter((o) => !o.cheapest.length).map((o) => o.item);
  return {
    goodsTotal: totals([...chosen.values()].flat()).goodsTotal,
    deliveries: chosen.size,
    stores: Object.fromEntries([...chosen].map(([store, list]) => [store, { goodsTotal: totals(list).goodsTotal, items: list.map((c) => c.item) }])),
    missing: missing.length ? missing : undefined,
  };
}
