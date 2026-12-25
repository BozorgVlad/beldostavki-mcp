import { type Choice, common, lineView, type Match, MATCHES, problem, split, totals } from "./compare.js";
import { type Failure, failure, NotAttempted, ShopError, Unreachable } from "./errors.js";
import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
import { createMemory, type Memory, type Same } from "./remembered.js";
import type { Outcome, Product, Store, StoreName } from "./stores/types.js";
import { searchView } from "./stores/view.js";
import { within } from "./time.js";

export interface StorePick { store: StoreName; id: string; quantity: number; match: Match }
export interface Item { name: string; picks: StorePick[] }

/** The most search results looked through for the same product. */
const LOOK_THROUGH = 30;
const MAX_CANDIDATES = 3;
/** A slow store stops reading prices here, so that the others still have time to look for what is missing. */
export const PRICING_MS = 30_000;

/** What is known about one store so far. */
interface Side {
  store: StoreName;
  shop: Store;
  note?: string | undefined;
  delivery: object | null;
  /** The store blocked us or went silent: it gets no more requests in this call. */
  stopped?: Unreachable | undefined;
  lines: Choice[];
  unavailable: object[];
  failed: object[];
  notPicked: NotPicked[];
}
/** Candidates, or why there are none. An empty list means that the store was searched in vain. */
export interface NotPicked { item: string; candidates?: object[]; status?: string; reason?: string }
/** A product that the agent picked in another store, by which the same one is looked for here. */
type Reference = StorePick & { product: Product };
interface Wanted { item: string; references: Reference[] }

function check(shops: Map<StoreName, Store>, items: Item[]) {
  const names = new Set<string>();
  for (const { name, picks } of items) {
    if (names.has(name)) throw new ShopError(`Two items are called "${name}". Give each item its own name.`);
    names.add(name);
    if (new Set(picks.map((p) => p.store)).size < picks.length) throw new ShopError(`"${name}" has two picks in one store. Choose one of them.`);
    for (const { store, id } of picks) {
      const shop = shops.get(store);
      if (!shop) throw new ShopError(`"${name}" has a pick in ${store}, which is not in stores.`);
      if (!shop.isId(id)) throw new ShopError(`"${id}" is not an id of ${store}. Take the id from search_products of the same store.`);
    }
  }
}

function place(side: Side, choice: Choice) {
  const { item, product, quantity, source } = choice;
  const reason = problem(product, quantity);
  if (reason) side.unavailable.push({ item, id: product.id, name: product.name, source, reason });
  else side.lines.push(choice);
}

const errorsOf = (outcomes: Outcome<unknown>[]) => outcomes.flatMap((o) => ("error" in o ? [o.error] : []));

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
  const picks = items.flatMap(({ name, picks }) => picks.filter((p) => p.store === store).map((pick) => ({ item: name, pick })));
  const { products, note } = await shop.products(picks.map(({ pick }) => pick.id), within(pricingMs, signal));
  const errors = errorsOf(products);
  const stopped = errors.find((e) => e instanceof Unreachable);
  // One broken product is not a broken store, but a store that gave nothing before it stopped has failed.
  const lost = stopped ?? errors.find((e) => e instanceof NotAttempted);
  if (lost && errors.length === products.length) throw lost;
  const side: Side = { store, shop, note, stopped, delivery: null, lines: [], unavailable: [], failed: [], notPicked: [] };
  picks.forEach(({ item, pick }, i) => {
    const outcome = products[i]!;
    if ("value" in outcome) {
      known.set(pick, outcome.value);
      place(side, { item, product: outcome.value, quantity: pick.quantity, match: pick.match });
    } else if (outcome.error.http === 404) side.unavailable.push({ item, id: pick.id, reason: outcome.error.message });
    else side.failed.push({ item, id: pick.id, ...failure(outcome.error) });
  });
  const [delivery] = await ask(side, 1, async () => [{ value: await shop.delivery(signal) }]);
  if (delivery && "value" in delivery) side.delivery = delivery.value;
  return side;
}

