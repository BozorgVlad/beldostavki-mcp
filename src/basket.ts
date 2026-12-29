import {
  type Choice, compared, feeFor, lineView, type Match, MATCHES, type Much, problem, sameAmount, type Source, split, totals,
} from "./compare.js";
import { type Failure, failure, NotAttempted, ShopError, Unreachable } from "./errors.js";
import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
import { createPreferences, type Preferences, type Substitute } from "./preferences.js";
import { createMemory, type Memory, type Same, withoutWrong } from "./remembered.js";
import { checkId, errorsOf, orNothing } from "./stores/shared.js";
import type { Delivery, Outcome, Product, Store, StoreName } from "./stores/types.js";
import { searchView } from "./stores/view.js";
import { within } from "./time.js";

export interface StorePick { store: StoreName; id: string; quantity: number; match: Match }
export interface Item {
  name: string;
  picks: StorePick[];
  /** True keeps the substitutes picked here for the next time, false forgets them. */
  approved?: boolean;
  rememberExact?: boolean;
}

const LOOK_THROUGH = 30;
const MAX_CANDIDATES = 3;
/** A slow store stops reading prices here, so that the others still have time to look for what is missing. */
export const PRICING_MS = 30_000;

/** What is known about one store so far. */
interface Side {
  store: StoreName;
  shop: Store;
  note?: string;
  delivery: Delivery | null;
  /** Why there are no terms. */
  deliveryUnknown?: string;
  /** The store blocked us or went silent: it gets no more requests in this call. */
  stopped?: Unreachable;
  lines: Choice[];
  unavailable: { item: string; id: string; name?: string; source?: Source; reason: string }[];
  failed: object[];
  notPicked: NotPicked[];
}
/** Candidates, or why there are none. An empty list means that the store was searched in vain. */
export interface NotPicked { item: string; candidates?: object[]; status?: string; reason?: string }
/** A product that the agent picked in another store, by which the same one is looked for here. */
type Reference = StorePick & { product: Product };
/** An item that has no pick in this store. */
interface Wanted {
  item: string;
  references: Reference[];
  answer: Omit<NotPicked, "item">;
}
/** What to ask a store for in place of a missing pick. `times` is given for a substitute that the user approved. */
interface Lookup { want: Wanted; reference: Reference; times?: number }
interface Remembered { same: Same[]; substitutes: Substitute[] }

const isExact = (pick: StorePick) => pick.match === "exact";
const readPicks = (picks: StorePick[], known: Map<StorePick, Product>): Reference[] =>
  picks.flatMap((pick) => {
    const product = known.get(pick);
    return product ? [{ ...pick, product }] : [];
  });

function check(shops: Map<StoreName, Store>, items: Item[]) {
  const names = new Set<string>();
  for (const { name, picks, approved } of items) {
    if (approved !== undefined && !picks.some(isExact)) {
      throw new ShopError(`"${name}" has approved, but no pick with match exact: the product that the user wanted.`);
    }
    if (names.has(name)) throw new ShopError(`Two items are called "${name}". Give each item its own name.`);
    names.add(name);
    if (new Set(picks.map((p) => p.store)).size < picks.length) {
      throw new ShopError(`"${name}" has two picks in one store. Choose one of them.`);
    }
    for (const { store, id } of picks) {
      const shop = shops.get(store);
      if (!shop) throw new ShopError(`"${name}" has a pick in ${store}, which is not in stores.`);
      checkId(shop, store, id);
    }
  }
}

function place(side: Side, choice: Choice) {
  const { item, product, quantity, source } = choice;
  const reason = problem(product, quantity);
  if (reason) side.unavailable.push({ item, id: product.id, name: product.name, source, reason });
  else side.lines.push(choice);
}

