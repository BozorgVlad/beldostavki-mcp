import { feeFor, problem } from "./compare.js";
import { AddressRequired, type Failure, failure, isUncertain, ShopError, type Status, Unconfirmed } from "./errors.js";
import { withLock } from "./lock.js";
import { checkId, NO_SAVED_ADDRESS, orNothing } from "./stores/shared.js";
import type { Snapshot, Snapshots } from "./snapshots.js";
import { type AddressStore, type Amount, type Cart, LABEL, type Product, type Store, type StoreName } from "./stores/types.js";
import { within } from "./time.js";

/** Some clients give up after a minute, and one request takes at most 10 seconds. */
export const WRITE_MS = 35_000;
/** So that a slow store still gets the products it has already answered for. The next call goes on from there. */
export const LOOKUP_MS = 15_000;
/** Counted from the start of the call too. */
export const CHECK_MS = 48_000;

const BAGS = "The store counts the bags itself.";
const KEPT = "Kept, because something else could not be added. Repeat the removal alone if it is still wanted.";

/** The final amount in pieces or packs; 0 removes the product. */
export interface Change { id: string; quantity: number }
export interface Done {
  id: string;
  name?: string;
  quantity: number;
  /** Before the call, if it was another one. Zero only for what was to be removed and was not there. */
  was?: number;
  sum?: number;
  approx?: boolean;
  amount?: string;
}
export interface Problem extends Omit<Failure, "status"> {
  status: Status | "adjusted";
  id: string;
  name?: string;
  requested: number;
  quantity?: number;
}
interface Options {
  lock?: typeof withLock;
  writeMs?: number;
  lookupMs?: number;
  replace?: boolean;
  confirmRemoval?: (lines: string[], signal: AbortSignal) => Promise<boolean>;
  snapshots?: Snapshots;
  /** The id of an earlier cart, instead of changes. */
  restore?: string;
}

const lineOf = (cart: Cart, id: string) => cart.items.find((i) => i.id === id);
const asideOf = (cart: Cart, id: string) => cart.unavailable?.find((i) => i.id === id);
const allLinesOf = (cart: Cart) => [...cart.items, ...(cart.unavailable ?? [])];
const anyLineOf = (cart: Cart, id: string) => lineOf(cart, id) ?? asideOf(cart, id);
/** Undefined when the store does not say how much, which is not the same as nothing. */
const quantityOf = (cart: Cart, id: string) => {
  const line = anyLineOf(cart, id);
  return line ? line.quantity : 0;
};
const isOutOfStock = (cart: Cart, id: string) => Boolean(asideOf(cart, id)) || lineOf(cart, id)?.available === false;
const holds = (cart: Cart, { id, quantity }: Change) => lineOf(cart, id)?.quantity === quantity && !isOutOfStock(cart, id);
const bagOf = (cart: Cart, id: string) => cart.bags?.find((b) => b.id === id);

/** Lines that differ though nobody asked for them: another device, or the store itself. */
function changedLines(before: Cart, after: Cart, asked: string[] = []) {
  const ids = new Set([...allLinesOf(before), ...allLinesOf(after)].map((line) => line.id));
  const ranOut = (id: string) => isOutOfStock(after, id) && !isOutOfStock(before, id);
  const isChanged = (id: string) => quantityOf(before, id) !== quantityOf(after, id) || ranOut(id);
  return [...ids]
    .filter((id) => !asked.includes(id) && isChanged(id))
    .map((id) => ({
      id,
      name: (anyLineOf(after, id) ?? anyLineOf(before, id))!.name,
      was: quantityOf(before, id),
      quantity: quantityOf(after, id),
      outOfStock: ranOut(id) || undefined,
    }));
}

/** What it costs with delivery and how the user gets to it. An empty cart needs neither. */
export function forCheckout(shop: Store, { items, goodsTotal, delivery }: Cart) {
  if (!items.length) return {};
  return { ...(goodsTotal === undefined ? {} : feeFor(goodsTotal, delivery)), checkout: shop.checkout };
}

/** As much as the store sells at once, in whole steps. */
function limitOf({ maxQuantity: max, step = 1 }: Product, wanted: number) {
  const limit = max && max - (max % step);
  return limit ? Math.min(wanted, limit) : wanted;
}

function findEarlier(name: StoreName, id: string, snapshots: Snapshots | undefined): Snapshot {
  const earlier = snapshots?.read(name).find((s) => s.id === id);
  if (!earlier) throw new ShopError(`There is no earlier cart "${id}" of ${name} for this login. Call get_cart with earlier to see them.`);
  return earlier;
}

