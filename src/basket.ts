import { type Choice, compared, feeFor, lineView, type Match, MATCHES, type Much, problem, sameAmount, type Source, split, totals } from "./compare.js";
import { type Failure, failure, NotAttempted, ShopError, Unreachable } from "./errors.js";
import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
import { createPreferences, type Preferences, type Substitute } from "./preferences.js";
import { apart, createMemory, type Memory, type Same } from "./remembered.js";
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
}

/** The most search results looked through for the same product. */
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
interface Wanted { item: string; references: Reference[] }
interface Remembered { same: Same[]; substitutes: Substitute[] }

function check(shops: Map<StoreName, Store>, items: Item[]) {
  const names = new Set<string>();
  for (const { name, picks, approved } of items) {
    if (approved !== undefined && !picks.some((p) => p.match === "exact")) throw new ShopError(`"${name}" has approved, but no pick with match exact: the product that the user wanted.`);
    if (names.has(name)) throw new ShopError(`Two items are called "${name}". Give each item its own name.`);
    names.add(name);
    if (new Set(picks.map((p) => p.store)).size < picks.length) throw new ShopError(`"${name}" has two picks in one store. Choose one of them.`);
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
async function priced(store: StoreName, shop: Store, items: Item[], known: Map<StorePick, Product>, signal: AbortSignal, pricingMs: number): Promise<Side> {
  const picks = items.flatMap(({ name, picks, approved }) => picks.filter((p) => p.store === store).map((pick) => ({ item: name, pick, approved })));
  const { products, note } = await shop.products(picks.map(({ pick }) => pick.id), within(pricingMs, signal));
  const errors = errorsOf(products);
  const stopped = errors.find((e) => e instanceof Unreachable);
  // One broken product is not a broken store, but a store that gave nothing before it stopped has failed.
  const lost = stopped ?? errors.find((e) => e instanceof NotAttempted);
  if (lost && errors.length === products.length) throw lost;
  const side: Side = { store, shop, note, stopped, delivery: null, lines: [], unavailable: [], failed: [], notPicked: [] };
  picks.forEach(({ item, pick, approved }, i) => {
    const outcome = products[i]!;
    if ("value" in outcome) {
      known.set(pick, outcome.value);
      place(side, { item, product: outcome.value, quantity: pick.quantity, match: pick.match, approved });
    } else if (outcome.error.http === 404) side.unavailable.push({ item, id: pick.id, reason: outcome.error.message });
    else side.failed.push({ item, id: pick.id, ...failure(outcome.error) });
  });
  const [delivery] = await ask(side, 1, async () => [{ value: await shop.delivery(signal) }]);
  if (delivery && "value" in delivery) side.delivery = delivery.value;
  if (!side.delivery) side.deliveryUnknown = delivery && "error" in delivery ? delivery.error.message : "The store gave no delivery terms: there may be no address, or pickup is chosen.";
  return side;
}

/** Looks for the items that have no pick in this store. */
async function complete(side: Side, sides: Side[], items: Item[], known: Map<StorePick, Product>, remembered: Remembered, signal: AbortSignal, search: boolean) {
  const { store, shop } = side;
  const approvedFor = (r: Reference) => remembered.substitutes.find((s) => s.store === r.store && s.id === r.id && s.take === store);
  /** Why an item is still missing, or what is similar to it. */
  const answers = new Map<Wanted, Omit<NotPicked, "item">>();
  let wanted = items
    .filter(({ picks }) => !picks.some((p) => p.store === store))
    .map(({ name, picks }): Wanted => {
      const references = picks.flatMap((pick) => (known.has(pick) ? [{ ...pick, product: known.get(pick)! }] : [])).sort((a, b) => MATCHES.indexOf(a.match) - MATCHES.indexOf(b.match));
      // What the user agreed to instead of the wanted product goes before anything found by another substitute.
      const exact = references.filter((r) => r.match === "exact");
      const want = { item: name, references: exact.some((r) => approvedFor(r)) ? exact : references };
      answers.set(want, { reason: references.length ? "No pick." : "Not looked for: the picked product could not be read." });
      return want;
    });

  /** The found product takes over what the agent said about the picked one. */
  const accept = (found: { want: Wanted; reference: Reference; times?: number }[], outcomes: Outcome<Product | undefined>[], source: Source) => {
    const done = new Set<Wanted>();
    found.forEach(({ want, reference, times }, i) => {
      const { match, product: picked } = reference;
      const outcome = outcomes[i]!;
      if ("error" in outcome) {
        // A remembered product that is no longer sold is simply looked for again.
        if (outcome.error.http !== 404) answers.set(want, failure(outcome.error));
        return;
      }
      const product = outcome.value;
      if (!product) return;
      const approved = times !== undefined;
      // A code may belong to weighed goods, and joined pairs may have brought a wrong product.
      if (!approved && (product.byWeight !== picked.byWeight || (source === "remembered" && !mayBeSame(picked, product)))) return;
      // The same goods in the same packs need the same number of them.
      const quantity = approved ? Math.max(1, Math.round(reference.quantity * times)) : product.byWeight ? sameAmount(product, reference) : reference.quantity;
      if (quantity === undefined) return;
      const choice: Choice = { item: want.item, product, quantity, match: approved ? "substitute" : match, source };
      // Two ways may lead to the same product. One that cannot be ordered is told, and something else is looked for.
      if (!side.unavailable.some((u) => u.item === want.item && u.id === product.id)) place(side, choice);
      if (!problem(product, quantity)) done.add(want);
    });
    wanted = wanted.filter((w) => !done.has(w));
  };

  /** Prices the products that are known to go with the wanted ones. */
  const fromMemory = async (source: "remembered" | "approved", find: (reference: Reference) => { id: string | undefined; times?: number } | undefined) => {
    const found = wanted.flatMap((want) => {
      for (const reference of want.references) {
        const { id, times } = find(reference) ?? {};
        if (id && shop.isId(id)) return [{ want, reference, id, times }];
      }
      return [];
    });
    if (found.length) accept(found, await ask(side, found.length, async () => (await shop.products(found.map((p) => p.id), signal)).products), source);
  };
  await fromMemory("remembered", (r) => ({ id: remembered.same.find((same) => same[r.store] === r.id && same[store])?.[store] }));

  if (shop.byBarcode) {
    const coded = await withBarcodes(wanted, sides, signal);
    if (coded.length) accept(coded, await ask(side, coded.length, () => shop.byBarcode!(coded.map((c) => c.codes), signal)), "barcode");
  }

  // The same goods come first, so this is only for what the store does not have.
  await fromMemory("approved", (r) => {
    const s = approvedFor(r);
    return s && { id: s.takeId, times: s.times };
  });

  const searches = wanted.flatMap((want) => {
    // One with a brand says more, and the exact picks come first.
    const reference = want.references.find((r) => r.product.brand) ?? want.references[0];
    return reference ? [{ want, product: reference.product, query: queryFor(reference.product) }] : [];
  });
  if (search && searches.length) {
    const options = { limit: LOOK_THROUGH, page: 1, sort: "relevance" } as const;
    const outcomes = await ask(side, searches.length, async () => (await shop.search(searches.map((x) => x.query), options, signal)).results.map((value) => ({ value })));
    searches.forEach(({ want, product }, i) => {
      const outcome = outcomes[i]!;
      const result = "error" in outcome ? failure(outcome.error) : outcome.value;
      // An empty list means that the store was searched and has nothing similar.
      if ("products" in result) answers.set(want, { candidates: closest(product, result.products.filter((p) => isCandidate(product, p))).slice(0, MAX_CANDIDATES).map(searchView) });
      else answers.set(want, { status: result.status, reason: result.reason });
    });
  }
  side.notPicked.push(...wanted.map((want) => ({ item: want.item, ...answers.get(want) })));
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

/** Products that the agent called exact in two or more stores, unless their sizes say otherwise. */
function confirmed(items: Item[], known: Map<StorePick, Product>): Same[] {
  return items.flatMap(({ picks }) => {
    const exact = picks.flatMap((pick) => (pick.match === "exact" && known.has(pick) ? [{ pick, product: known.get(pick)! }] : []));
    const sound = exact.length > 1 && exact.every((a) => exact.every((b) => a.product.byWeight === b.product.byWeight && mayBeSame(a.product, b.product)));
    return sound ? [Object.fromEntries(exact.map(({ pick }) => [pick.store, pick.id])) as Same] : [];
  });
}

/** Pairs of a product with something that the agent now calls another one. */
const denied = (items: Item[]): Same[] =>
  items.flatMap(({ picks }) => picks.filter((p) => p.match === "exact").flatMap((a) => picks.filter((p) => p.match !== "exact").map((b): Same => ({ [a.store]: a.id, [b.store]: b.id }))));

const canApprove = (p: StorePick, known: Map<StorePick, Product>) => p.match !== "exact" && known.has(p);
/** Keeps or forgets the substitutes of the items where the user has decided. */
function decided(items: Item[], known: Map<StorePick, Product>, saved: Substitute[]): Substitute[] {
  return items.reduce((all, { picks, approved }) => {
    if (approved === undefined) return all;
    const wanted = picks.filter((p) => p.match === "exact");
    const fresh = !approved ? [] : wanted.flatMap(({ store, id, quantity }) => picks.flatMap((p) => (canApprove(p, known) ? [{ store, id, take: p.store, takeId: p.id, times: p.quantity / quantity }] : [])));
    return [...all.filter((s) => !wanted.some((w) => w.store === s.store && w.id === s.id) || (approved && !fresh.some((f) => f.store === s.store && f.id === s.id && f.take === s.take))), ...fresh];
  }, saved);
}

/** Approved items of which something is not kept. */
function notKept(items: Item[], known: Map<StorePick, Product>): string | undefined {
  const approved = items.filter((i) => i.approved);
  const unread = approved.flatMap(({ name, picks }) => picks.filter((p) => p.match !== "exact" && !known.has(p)).map((p) => `${name} (${p.store})`));
  const none = approved.filter(({ picks }) => picks.every((p) => p.match === "exact")).map((i) => i.name);
  return [
    unread.length ? `Not saved, because these substitutes could not be read: ${unread.join("; ")}.` : "",
    none.length ? `No substitute was picked for: ${none.join("; ")}.` : "",
  ].filter(Boolean).join(" ") || undefined;
}

/** The product that each item was made from: the first exact pick, or else the first one that could be read. */
const wantedOf = (items: Item[], known: Map<StorePick, Product>) =>
  new Map(items.flatMap(({ name, picks }): [string, Much][] => {
    // Without the exact one nobody knows what a substitute is compared with.
    const exact = picks.filter((p) => p.match === "exact");
    const pick = (exact.length ? exact : picks).find((p) => known.has(p));
    return pick ? [[name, { product: known.get(pick)!, quantity: pick.quantity }]] : [];
  }));

interface Options { memory?: Memory; preferences?: Preferences; pricingMs?: number; find?: boolean }

const pay = ({ lines, delivery }: Side) => {
  const sums = totals(lines);
  return { ...sums, ...feeFor(sums.goodsTotal, delivery) };
};

/** Numbers only: which store is better is for the agent and the user to say. */
export async function compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, { memory = createMemory(), preferences = createPreferences(), pricingMs = PRICING_MS, find = true }: Options = {}) {
  check(shops, items);
  const known = new Map<StorePick, Product>();
  const answers = await Promise.all(
    [...shops].map(async ([store, shop]): Promise<[StoreName, Side | Failure]> => {
      try {
        return [store, await priced(store, shop, items, known, signal, pricingMs)];
      } catch (e) {
        return [store, failure(e)];
      }
    }),
  );
  const sides = answers.flatMap(([, side]) => ("lines" in side ? [side] : []));
  // What the user decides in this call already counts in it.
  const wrong = denied(items);
  const remembered = { same: apart(memory.read(), wrong), substitutes: decided(items, known, preferences.read().substitutes) };
  await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal, find)));
  memory.change(confirmed(items, known), wrong);
  let notSaved = notKept(items, known);
  if (items.some((i) => i.approved !== undefined)) {
    try {
      preferences.change((saved) => ({ ...saved, substitutes: decided(items, known, saved.substitutes) }));
    } catch (e) {
      console.error("Could not save the substitutes", e);
      notSaved = `What the user decided about substitutes could not be saved: ${e instanceof Error ? e.message : e}`;
    }
  }

  const names = items.map((i) => i.name);
  // A store where nothing was picked or found would leave nothing in common.
  const wanted = wantedOf(items, known);
  const terms = new Map(sides.map((s) => [s.store, s.delivery]));
  const choices = new Map(sides.flatMap((s) => (s.lines.length ? [[s.store, s.lines] as const] : [])));
  return {
    stores: Object.fromEntries(
      answers.map(([store, side]) => [
        store,
        "lines" in side
          ? {
              status: "ok",
              note: side.note,
              stopped: side.stopped?.message,
              // Zero would look like a price.
              ...(side.lines.length ? pay(side) : {}),
              delivery: side.delivery,
              deliveryUnknown: side.deliveryUnknown,
              lines: side.lines.map((c) => lineView(c, wanted.get(c.item))),
              notPicked: orNothing(side.notPicked),
              unavailable: orNothing(side.unavailable),
              failed: orNothing(side.failed),
            }
          : side,
      ]),
    ),
    ...(choices.size > 1 ? { compared: compared(names, choices, wanted), split: split(names, choices, terms, wanted) } : {}),
    notSaved,
  };
}