/** Looks for the items that have no pick in this store. */
async function complete(side: Side, sides: Side[], items: Item[], known: Map<StorePick, Product>, remembered: Same[], signal: AbortSignal, search: boolean) {
  const { store, shop } = side;
  /** Why an item is still missing, or what is similar to it. */
  const answers = new Map<Wanted, Omit<NotPicked, "item">>();
  let wanted = items
    .filter(({ picks }) => !picks.some((p) => p.store === store))
    .map(({ name, picks }): Wanted => {
      const read = picks.flatMap((pick) => (known.has(pick) ? [{ ...pick, product: known.get(pick)! }] : []));
      // Weighed goods have no brand, and their packs differ: the agent picks them.
      const references = read.filter((r) => !r.product.byWeight).sort((a, b) => MATCHES.indexOf(a.match) - MATCHES.indexOf(b.match));
      const want = { item: name, references };
      const why = read.length ? "goods sold by weight need your own pick" : "the picked product could not be read";
      answers.set(want, { reason: references.length ? "No pick." : `Not looked for: ${why}.` });
      return want;
    });

  /** The found product takes over what the agent said about the picked one. */
  const accept = (found: { want: Wanted; reference: Reference }[], outcomes: Outcome<Product | undefined>[], source: "remembered" | "barcode") => {
    const done = new Set<Wanted>();
    found.forEach(({ want, reference: { quantity, match, product: picked } }, i) => {
      const outcome = outcomes[i]!;
      if ("error" in outcome) {
        // A remembered product that is no longer sold is simply looked for again.
        if (outcome.error.http !== 404) answers.set(want, failure(outcome.error));
        return;
      }
      const product = outcome.value;
      // Pieces and packs cannot be counted alike, and joined pairs may have brought a wrong product.
      if (!product || product.byWeight || (source === "remembered" && !mayBeSame(picked, product))) return;
      place(side, { item: want.item, product, quantity, match, source });
      done.add(want);
    });
    wanted = wanted.filter((w) => !done.has(w));
  };

  const pairs = wanted.flatMap((want) => {
    for (const reference of want.references) {
      const id = remembered.find((same) => same[reference.store] === reference.id)?.[store];
      if (id && shop.isId(id)) return [{ want, reference, id }];
    }
    return [];
  });
  if (pairs.length) accept(pairs, await ask(side, pairs.length, async () => (await shop.products(pairs.map((p) => p.id), signal)).products), "remembered");

  if (shop.byBarcode) {
    const coded = await withBarcodes(wanted, sides, signal);
    if (coded.length) accept(coded, await ask(side, coded.length, () => shop.byBarcode!(coded.map((c) => c.codes), signal)), "barcode");
  }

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
      const reference = want.references.find((r) => r.store === store);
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
    const sound = exact.length > 1 && exact.every((a) => !a.product.byWeight && exact.every((b) => mayBeSame(a.product, b.product)));
    return sound ? [Object.fromEntries(exact.map(({ pick }) => [pick.store, pick.id])) as Same] : [];
  });
}

const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

interface Options { memory?: Memory; pricingMs?: number; find?: boolean }

/** Numbers only: which store is better is for the agent and the user to say. */
export async function compareBasket(shops: Map<StoreName, Store>, items: Item[], signal: AbortSignal, { memory = createMemory(), pricingMs = PRICING_MS, find = true }: Options = {}) {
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
  const remembered = memory.read();
  await Promise.all(sides.map((side) => complete(side, sides, items, known, remembered, signal, find)));
  memory.add(confirmed(items, known));

  const names = items.map((i) => i.name);
  // A store where nothing was picked or found would leave nothing in common.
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
              ...(side.lines.length ? totals(side.lines) : {}),
              delivery: side.delivery,
              lines: side.lines.map(lineView),
              notPicked: orNothing(side.notPicked),
              unavailable: orNothing(side.unavailable),
              failed: orNothing(side.failed),
            }
          : side,
      ]),
    ),
    ...(choices.size > 1 ? { common: common(names, choices), split: split(names, choices) } : {}),
  };
}