/** What was asked for, then the removal of everything else, if that was asked for too. */
function changesFor(before: Cart, given: Change[], earlier: Snapshot | undefined, replace = false): Change[] {
  const asked: Change[] = earlier?.items ?? given;
  if (!replace && !earlier) return asked;
  // What could not be put back is not removed either.
  const staying = new Set([...asked, ...(earlier?.aside ?? [])].map((item) => item.id));
  const others = new Set(allLinesOf(before).map((line) => line.id).filter((id) => !staying.has(id)));
  return [...asked, ...[...others].map((id) => ({ id, quantity: 0 }))];
}

interface Lookup {
  amounts: Amount[];
  /** Less than was asked for, because the store does not sell more at once. */
  limits: Map<string, number>;
  names: Map<string, string>;
  /** Why a product is not as it was asked for. The writes add theirs. */
  failures: Map<string, Failure>;
}

function refusalOf(product: Product, amount: number, wasInCart: boolean): string | undefined {
  if (product.bag) return BAGS;
  // An amount that was in the cart before is allowed, whatever the step.
  const allowed = wasInCart ? { step: amount, minQuantity: amount } : {};
  return problem({ ...product, price: product.price ?? product.priceWithCard, ...allowed }, amount);
}

async function lookUp(shop: Store, before: Cart, changes: Change[], earlier: Snapshot | undefined, signal: AbortSignal): Promise<Lookup> {
  const amounts: Amount[] = [];
  const limits = new Map<string, number>();
  const names = new Map<string, string>();
  const failures = new Map<string, Failure>();
  for (const { id } of changes) if (bagOf(before, id)) failures.set(id, { status: "failed", reason: BAGS });

  const toCheck = changes.filter((change) => change.quantity > 0 && !holds(before, change));
  const { products } = toCheck.length ? await shop.products(toCheck.map((c) => c.id), signal) : { products: [] };
  for (const [i, { id, quantity }] of toCheck.entries()) {
    const outcome = products[i]!;
    if ("error" in outcome) {
      failures.set(id, failure(outcome.error));
      continue;
    }
    const product = outcome.value;
    names.set(id, product.name);
    // An amount that was in the cart need not be whole steps, so only what the store does not sell at once is cut.
    const fits = quantity <= (product.maxQuantity ?? Infinity);
    const amount = earlier && fits ? quantity : limitOf(product, quantity);
    const reason = refusalOf(product, amount, Boolean(earlier));
    if (reason) {
      failures.set(id, { status: "failed", reason });
      continue;
    }
    if (amount < quantity) limits.set(id, amount);
    if (lineOf(before, id)?.quantity !== amount) amounts.push({ id, quantity: amount, packKg: product.packKg });
  }
  return { amounts, limits, names, failures };
}

interface Progress extends Lookup {
  before: Cart;
  after: Cart;
  earlier?: Snapshot;
}

/** A failed swap must not lose the old product, so nothing is removed before this is true for all that is wanted. */
function isGoodEnough({ id, quantity }: Change, { before, after, earlier, limits, failures }: Progress): boolean {
  if (holds(after, { id, quantity: limits.get(id) ?? quantity })) return true;
  // An earlier cart comes back as far as it can: goods that ran out are not lost, they stay in the cart.
  if (isOutOfStock(after, id)) return Boolean(earlier && anyLineOf(before, id));
  // An amount that the store has cut is good enough.
  return !failures.has(id) && Boolean(lineOf(after, id)) && quantityOf(after, id) !== quantityOf(before, id);
}

/** A line whose quantity the store does not say is still a line. */
const isDone = (change: Change, { before, after }: Progress) =>
  change.quantity ? holds(after, change) : !anyLineOf(after, change.id) && !bagOf(before, change.id);

/** The amounts before and after the call. It never writes bags. */
function amountsOf(id: string, { before, after }: Progress) {
  const bag = bagOf(before, id);
  return { had: bag?.quantity ?? quantityOf(before, id), now: bag?.quantity ?? quantityOf(after, id) };
}

/** The kept name first: the store may no longer know the product, and then Green says only that. */
function nameOf(id: string, { before, after, earlier, names }: Progress): string | undefined {
  const line = anyLineOf(after, id) ?? anyLineOf(before, id) ?? bagOf(before, id);
  return earlier?.items.find((item) => item.id === id)?.name ?? line?.name ?? names.get(id);
}