/** A question about `count` items after the prices are known. A failure is an answer for each item and never spoils the prices. */
async function ask<T>(side: Side, count: number, work: () => Promise<Outcome<T>[]>): Promise<Outcome<T>[]> {
  let outcomes: Outcome<T>[];
  try {
    if (side.stopped) throw new NotAttempted();
    outcomes = await work();
  } catch (e) {
    const error = e instanceof ShopError ? e : new ShopError(failure(e).reason);
    outcomes = Array.from({ length: count }, () => ({ error }));
  }
  side.stopped ??= errorsOf(outcomes).find((e) => e instanceof Unreachable);
  // The reason is told once for the store.
  return outcomes.map((o) => ("error" in o && o.error instanceof Unreachable ? { error: new NotAttempted() } : o));
}

/** Prices the picks of one store. `known` collects the products for the other stores. */
async function priced(
  store: StoreName, shop: Store, items: Item[], known: Map<StorePick, Product>, signal: AbortSignal, pricingMs: number,
): Promise<Side> {
  const picked = items.flatMap(({ name, picks, approved }) =>
    picks.filter((p) => p.store === store).map((pick) => ({ item: name, pick, approved })),
  );
  const { products, note } = await shop.products(picked.map(({ pick }) => pick.id), within(pricingMs, signal));
  const errors = errorsOf(products);
  const stopped = errors.find((e) => e instanceof Unreachable);
  // One broken product is not a broken store, but a store that gave nothing before it stopped has failed.
  const lost = stopped ?? errors.find((e) => e instanceof NotAttempted);
  if (lost && errors.length === products.length) throw lost;

  const side: Side = { store, shop, note, stopped, delivery: null, lines: [], unavailable: [], failed: [], notPicked: [] };
  picked.forEach(({ item, pick, approved }, i) => {
    const outcome = products[i]!;
    if ("value" in outcome) {
      known.set(pick, outcome.value);
      place(side, { item, product: outcome.value, quantity: pick.quantity, match: pick.match, approved });
    } else if (outcome.error.http === 404) {
      side.unavailable.push({ item, id: pick.id, reason: outcome.error.message });
    } else {
      side.failed.push({ item, id: pick.id, ...failure(outcome.error) });
    }
  });
  await readDelivery(side, signal);
  return side;
}

async function readDelivery(side: Side, signal: AbortSignal) {
  const [outcome] = await ask(side, 1, async () => [{ value: await side.shop.delivery(signal) }]);
  if (outcome && "value" in outcome) side.delivery = outcome.value;
  if (side.delivery) return;
  side.deliveryUnknown = outcome && "error" in outcome
    ? outcome.error.message
    : "The store gave no delivery terms: there may be no address, or pickup is chosen.";
}

/** Looks for the items that have no pick in this store. */
async function complete(
  side: Side, sides: Side[], items: Item[], known: Map<StorePick, Product>, remembered: Remembered, signal: AbortSignal, search: boolean,
) {
  const { store } = side;
  const sameHere = (r: Reference) => remembered.same.find((same) => same[r.store] === r.id && same[store])?.[store];
  const approvedFor = (r: Reference) => remembered.substitutes.find((s) => s.store === r.store && s.id === r.id && s.take === store);

  let wanted = items
    .filter(({ picks }) => !picks.some((p) => p.store === store))
    .map((item) => wantedFrom(item, known, (r) => approvedFor(r) !== undefined));
  wanted = await takeKnown(side, wanted, "remembered", (r) => ({ id: sameHere(r) }), signal);
  wanted = await takeByBarcode(side, sides, wanted, signal);
  // The same goods come first, so this is only for what the store does not have.
  wanted = await takeKnown(side, wanted, "approved", (r) => ({ id: approvedFor(r)?.takeId, times: approvedFor(r)?.times }), signal);
  if (search) await suggest(side, wanted, signal);
  side.notPicked.push(...wanted.map(({ item, answer }) => ({ item, ...answer })));
}

function wantedFrom({ name, picks }: Item, known: Map<StorePick, Product>, hasApproved: (reference: Reference) => boolean): Wanted {
  const all = readPicks(picks, known).sort((a, b) => MATCHES.indexOf(a.match) - MATCHES.indexOf(b.match));
  // What the user agreed to instead of the wanted product goes before anything found by another substitute.
  const exact = all.filter(isExact);
  return {
    item: name,
    references: exact.some(hasApproved) ? exact : all,
    answer: { reason: all.length ? "No pick." : "Not looked for: the picked product could not be read." },
  };
}

