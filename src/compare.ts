import { contentOf, isOtherBrand } from "./match.js";
import { type Content, parsePercent } from "./size.js";
import { orNothing, round2, round3 } from "./stores/shared.js";
import type { Delivery, Product, StoreName } from "./stores/types.js";

export const MATCHES = ["exact", "similar", "substitute"] as const;
export type Match = (typeof MATCHES)[number];

/** A product chosen for one item of the list. `quantity` is in pieces or packs. */
export interface Choice {
  item: string;
  product: Product;
  quantity: number;
  match: Match;
  /** Found by the server, not picked by the agent. */
  source?: Source;
  /** The user agrees to the substitutes of this item in this call. */
  approved?: boolean;
}
export type Source = "remembered" | "barcode" | "approved";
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

/** Not rounded, for comparing. */
const exactCost = ({ product: p, quantity }: Choice, price = p.price!, packKg = p.packKg!) => price * (p.byWeight ? packKg : 1) * quantity;
const cost = (...args: Parameters<typeof exactCost>) => round2(exactCost(...args));
const add = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
export const sum = (numbers: number[]) => round2(add(numbers));

/** A product and how much of it. */
export type Much = Pick<Choice, "product" | "quantity">;
export function amountOf({ product: p, quantity }: Much): Content | undefined {
  const one = !p.byWeight ? contentOf(p) : p.packKg ? ({ amount: p.packKg * 1000, unit: "g" } as const) : undefined;
  return one && { unit: one.unit, amount: one.amount * quantity };
}
const amountText = ({ amount, unit }: Content) => (unit === "pc" ? `${amount} pcs` : `${round3(amount / 1000)} ${unit === "g" ? "kg" : "l"}`);
/** By how much to multiply `a` to get as much as `b`. Undefined when the amounts are unknown or in different units. */
function timesTo(a: Much, b: Much): number | undefined {
  const [from, to] = [amountOf(a), amountOf(b)];
  return from?.amount && to && from.unit === to.unit ? to.amount / from.amount : undefined;
}
/** How many pieces or packs of `product` are closest to what was wanted. Undefined when pieces and packs cannot be counted alike. */
export function sameAmount(product: Product, wanted: Much): number | undefined {
  const times = timesTo({ product, quantity: 1 }, wanted);
  if (times !== undefined) return Math.max(1, Math.round(times));
  return product.byWeight === wanted.product.byWeight ? wanted.quantity : undefined;
}

/** How a product differs from the wanted one, as far as names and sizes tell. */
function differences(c: Choice, wanted: Much) {
  const [is, was] = [c.product, wanted.product];
  const [amount, wantedAmount, times] = [amountOf(c), amountOf(wanted), timesTo(c, wanted)];
  const otherAmount = times !== undefined && Math.abs(times - 1) > 0.01;
  const [percent, wantedPercent] = [parsePercent(is.name), parsePercent(was.name)];
  const found = [
    otherAmount && `${amountText(amount!)}, wanted ${amountText(wantedAmount!)}`,
    percent !== undefined && wantedPercent !== undefined && percent !== wantedPercent && `${percent}%, wanted ${wantedPercent}%`,
    // Stores may name one brand in two ways: the agent has seen that in its own picks, but not in a remembered pair.
    (c.match !== "exact" || c.source === "remembered") && isOtherBrand(was, is) && `brand ${is.brand}, wanted ${was.brand}`,
  ].filter(Boolean);
  return { differs: orNothing(found)?.join("; "), sumSameAmount: otherAmount ? round2(exactCost(c) * times) : undefined };
}

const withCard = (c: Choice) => (c.product.priceWithCard ? cost(c, c.product.priceWithCard) : undefined);
const lightest = (c: Choice) => (c.product.packMinKg ? cost(c, c.product.price, c.product.packMinKg) : undefined);

/** `wanted` is the product that the list was made from. */
export function lineView(c: Choice, wanted?: Much) {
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
    amount: amount && amountText(amount),
    ...(wanted && wanted.product !== c.product ? differences(c, wanted) : {}),
  };
}

/** Without bags and delivery. */
export function totals(choices: Choice[]) {
  const total = (special: (c: Choice) => number | undefined) =>
    choices.some((c) => special(c) !== undefined) ? sum(choices.map((c) => special(c) ?? cost(c))) : undefined;
  return { goodsTotal: sum(choices.map((c) => cost(c))), goodsTotalWithCard: total(withCard), goodsTotalMin: total(lightest) };
}