function doneOf({ id, quantity }: Change, progress: Progress): Done {
  const { had } = amountsOf(id, progress);
  const line = lineOf(progress.after, id);
  const isNewOrSame = !had || had === quantity;
  return {
    id,
    name: nameOf(id, progress),
    quantity,
    was: quantity && isNewOrSame ? undefined : had,
    sum: line?.sum,
    approx: line?.approx,
    amount: line?.amount,
  };
}

function problemOf({ id, quantity: requested }: Change, progress: Progress): Problem {
  const { now } = amountsOf(id, progress);
  return { id, name: nameOf(id, progress), requested, quantity: now, ...explain(id, requested, progress) };
}

function explain(id: string, requested: number, progress: Progress): Pick<Problem, "status" | "reason" | "siteMessage"> {
  const { had, now } = amountsOf(id, progress);
  const failed = progress.failures.get(id);
  const outOfStock = isOutOfStock(progress.after, id);
  const limit = progress.limits.get(id);
  // What the cart shows says more than how the request ended.
  if (limit !== undefined && now === limit && !outOfStock) {
    return { status: "adjusted", reason: `at most ${now} can be ordered`, siteMessage: failed?.siteMessage };
  }

  const isChanged = now !== had;
  const shown = isChanged && !outOfStock ? "adjusted" : "failed";
  // Gippo adds one piece and then sets the amount: the time may end between the two.
  const isPartlyAdded = Boolean(requested && now) && isChanged && failed?.status === "not_attempted";
  if (failed && !isPartlyAdded) return { ...failed, status: failed.status === "failed" ? shown : failed.status };

  if (outOfStock && requested) return { status: shown, reason: "In the cart, but out of stock." };
  if (isPartlyAdded) return { status: shown, reason: "In the cart, but the call ended before its quantity was set. Repeat the same call." };
  if (!isChanged) return { status: shown, reason: "The store did not apply the change." };
  return { status: shown, reason: "The store changed the quantity itself: pack size or stock." };
}

function reportOf(changes: Change[], progress: Progress, shop: Store, undo: string | undefined) {
  const { before, after, earlier } = progress;
  const ids = changes.map((c) => c.id);
  const isOther = (line: { id: string }) => !ids.includes(line.id);
  const done = changes.filter((change) => isDone(change, progress));
  const notDone = changes.filter((change) => !isDone(change, progress));
  const lost = (earlier?.aside ?? []).filter((item) => !anyLineOf(after, item.id));
  const othersOutOfStock = allLinesOf(after).filter((line) => isOther(line) && isOutOfStock(after, line.id));
  const isAnyChanged = ids.some((id) => quantityOf(before, id) !== quantityOf(after, id));
  return {
    done: done.map((change) => doneOf(change, progress)),
    problems: orNothing(notDone.map((change) => problemOf(change, progress))),
    otherChanges: orNothing(changedLines(before, after, ids)),
    notRestored: orNothing(lost.map((item) => item.name)),
    otherItems: after.items.filter(isOther).length || undefined,
    unavailable: orNothing(othersOutOfStock.map((line) => line.name)),
    goodsTotal: after.goodsTotal,
    delivery: after.delivery,
    ...forCheckout(shop, after),
    cartUrl: after.cartUrl,
    note: after.note,
    undo: isAnyChanged ? undo : undefined,
  };
}

/** A write without an answer may have been applied all the same. */
const writeFailure = (error: ShopError): Failure => (isUncertain(error) ? { ...failure(error), status: "unknown" } : failure(error));

/**
 * Sets the amounts and reports what the cart really holds afterwards: stores answer "OK" to things they did not do.
 * Repeating the same call is safe, because it only writes what still differs.
 */