/** Prices the products that `find` names. Returns what is still missing. */
async function takeKnown(
  side: Side, wanted: Wanted[], source: "remembered" | "approved",
  find: (reference: Reference) => { id: string | undefined; times?: number }, signal: AbortSignal,
): Promise<Wanted[]> {
  const { shop } = side;
  const lookups = wanted.flatMap((want) => {
    for (const reference of want.references) {
      const { id, times } = find(reference);
      if (id && shop.isId(id)) return [{ want, reference, id, times }];
    }
    return [];
  });
  if (!lookups.length) return wanted;
  const outcomes = await ask(side, lookups.length, async () => (await shop.products(lookups.map(({ id }) => id), signal)).products);
  return accept(side, wanted, lookups, outcomes, source);
}

async function takeByBarcode(side: Side, sides: Side[], wanted: Wanted[], signal: AbortSignal): Promise<Wanted[]> {
  const { shop } = side;
  if (!shop.byBarcode) return wanted;
  const coded = await withBarcodes(wanted, sides, signal);
  if (!coded.length) return wanted;
  const outcomes = await ask(side, coded.length, () => shop.byBarcode!(coded.map(({ codes }) => codes), signal));
  return accept(side, wanted, coded, outcomes, "barcode");
}

function accept(side: Side, wanted: Wanted[], lookups: Lookup[], outcomes: Outcome<Product | undefined>[], source: Source): Wanted[] {
  const done = new Set<Wanted>();
  lookups.forEach((lookup, i) => {
    const { want } = lookup;
    const outcome = outcomes[i]!;
    if ("error" in outcome) {
      // A remembered product that is no longer sold is simply looked for again.
      if (outcome.error.http !== 404) want.answer = failure(outcome.error);
      return;
    }
    const choice = outcome.value && choiceOf(lookup, outcome.value, source);
    if (!choice) return;
    const { product, quantity } = choice;
    // Two ways may lead to the same product, with different amounts. One that cannot be ordered is told once, and something else is looked for.
    const isSame = (u: { item: string; id: string }) => u.item === want.item && u.id === product.id;
    if (!problem(product, quantity)) {
      side.unavailable = side.unavailable.filter((u) => !isSame(u));
      side.lines.push(choice);
      done.add(want);
    } else if (!side.unavailable.some(isSame)) place(side, choice);
  });
  return wanted.filter((want) => !done.has(want));
}

/** The found product takes over what the agent said about the picked one. Undefined when it is not the same goods after all. */
function choiceOf({ want: { item }, reference, times }: Lookup, product: Product, source: Source): Choice | undefined {
  if (times !== undefined) {
    return { item, product, quantity: Math.max(1, Math.round(reference.quantity * times)), match: "substitute", source };
  }
  // A code may belong to weighed goods, and joined pairs may have brought a wrong product.
  if (product.byWeight !== reference.product.byWeight) return undefined;
  if (source === "remembered" && !mayBeSame(reference.product, product)) return undefined;
  // The same goods in the same packs need the same number of them.
  const quantity = product.byWeight ? sameAmount(product, reference) : reference.quantity;
  return quantity === undefined ? undefined : { item, product, quantity, match: reference.match, source };
}