export type Terms = Map<StoreName, Delivery | null>;
/** What it costs to get goods for this sum. Says nothing where the store gave no price. */
export function feeFor(goods: number, terms: Delivery | null | undefined) {
  if (!terms) return {};
  const { price, freeFrom, minOrder, express } = terms;
  const lacks = (minimums: number[] | undefined) => round2(Math.max(0, (minimums?.[0] ?? 0) - goods));
  const usual = price !== undefined || freeFrom !== undefined || minOrder !== undefined;
  const missing = lacks(usual ? minOrder : express?.minOrder);
  const fee = freeFrom !== undefined && goods >= freeFrom ? 0 : price;
  // Too little for the usual delivery, or there is none now.
  const byExpress = (missing || !usual) && express?.price !== undefined && !lacks(express.minOrder);
  const deliveryPrice = byExpress ? express.price : missing ? undefined : fee;
  const usualWay = usual && !missing;
  return {
    deliveryPrice,
    express: byExpress ? true : undefined,
    belowMinOrder: missing || undefined,
    // Some slots ask for more than the cheapest one does.
    someSlotsNeed: (usualWay && lacks(minOrder?.slice(-1))) || undefined,
    toFreeDelivery: usualWay && fee && freeFrom !== undefined ? round2(freeFrom - goods) : undefined,
    withDelivery: deliveryPrice === undefined ? undefined : round2(goods + deliveryPrice),
  };
}

const notExact = (list: Choice[]) => orNothing(list.filter((c) => c.match !== "exact").map((c) => c.item));
/** Found or picked, the user has agreed to it, amount included. */
const agreed = (c: Choice) => c.source === "approved" || Boolean(c.approved);
/** In whole kopecks: nobody pays less than one. */
const differ = (a: number, b: number) => round2(a) - round2(b);

/** Every way to choose some of them, or none. */
const groups = <T>(all: T[]): T[][] => all.reduce<T[][]>((sets, one) => [...sets, ...sets.map((set) => [...set, one])], [[]]);

/**
 * Two stores, or all three, over the items that each of them has: first only the same goods, then with substitutes.
 * Sums are recounted to the wanted amount, so that a smaller pack does not look cheaper.
 */
export function compared(items: string[], choices: Choices, wanted: Map<string, Much>) {
  return groups([...choices.keys()]).filter((stores) => stores.length > 1).flatMap((stores) => {
    const shared = items.flatMap((item) => {
      const found = stores.flatMap((store) => choices.get(store)!.find((c) => c.item === item) ?? []);
      return found.length === stores.length ? [found] : [];
    });
    const row = (goods: string, list: Choice[][]) => {
      const unknown: string[] = [];
      const sums = list.map((found) => {
        const times = found.map((c) => timesTo(c, wanted.get(c.item) ?? found[0]!));
        // All or none, or the sums would be for different amounts.
        const alike = times.every((t) => t !== undefined);
        if (!alike) unknown.push(found[0]!.item);
        return found.map((c, i) => exactCost(c) * (alike ? times[i]! : 1));
      });
      return { stores: stores.join(", "), goods, items: list.length, ...Object.fromEntries(stores.map((store, i) => [store, sum(sums.map((one) => one[i]!))])), amountsUnknown: orNothing(unknown)?.join("; ") };
    };
    const same = shared.filter((found) => found.every((c) => c.match === "exact"));
    return [...(same.length ? [row("same", same)] : []), ...(shared.length > same.length ? [row("with substitutes", shared)] : [])];
  });
}

/**
 * The cheapest way to buy the list, delivery and minimum orders included. Card prices are left out.
 * A store whose delivery price is unknown cannot be compared by price, so as few of them as possible are used.
 * ponytail: goods are moved to reach a free delivery or a minimum order one store at a time, which can miss a slightly cheaper way.
 */
