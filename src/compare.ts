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
const exactCost = ({ product: p, quantity }: Choice, price = p.price!, packKg = p.packKg!) =>
  price * (p.byWeight ? packKg : 1) * quantity;
const cost = (...args: Parameters<typeof exactCost>) => round2(exactCost(...args));
const add = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
export const sum = (numbers: number[]) => round2(add(numbers));

export type Much = Pick<Choice, "product" | "quantity">;
export function amountOf({ product, quantity }: Much): Content | undefined {
  const one = product.byWeight ? weighedPack(product) : contentOf(product);
  return one && { unit: one.unit, amount: one.amount * quantity };
}
const weighedPack = ({ packKg }: Product): Content | undefined => (packKg ? { amount: packKg * 1000, unit: "g" } : undefined);
function amountText({ amount, unit }: Content): string {
  if (unit === "pc") return `${amount} pcs`;
  return `${round3(amount / 1000)} ${unit === "g" ? "kg" : "l"}`;
}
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

function differences(c: Choice, wanted: Much) {
  const times = timesTo(c, wanted);
  const otherAmount = times !== undefined && Math.abs(times - 1) > 0.01;
  const percent = parsePercent(c.product.name);
  const wantedPercent = parsePercent(wanted.product.name);
  const otherPercent = percent !== undefined && wantedPercent !== undefined && percent !== wantedPercent;
  // Stores may name one brand in two ways: the agent has seen that in its own picks, but not in a remembered pair.
  const otherBrand = (c.match !== "exact" || c.source === "remembered") && isOtherBrand(wanted.product, c.product);
  const found = [
    otherAmount && `${amountText(amountOf(c)!)}, wanted ${amountText(amountOf(wanted)!)}`,
    otherPercent && `${percent}%, wanted ${wantedPercent}%`,
    otherBrand && `brand ${c.product.brand}, wanted ${wanted.product.brand}`,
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
  const hasUsual = price !== undefined || freeFrom !== undefined || minOrder !== undefined;
  const missing = lacks(hasUsual ? minOrder : express?.minOrder);
  const byUsual = hasUsual && !missing;
  const fee = freeFrom !== undefined && goods >= freeFrom ? 0 : price;
  const usualPrice = byUsual ? fee : undefined;
  // Too little for the usual delivery, or there is none now.
  const byExpress = !byUsual && express?.price !== undefined && !lacks(express.minOrder);
  const deliveryPrice = byExpress ? express.price : usualPrice;
  return {
    deliveryPrice,
    express: byExpress ? true : undefined,
    belowMinOrder: missing || undefined,
    // Some slots ask for more than the cheapest one does.
    someSlotsNeed: (byUsual && lacks(minOrder?.slice(-1))) || undefined,
    toFreeDelivery: usualPrice && freeFrom !== undefined ? round2(freeFrom - goods) : undefined,
    withDelivery: deliveryPrice === undefined ? undefined : round2(goods + deliveryPrice),
  };
}

const isExact = (c: Choice) => c.match === "exact";
const notExact = (list: Choice[]) => orNothing(list.filter((c) => !isExact(c)).map((c) => c.item));
/** Found or picked, the user has agreed to it, amount included. */
const agreed = (c: Choice) => c.source === "approved" || Boolean(c.approved);
/** In whole kopecks: nobody pays less than one. */
const differ = (a: number, b: number) => round2(a) - round2(b);

const groups = <T>(all: T[]): T[][] => all.reduce<T[][]>((sets, one) => [...sets, ...sets.map((set) => [...set, one])], [[]]);

/**
 * Two stores, or all three, over the items that each of them has: first only the same goods, then with substitutes.
 * Sums are recounted to the wanted amount, so that a smaller pack does not look cheaper.
 */
export function compared(items: string[], choices: Choices, wanted: Map<string, Much>) {
  return groups([...choices.keys()]).filter((stores) => stores.length > 1).flatMap((stores) => {
    const shared = items
      .map((item) => stores.map((store) => choices.get(store)!.find((c) => c.item === item)))
      .filter((found) => found.every((c) => c !== undefined));
    const same = shared.filter((found) => found.every(isExact));
    return [
      ...(same.length ? [comparedRow("same", stores, same, wanted)] : []),
      ...(shared.length > same.length ? [comparedRow("with substitutes", stores, shared, wanted)] : []),
    ];
  });
}

/** `shared` has for each item its choices in the order of `stores`. */
function comparedRow(goods: string, stores: StoreName[], shared: Choice[][], wanted: Map<string, Much>) {
  const amountsUnknown: string[] = [];
  const costs = shared.map((found) => {
    const times = found.map((c) => timesTo(c, wanted.get(c.item) ?? found[0]!));
    // All or none, or the sums would be for different amounts.
    const comparable = times.every((t) => t !== undefined);
    if (!comparable) amountsUnknown.push(found[0]!.item);
    return found.map((c, i) => exactCost(c) * (comparable ? times[i]! : 1));
  });
  const sums = stores.map((store, i) => [store, sum(costs.map((ofItem) => ofItem[i]!))]);
  return {
    stores: stores.join(", "),
    goods,
    items: shared.length,
    ...Object.fromEntries(sums),
    amountsUnknown: orNothing(amountsUnknown)?.join("; "),
  };
}

/** One way to get an item. `price` is not rounded, and recounted to the wanted amount where that is possible. */
interface Offer { store: StoreName; choice: Choice; price: number }
interface Market {
  stores: StoreName[];
  terms: Terms;
  pools: Offer[][];
}
interface Plan {
  /** One offer for each item. In a plan that lacks nothing they go in the order of `pools`. */
  taken: Offer[];
  parts: { store: StoreName; list: Choice[]; goodsTotal: number; fee: ReturnType<typeof feeFor> }[];
  /** How many stores would not take so small an order. */
  refused: number;
  /** With the known delivery prices. */
  price: number;
}

function offersFor(item: string, choices: Choices, wanted: Much | undefined) {
  const all = [...choices].flatMap(([store, list]) => list.filter((c) => c.item === item).map((choice) => ({ store, choice })));
  const real = all.filter(({ choice }) => isExact(choice) || agreed(choice));
  const pool = real.length ? real : all;
  // Packs differ between stores, so the smaller one must not win.
  const times = pool.map(({ choice }) => timesTo(choice, wanted ?? pool[0]!.choice));
  // An amount that the user agreed to stands for the wanted one, even if its size is unknown.
  const comparable = pool.every(({ choice }, i) => times[i] !== undefined || (wanted && agreed(choice)));
  const offers = pool.map(({ store, choice }, i): Offer => ({ store, choice, price: exactCost(choice) * ((comparable && times[i]) || 1) }));
  return { item, offers, amountsUnknown: !comparable && pool.length > 1 };
}

function planOf({ stores, terms }: Market, taken: Offer[]): Plan {
  const parts = stores.flatMap((store) => {
    const list = taken.filter((offer) => offer.store === store).map((offer) => offer.choice);
    if (!list.length) return [];
    const { goodsTotal } = totals(list);
    return [{ store, list, goodsTotal, fee: feeFor(goodsTotal, terms.get(store)) }];
  });
  return {
    taken,
    parts,
    refused: parts.filter(({ fee }) => fee.belowMinOrder && fee.deliveryPrice === undefined).length,
    price: add(taken.map((offer) => offer.price)) + add(parts.map(({ fee }) => fee.deliveryPrice ?? 0)),
  };
}

const cheaperOffer = (a: Offer, b: Offer) => differ(a.price, b.price) || Number(!isExact(a.choice)) - Number(!isExact(b.choice));
function cheapestIn(stores: StoreName[], market: Market): Plan {
  const taken = market.pools.flatMap((pool) => pool.filter((offer) => stores.includes(offer.store)).toSorted(cheaperOffer).slice(0, 1));
  return planOf(market, taken);
}

const deliveryUnknown = (plan: Plan) => plan.parts.filter(({ fee }) => fee.deliveryPrice === undefined).map(({ store }) => store);
const substitutes = (plan: Plan) => plan.taken.filter((offer) => !isExact(offer.choice)).length;
const byPrice = (a: Plan, b: Plan) =>
  a.refused - b.refused ||
  deliveryUnknown(a).length - deliveryUnknown(b).length ||
  differ(a.price, b.price) ||
  a.parts.length - b.parts.length ||
  substitutes(a) - substitutes(b) ||
  a.price - b.price;

const hasItem = (plan: Plan, item: string) => plan.taken.some((offer) => offer.choice.item === item);

/** Sums that differ by less are equal: adding prices is not exact in floating point. */
const TINY = 1e-9;
/** The plan with enough goods moved to a store to reach this sum there, those that cost the least more first. */
function filledUpTo(level: number, store: StoreName, { taken }: Plan, market: Market): Plan | undefined {
  const moves = taken
    .flatMap((from, i) =>
      market.pools[i]!
        .filter((to) => to.store === store && from.store !== store)
        .map((to) => ({ i, to, goods: cost(to.choice), extra: to.price - from.price })),
    )
    .sort((a, b) => a.extra / a.goods - b.extra / b.goods);

  let need = level - add(taken.filter((offer) => offer.store === store).map((offer) => cost(offer.choice)));
  const enough: typeof moves = [];
  for (const move of moves) {
    if (need <= TINY) break;
    need -= move.goods;
    enough.push(move);
  }
  if (need > TINY) return undefined;

  // The last one may have made some of the others needless.
  const kept: typeof moves = [];
  for (const move of enough.toSorted((a, b) => b.extra - a.extra)) {
    if (move.extra > 0 && need + move.goods < TINY) need += move.goods;
    else kept.push(move);
  }
  return planOf(market, taken.map((offer, i) => kept.find((move) => move.i === i)?.to ?? offer));
}

/** Moves goods between the stores while that saves more on the delivery than they cost more. */
function improved(plan: Plan, market: Market): Plan {
  const oneMoved = plan.taken.flatMap((from, i) =>
    market.pools[i]!.filter((to) => to !== from).map((to) => planOf(market, plan.taken.with(i, to))),
  );
  const filled = [...market.terms].flatMap(([store, terms]) => {
    const levels = [terms?.freeFrom, terms?.minOrder?.[0], terms?.express?.minOrder?.[0]];
    return levels.flatMap((level) => (level && filledUpTo(level, store, plan, market)) || []);
  });
  const [next] = [...oneMoved, ...filled].sort(byPrice);
  return next && byPrice(next, plan) < 0 ? improved(next, market) : plan;
}

/** Cheaper even if what it lacks cost as much as in the best plan. Perhaps not with its delivery, when that is unknown. */
function beats(plan: Plan, best: Plan): boolean {
  const lacking = best.taken.filter((offer) => !hasItem(plan, offer.choice.item));
  return plan.refused <= best.refused && differ(plan.price + add(lacking.map((offer) => offer.price)), best.price) < 0;
}

/** The store with the most items, if buying in it alone is worth telling next to the best plan. */
function singleStorePlan(best: Plan, market: Market): Plan | undefined {
  return market.stores
    .map((store) => cheapestIn([store], market))
    .filter((plan) => plan.taken.length && (best.parts.length > 1 || beats(plan, best)))
    .sort((a, b) => b.taken.length - a.taken.length || byPrice(a, b))[0];
}

function singleStoreView(plan: Plan, items: string[], choices: Choices) {
  const { store, list, goodsTotal, fee } = plan.parts[0]!;
  const lacking = items.filter((item) => !hasItem(plan, item));
  const isSold = (item: string) => choices.get(store)!.some((c) => c.item === item);
  return {
    store,
    goodsTotal,
    ...fee,
    deliveryUnknown: orNothing(deliveryUnknown(plan)),
    substitutes: notExact(list),
    missing: orNothing(lacking.filter((item) => !isSold(item))),
    onlySubstitute: orNothing(lacking.filter(isSold)),
  };
}

/** Keep the heuristic on ties. Bound the work even for a list of 50 products. */
function refine(market: Market, best: Plan): Plan {
  const count = market.pools.reduce((n, pool) => n * pool.length, 1);
  if (count > 8192) return best;
  const taken: Offer[] = [];
  function visit(index: number) {
    if (index === market.pools.length) {
      const plan = planOf(market, taken);
      if (byPrice(plan, best) < 0) best = { ...plan, taken: taken.slice() };
      return;
    }
    for (const offer of market.pools[index]!) {
      taken[index] = offer;
      visit(index + 1);
    }
  }
  visit(0);
  return best;
}

/**
 * The cheapest way to buy the list, delivery and minimum orders included. Card prices are left out.
 * A store whose delivery price is unknown cannot be compared by price, so as few of them as possible are used.
 * ponytail: goods are moved to reach a free delivery or a minimum order one store at a time, which can miss a slightly cheaper way.
 */
export function split(items: string[], choices: Choices, terms: Terms = new Map(), wanted: Map<string, Much> = new Map()) {
  const found = items.map((item) => offersFor(item, choices, wanted.get(item)));
  const market: Market = { stores: [...choices.keys()], terms, pools: found.map(({ offers }) => offers).filter((pool) => pool.length) };

  // A plan has to have all that can be bought at all, and all the stores together do.
  const initial = groups(market.stores)
    .map((stores) => cheapestIn(stores, market))
    .filter((plan) => plan.taken.length === market.pools.length)
    .map((plan) => improved(plan, market))
    .sort(byPrice)[0]!;
  const best = refine(market, initial);
  const single = singleStorePlan(best, market);

  const goodsTotal = sum(best.parts.map((part) => part.goodsTotal));
  const unknown = orNothing(deliveryUnknown(best));
  const storeViews = best.parts.map(({ store, list, goodsTotal, fee: { withDelivery, ...fee } }) => [
    store,
    { goodsTotal, ...fee, items: list.map((c) => c.item), substitutes: notExact(list) },
  ]);
  return {
    goodsTotal,
    withDelivery: unknown ? undefined : round2(goodsTotal + add(best.parts.map(({ fee }) => fee.deliveryPrice!))),
    deliveryUnknown: unknown,
    deliveries: best.parts.length,
    stores: Object.fromEntries(storeViews),
    missing: orNothing(items.filter((item) => !hasItem(best, item))),
    amountsUnknown: orNothing(found.filter((one) => one.amountsUnknown).map((one) => one.item)),
    singleStore: single && singleStoreView(single, items, choices),
  };
}