async function suggest(side: Side, wanted: Wanted[], signal: AbortSignal) {
  const searches = wanted.flatMap((want) => {
    // One with a brand says more, and the exact picks come first.
    const reference = want.references.find((r) => r.product.brand) ?? want.references[0];
    return reference ? [{ want, product: reference.product }] : [];
  });
  if (!searches.length) return;
  const queries = searches.map(({ product }) => queryFor(product));
  const options = { limit: LOOK_THROUGH, page: 1, sort: "relevance" } as const;
  const outcomes = await ask(side, searches.length, async () => {
    const { results, note } = await side.shop.search(queries, options, signal);
    // The login may have been refused only now: then the candidates are those of the default store.
    side.note ??= note;
    return results.map((value) => ({ value }));
  });
  searches.forEach(({ want, product }, i) => {
    const outcome = outcomes[i]!;
    const result = "error" in outcome ? failure(outcome.error) : outcome.value;
    if ("products" in result) {
      const similar = result.products.filter((p) => isCandidate(product, p));
      want.answer = { candidates: closest(product, similar).slice(0, MAX_CANDIDATES).map(searchView) };
    } else {
      want.answer = { status: result.status, reason: result.reason };
    }
  });
}

/** Gippo gives the codes with every product, Green only in the card. */
async function withBarcodes(wanted: Wanted[], sides: Side[], signal: AbortSignal) {
  const coded: { want: Wanted; reference: Reference; codes: string[] }[] = [];
  for (const want of wanted) {
    const reference = want.references.find((r) => r.product.barcodes?.length);
    if (reference) coded.push({ want, reference, codes: reference.product.barcodes! });
  }
  for (const side of sides) {
    const { store, shop } = side;
    if (!shop.barcodes) continue;
    const here = wanted.flatMap((want) => {
      // The codes of weighed goods are the store's own.
      const reference = want.references.find((r) => r.store === store && !r.product.byWeight);
      return reference && !coded.some((c) => c.want === want) ? [{ want, reference }] : [];
    });
    if (!here.length) continue;
    const outcomes = await ask(side, here.length, () => shop.barcodes!(here.map((c) => c.reference.id), signal));
    here.forEach((c, i) => {
      const outcome = outcomes[i]!;
      if ("value" in outcome && outcome.value.length) coded.push({ ...c, codes: outcome.value });
    });
  }
  return coded;
}

/** Only user-confirmed pairs or products sharing a barcode can persist. */
function confirmed(items: Item[], known: Map<StorePick, Product>): Same[] {
  return items.flatMap(({ picks, rememberExact }) => {
    const exact = readPicks(picks.filter(isExact), known);
    const shared = exact[0]?.product.barcodes?.some((code) =>
      code.trim() && exact.every(({ product }) => product.barcodes?.includes(code)));
    if (!rememberExact && !shared) return [];
    const agree = exact.every(({ product: a }) => exact.every(({ product: b }) => a.byWeight === b.byWeight && mayBeSame(a, b)));
    return exact.length > 1 && agree ? [Object.fromEntries(exact.map(({ store, id }) => [store, id])) as Same] : [];
  });
}

/** Pairs of a product with something that the agent now calls another one. */
const denied = (items: Item[]): Same[] =>
  items.flatMap(({ picks }) => {
    const others = picks.filter((p) => !isExact(p));
    return picks.filter(isExact).flatMap((exact) => others.map((other): Same => ({ [exact.store]: exact.id, [other.store]: other.id })));
  });

function substitutesIn({ picks }: Item, known: Map<StorePick, Product>): Substitute[] {
  const substitutes = picks.filter((p) => !isExact(p) && known.has(p));
  return picks.filter(isExact).flatMap(({ store, id, quantity }) =>
    substitutes.map((p) => ({ store, id, take: p.store, takeId: p.id, times: p.quantity / quantity })),
  );
}

/** Keeps or forgets the substitutes of the items where the user has decided. */
function decided(items: Item[], known: Map<StorePick, Product>, saved: Substitute[]): Substitute[] {
  return items.reduce((all, item) => {
    if (item.approved === undefined) return all;
    const fresh = item.approved ? substitutesIn(item, known) : [];
    const kept = all.filter((s) => {
      const isForItem = item.picks.some((p) => isExact(p) && p.store === s.store && p.id === s.id);
      const isReplaced = fresh.some((f) => f.store === s.store && f.id === s.id && f.take === s.take);
      return !isForItem || (item.approved && !isReplaced);
    });
    return [...kept, ...fresh];
  }, saved);
}