export function split(items: string[], choices: Choices, terms: Terms = new Map(), wanted: Map<string, Much> = new Map()) {
  const amountsUnknown: string[] = [];
  const offers = items.map((item) => {
    const all = [...choices].flatMap(([store, list]) => list.filter((c) => c.item === item).map((c) => ({ store, c })));
    const real = all.filter(({ c }) => c.match === "exact" || agreed(c));
    const pool = real.length ? real : all;
    // Packs differ between stores, so the smaller one must not win.
    const want = wanted.get(item);
    const times = pool.map(({ c }) => timesTo(c, want ?? pool[0]!.c));
    // An amount that the user agreed to stands for the wanted one, even if its size is unknown.
    const alike = times.every((t, i) => t !== undefined || (want && agreed(pool[i]!.c)));
    if (!alike && pool.length > 1) amountsUnknown.push(item);
    return pool.map((o, i) => ({ ...o, price: exactCost(o.c) * ((alike && times[i]) || 1) }));
  });
  const sold = offers.filter((pool) => pool.length);
  type Offer = (typeof sold)[number][number];
  const planOf = (taken: Offer[]) => {
    const parts = [...choices.keys()].flatMap((store) => {
      const list = taken.filter((o) => o.store === store).map((o) => o.c);
      if (!list.length) return [];
      const { goodsTotal } = totals(list);
      return [{ store, list, goodsTotal, fee: feeFor(goodsTotal, terms.get(store)) }];
    });
    const refused = parts.filter(({ fee }) => fee.belowMinOrder && fee.deliveryPrice === undefined).length;
    return { taken, parts, refused, price: add(taken.map((o) => o.price)) + add(parts.map((p) => p.fee.deliveryPrice ?? 0)) };
  };
  type Plan = ReturnType<typeof planOf>;
  /** All that these stores have, each item where it is cheapest. */
  const planFor = (stores: StoreName[]) =>
    planOf(sold.flatMap((pool) => pool.filter((o) => stores.includes(o.store)).toSorted((a, b) => differ(a.price, b.price) || Number(a.c.match !== "exact") - Number(b.c.match !== "exact")).slice(0, 1)));
  const substitutes = (plan: Plan) => notExact(plan.taken.map((o) => o.c))?.length ?? 0;
  const unknown = (plan: Plan) => orNothing(plan.parts.filter((p) => p.fee.deliveryPrice === undefined).map((p) => p.store));
  const unpriced = (plan: Plan) => unknown(plan)?.length ?? 0;
  const byPrice = (a: Plan, b: Plan) => a.refused - b.refused || unpriced(a) - unpriced(b) || differ(a.price, b.price) || a.parts.length - b.parts.length || substitutes(a) - substitutes(b) || a.price - b.price;
  const lacks = (plan: Plan) => items.filter((item) => !plan.taken.some((o) => o.c.item === item));

  /** The plan with enough goods moved to a store to reach this sum there, those that cost the least more first. */
  const filled = ({ taken }: Plan, store: StoreName, level: number): Plan[] => {
    let need = level - add(taken.filter((o) => o.store === store).map((o) => cost(o.c)));
    const moves = taken
      .flatMap((from, i) => sold[i]!.filter((to) => to.store === store && from.store !== store).map((to) => ({ i, to, goods: cost(to.c), extra: to.price - from.price })))
      .sort((a, b) => a.extra / a.goods - b.extra / b.goods);
    const used = moves.filter(({ goods }) => need > 1e-9 && ((need -= goods), true));
    if (need > 1e-9) return [];
    // The last one may have made some of the others needless.
    const kept = used.toSorted((a, b) => b.extra - a.extra).filter(({ goods, extra }) => !(extra > 0 && need + goods < 1e-9 && ((need += goods), true)));
    return [planOf(taken.map((o, i) => kept.find((m) => m.i === i)?.to ?? o))];
  };
  /** Moves goods between the stores while that saves more on the delivery than they cost more. */
  const improved = (plan: Plan): Plan => {
    const single = plan.taken.flatMap((from, i) => sold[i]!.filter((to) => to !== from).map((to) => planOf(plan.taken.with(i, to))));
    const full = [...terms].flatMap(([store, t]) => [t?.freeFrom, t?.minOrder?.[0], t?.express?.minOrder?.[0]].flatMap((level) => (level ? filled(plan, store, level) : [])));
    const [next] = [...single, ...full].sort(byPrice);
    return next && byPrice(next, plan) < 0 ? improved(next) : plan;
  };

  // A plan has to have all that can be bought at all, and all the stores together do.
  const best = groups([...choices.keys()]).map(planFor).filter((p) => p.taken.length === sold.length).map(improved).sort(byPrice)[0]!;
  /** Cheaper even if what it lacks cost as much as in the best plan. Perhaps not with its delivery, when that is unknown. */
  const beatsBest = (plan: Plan) => plan.refused <= best.refused && differ(plan.price + add(best.taken.filter((o) => lacks(plan).includes(o.c.item)).map((o) => o.price)), best.price) < 0;
  const [single] = [...choices.keys()]
    .map((store) => planFor([store]))
    .filter((plan) => plan.taken.length && (best.parts.length > 1 || beatsBest(plan)))
    .sort((a, b) => b.taken.length - a.taken.length || byPrice(a, b));

  const alone = single?.parts[0];
  const has = (item: string) => choices.get(alone!.store)!.some((c) => c.item === item);
  const goodsTotal = sum(best.parts.map((p) => p.goodsTotal));
  return {
    goodsTotal,
    withDelivery: unknown(best) ? undefined : round2(goodsTotal + add(best.parts.map((p) => p.fee.deliveryPrice!))),
    deliveryUnknown: unknown(best),
    deliveries: best.parts.length,
    stores: Object.fromEntries(best.parts.map(({ store, list, goodsTotal, fee: { withDelivery, ...fee } }) => [store, { goodsTotal, ...fee, items: list.map((c) => c.item), substitutes: notExact(list) }])),
    missing: orNothing(lacks(best)),
    amountsUnknown: orNothing(amountsUnknown),
    singleStore: alone && { store: alone.store, goodsTotal: alone.goodsTotal, ...alone.fee, deliveryUnknown: unknown(single), substitutes: notExact(alone.list), missing: orNothing(lacks(single).filter((item) => !has(item))), onlySubstitute: orNothing(lacks(single).filter(has)) },
  };
}