export async function updateCart(
  name: StoreName,
  shop: Store,
  given: Change[],
  signal: AbortSignal,
  { lock = withLock, writeMs = WRITE_MS, lookupMs = LOOKUP_MS, replace, snapshots, restore, confirmRemoval }: Options = {},
) {
  for (const { id } of given) checkId(shop, name, id);
  if (new Set(given.map((c) => c.id)).size < given.length) throw new ShopError("The same id is in the list twice. Give each product once, with its final quantity.");
  const writing = within(writeMs, signal);
  // Not tied to the call: a cancelled one still has to learn what it has changed.
  const checking = AbortSignal.timeout(CHECK_MS);

  return lock(name, async () => {
    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    if (before.addressRequired) throw new AddressRequired(before.note ?? `${LABEL[name]} needs a delivery address first.`);

    // Looked up under the lock: a login that ended just before may be another account.
    const earlier = restore === undefined ? undefined : findEarlier(name, restore, snapshots);
    const changes = changesFor(before, given, earlier, replace);
    const lookup = await lookUp(shop, before, changes, earlier, within(lookupMs, writing));
    const { amounts, failures } = lookup;

    let after = before;
    let written = false;
    let undo: string | undefined;
    const progress = (): Progress => ({ ...lookup, before, after, earlier });
    const write = async (ids: string[], isLast: boolean, request: () => ReturnType<Store["remove"]>) => {
      if (!written) undo = snapshots?.save(name, before, restore);
      written = true;
      try {
        const outcomes = await request();
        outcomes.forEach((outcome, i) => {
          if ("error" in outcome) failures.set(ids[i]!, writeFailure(outcome.error));
        });
        after = await shop.cart(checking, { delivery: isLast });
      } catch (e) {
        // Whatever went wrong, something may have been written.
        throw new Unconfirmed("get_cart", e);
      }
    };

    const toRemove = changes.filter((c) => !c.quantity && anyLineOf(before, c.id)).map((c) => c.id);
    if (confirmRemoval && toRemove.length && (replace || earlier || toRemove.length === allLinesOf(before).length)) {
      const describe = (cart: Cart) => allLinesOf(cart).map(({ id, name, quantity }) => [id, name, quantity]);
      const shown = JSON.stringify(describe(before));
      const lines = toRemove.map((id) => {
        const line = anyLineOf(before, id)!;
        return [id, line.name, line.quantity ?? "?"].join(" · ");
      });
      if (!await confirmRemoval(lines, writing)) throw new ShopError("Removal was not confirmed. No changes made.");
      const current = await shop.cart(writing, { delivery: false, beforeChange: true });
      if (current.addressRequired || JSON.stringify(describe(current)) !== shown) {
        throw new ShopError("The cart changed during confirmation. Read get_cart again.");
      }
    }
    if (amounts.length) await write(amounts.map((a) => a.id), !toRemove.length, () => shop.put(amounts, before, writing));
    if (toRemove.length) {
      const wanted = changes.filter((c) => c.quantity > 0);
      if (wanted.every((change) => isGoodEnough(change, progress()))) {
        await write(toRemove, true, () => shop.remove(toRemove, after, writing));
      } else {
        for (const id of toRemove) failures.set(id, { status: "not_attempted", reason: KEPT });
      }
    }
    // The browser copy of Green may replace this cart later.
    if (written) snapshots?.save(name, after, restore);

    return { store: name, ...reportOf(changes, progress(), shop, undo) };
  }, { signal: writing });
}

/** Switches to a saved address. Prices, stock and so the cart depend on it. */
export async function setAddress(
  name: StoreName,
  shop: AddressStore,
  savedId: string,
  signal: AbortSignal,
  { lock = withLock, writeMs = WRITE_MS }: Options = {},
) {
  const writing = within(writeMs, signal);
  const checking = AbortSignal.timeout(CHECK_MS);
  return lock(name, async () => {
    const old = await shop.deliveryAddress(writing);
    if (!old.saved.some((a) => a.id === savedId)) throw new ShopError(NO_SAVED_ADDRESS);
    const answer = ({ type, active, branch, note }: typeof old) => ({ store: name, type, active, branch, note });
    if (old.active?.id === savedId) return { ...answer(old), unchanged: true };

    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    let unanswered: ShopError | undefined;
    try {
      await shop.chooseAddress(savedId, writing);
    } catch (e) {
      if (!(e instanceof ShopError) || !isUncertain(e)) throw e;
      unanswered = e;
    }
    let now: typeof old;
    try {
      now = await shop.deliveryAddress(checking);
    } catch (e) {
      throw new Unconfirmed("get_delivery_address", e);
    }
    if (now.active?.id !== savedId) {
      // Without an answer the switch may still come.
      if (unanswered) throw new Unconfirmed("get_delivery_address", unanswered);
      throw new ShopError(`${LABEL[name]} did not switch the address.`);
    }
    let after: Cart;
    try {
      after = await shop.cart(checking);
    } catch (e) {
      return { ...answer(now), note: `The address is switched, but the cart could not be read. Call get_cart and tell the user what changed. ${failure(e).reason}` };
    }
    return {
      ...answer(now),
      cartChanges: orNothing(changedLines(before, after)),
      goodsTotal: after.goodsTotal,
      goodsTotalBefore: before.goodsTotal,
      delivery: after.delivery,
    };
  }, { signal: writing });
}