function notKept(items: Item[], known: Map<StorePick, Product>): string | undefined {
  const approved = items.filter((i) => i.approved);
  const unread = approved.flatMap(({ name, picks }) =>
    picks.filter((p) => !isExact(p) && !known.has(p)).map((p) => `${name} (${p.store})`),
  );
  const none = approved.filter(({ picks }) => picks.every(isExact)).map((i) => i.name);
  return [
    unread.length ? `Not saved, because these substitutes could not be read: ${unread.join("; ")}.` : "",
    none.length ? `No substitute was picked for: ${none.join("; ")}.` : "",
  ].filter(Boolean).join(" ") || undefined;
}

/** The product that each item was made from: the first exact pick, or else the first one that could be read. */
function wantedOf(items: Item[], known: Map<StorePick, Product>): Map<string, Much> {
  const wanted = new Map<string, Much>();
  for (const { name, picks } of items) {
    // Without the exact one nobody knows what a substitute is compared with.
    const exact = picks.filter(isExact);
    const [first] = readPicks(exact.length ? exact : picks, known);
    if (first) wanted.set(name, first);
  }
  return wanted;
}

interface Options { memory?: Memory; preferences?: Preferences; pricingMs?: number; find?: boolean }

function sideView({ lines, delivery, ...side }: Side, wanted: Map<string, Much>) {
  const sums = totals(lines);
  return {
    status: "ok",
    note: side.note,
    stopped: side.stopped?.message,
    // Zero would look like a price.
    ...(lines.length ? { ...sums, ...feeFor(sums.goodsTotal, delivery) } : {}),
    delivery,
    deliveryUnknown: side.deliveryUnknown,
    lines: lines.map((c) => lineView(c, wanted.get(c.item))),
    notPicked: orNothing(side.notPicked),
    unavailable: orNothing(side.unavailable),
    failed: orNothing(side.failed),
  };
}

function saveSubstitutes(items: Item[], known: Map<StorePick, Product>, preferences: Preferences): string | undefined {
  if (items.every((i) => i.approved === undefined)) return undefined;
  try {
    preferences.change((saved) => ({ ...saved, substitutes: decided(items, known, saved.substitutes) }));
    return notKept(items, known);
  } catch (e) {
    console.error("Could not save the substitutes", e);
    return `What the user decided about substitutes could not be saved: ${e instanceof Error ? e.message : e}`;
  }
}

/** Numbers only: which store is better is for the agent and the user to say. */
export async function compareBasket(
  shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal,
  { memory = createMemory(), preferences = createPreferences(), pricingMs = PRICING_MS, find = true }: Options = {},
) {
  check(shops, items);
  const known = new Map<StorePick, Product>();
  const answers = await Promise.all(
    [...shops].map(async ([store, shop]): Promise<[StoreName, Side | Failure]> => {
      try {
        return [store, await priced(store, shop.forOneComparison?.() ?? shop, items, known, signal, pricingMs)];
      } catch (e) {
        return [store, failure(e)];
      }
    }),
  );
  const sides = answers.flatMap(([, side]) => ("lines" in side ? [side] : []));

  // What the user decides in this call already counts in it.
  const wrong = denied(items);
  const remembered = { same: withoutWrong(memory.read(), wrong), substitutes: decided(items, known, preferences.read().substitutes) };
  await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal, find)));
  memory.change(confirmed(items, known), wrong);
  const notSaved = saveSubstitutes(items, known, preferences);

  const names = items.map((i) => i.name);
  const wanted = wantedOf(items, known);
  const terms = new Map(sides.map((s) => [s.store, s.delivery]));
  // A store where nothing was picked or found would leave nothing in common.
  const choices = new Map(sides.filter((s) => s.lines.length).map((s) => [s.store, s.lines]));
  return {
    stores: Object.fromEntries(answers.map(([store, side]) => [store, "lines" in side ? sideView(side, wanted) : side])),
    ...(choices.size > 1 ? { compared: compared(names, choices, wanted), split: split(names, choices, terms, wanted) } : {}),
    notSaved,
  };
}
