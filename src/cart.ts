import { feeFor, problem } from "./compare.js";
import { AddressRequired, type Failure, failure, isUncertain, ShopError, type Status, Unconfirmed } from "./errors.js";
import { withLock } from "./lock.js";
import { NO_SAVED_ADDRESS } from "./stores/shared.js";
import type { Snapshots } from "./snapshots.js";
import { type AddressStore, type Amount, type Cart, LABEL, type Product, type Store, type StoreName } from "./stores/types.js";
import { within } from "./time.js";

/** Some clients give up after a minute, and one request takes at most 10 seconds. */
export const WRITE_MS = 35_000;
/** So that a slow store still gets the products it has already answered for. The next call goes on from there. */
export const LOOKUP_MS = 15_000;
/** Counted from the start of the call too. */
export const CHECK_MS = 48_000;

const BAGS = "The store counts the bags itself.";

/** The final amount in pieces or packs; 0 removes the product. */
export interface Change { id: string; quantity: number }
export interface Done { id: string; name?: string | undefined; quantity: number; sum?: number | undefined; approx?: boolean | undefined; amount?: string | undefined }
export interface Problem extends Omit<Failure, "status"> { status: Status | "adjusted"; id: string; name?: string | undefined; requested: number; quantity?: number | undefined }
interface Options {
  lock?: typeof withLock;
  writeMs?: number;
  lookupMs?: number;
  /** Everything that is not in the changes goes. */
  replace?: boolean | undefined;
  /** Where the cart is kept before and after a change. */
  snapshots?: Snapshots;
  /** The id of an earlier cart, instead of changes. */
  restore?: string | undefined;
}

const lineOf = (cart: Cart, id: string) => cart.items.find((i) => i.id === id);
const asideOf = (cart: Cart, id: string) => cart.unavailable?.find((i) => i.id === id);
/** Undefined when the store does not say how much, which is not the same as nothing. */
const quantityOf = (cart: Cart, id: string) => {
  const line = lineOf(cart, id) ?? asideOf(cart, id);
  return line ? line.quantity : 0;
};
const isOutOfStock = (cart: Cart, id: string) => Boolean(asideOf(cart, id)) || lineOf(cart, id)?.available === false;
const unlessEmpty = <T>(list: T[]) => (list.length ? list : undefined);

/** Lines that differ though nobody asked for them: another device, or the store itself. */
function changedLines(before: Cart, after: Cart, asked: string[] = []) {
  const ids = [before, after].flatMap((c) => [...c.items, ...(c.unavailable ?? [])]).map((i) => i.id);
  return [...new Set(ids)].flatMap((id) => {
    const [was, now] = [quantityOf(before, id), quantityOf(after, id)];
    const ranOut = isOutOfStock(after, id) && !isOutOfStock(before, id);
    if (asked.includes(id) || (was === now && !ranOut)) return [];
    const { name } = [after, before].map((c) => lineOf(c, id) ?? asideOf(c, id)).find(Boolean)!;
    return [{ id, name, was, quantity: now, outOfStock: ranOut || undefined }];
  });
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

/**
 * Sets the amounts and reports what the cart really holds afterwards: stores answer "OK" to things they did not do.
 * Repeating the same call is safe, because it only writes what still differs.
 */
export async function updateCart(name: StoreName, shop: Store, given: Change[], signal: AbortSignal, { lock = withLock, writeMs = WRITE_MS, lookupMs = LOOKUP_MS, replace, snapshots, restore }: Options = {}) {
  for (const { id } of given) if (!shop.isId(id)) throw new ShopError(`"${id}" is not an id of ${name}. Take the id from search_products of the same store.`);
  if (new Set(given.map((c) => c.id)).size < given.length) throw new ShopError("The same id is in the list twice. Give each product once, with its final quantity.");
  const writing = within(writeMs, signal);
  // Not tied to the call: a cancelled one still has to learn what it has changed.
  const checking = AbortSignal.timeout(CHECK_MS);

  return lock(name, async () => {
    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    if (before.addressRequired) throw new AddressRequired(before.note ?? `${LABEL[name]} needs a delivery address first.`);

    // Looked up under the lock: a login that ended just before may be another account.
    const old = restore === undefined ? undefined : snapshots?.read(name).find((s) => s.id === restore);
    if (restore !== undefined && !old) throw new ShopError(`There is no earlier cart "${restore}" of ${name} for this login. Call get_cart with earlier to see them.`);
    const asked = old?.items ?? given;
    // What could not be put back is not removed either.
    const stays = (id: string) => asked.some((c) => c.id === id) || old?.aside.some((s) => s.id === id);
    const others = replace || old ? [...new Set([...before.items, ...(before.unavailable ?? [])].map((i) => i.id))].filter((id) => !stays(id)) : [];
    const changes: Change[] = [...asked, ...others.map((id) => ({ id, quantity: 0 }))];
    const ids = changes.map((c) => c.id);
    const reasons = new Map<string, Failure>();
    /** Less than was asked for, because the store does not sell more at once. */
    const limits = new Map<string, number>();
    const names = new Map<string, string>();
    const amounts: Amount[] = [];
    for (const { id } of changes) if (before.bags?.some((b) => b.id === id)) reasons.set(id, { status: "failed", reason: BAGS });
    const wanted = changes.filter((c) => c.quantity > 0);
    const isThere = (cart: Cart, { id, quantity }: Change) => lineOf(cart, id)?.quantity === quantity && !isOutOfStock(cart, id);
    const toCheck = wanted.filter((c) => !isThere(before, c));
    if (toCheck.length) {
      const { products } = await shop.products(toCheck.map((c) => c.id), within(lookupMs, writing));
      toCheck.forEach(({ id, quantity }, i) => {
        const outcome = products[i]!;
        if ("error" in outcome) return void reasons.set(id, failure(outcome.error));
        const p = outcome.value;
        names.set(id, p.name);
        const most = limitOf(p, quantity);
        // An amount that was in the cart before is allowed, whatever the step.
        const reason = p.bag ? BAGS : problem({ ...p, price: p.price ?? p.priceWithCard, ...(old ? { step: most, minQuantity: most } : {}) }, most);
        if (reason) return void reasons.set(id, { status: "failed", reason });
        if (most < quantity) limits.set(id, most);
        if (lineOf(before, id)?.quantity !== most) amounts.push({ id, quantity: most, packKg: p.packKg });
      });
    }

    let after = before;
    let written = false;
    let undo: string | undefined;
    const write = async (sent: string[], last: boolean, request: () => ReturnType<Store["remove"]>) => {
      if (!written) undo = snapshots?.save(name, before, restore);
      written = true;
      try {
        (await request()).forEach((outcome, i) => {
          if (!("error" in outcome)) return;
          const { error } = outcome;
          reasons.set(sent[i]!, { ...failure(error), ...(isUncertain(error) ? { status: "unknown" } : {}) });
        });
        after = await shop.cart(checking, { delivery: last });
      } catch (e) {
        // Whatever went wrong, something may have been written.
        throw new Unconfirmed("get_cart", e);
      }
    };
    const toRemove = changes.filter((c) => !c.quantity && (lineOf(before, c.id) || asideOf(before, c.id))).map((c) => c.id);
    if (amounts.length) await write(amounts.map((a) => a.id), !toRemove.length, () => shop.put(amounts, before, writing));
    if (toRemove.length) {
      // A failed swap must not lose the old product. An amount that the store has cut is good enough.
      const isIn = (c: Change) =>
        isThere(after, { id: c.id, quantity: limits.get(c.id) ?? c.quantity }) ||
        (!reasons.has(c.id) && !isOutOfStock(after, c.id) && lineOf(after, c.id) && quantityOf(after, c.id) !== quantityOf(before, c.id)) ||
        // An earlier cart comes back as far as it can: goods that ran out are not lost, they stay in the cart.
        (old && isOutOfStock(after, c.id) && (lineOf(before, c.id) || asideOf(before, c.id)));
      if (wanted.every(isIn)) await write(toRemove, true, () => shop.remove(toRemove, after, writing));
      else for (const id of toRemove) reasons.set(id, { status: "not_attempted", reason: "Kept, because something else could not be added. Repeat the removal alone if it is still wanted." });
    }

    // The browser copy of Green may replace this cart later.
    if (written) snapshots?.save(name, after, restore);

    const done: Done[] = [];
    const problems: Problem[] = [];
    for (const { id, quantity } of changes) {
      const bag = before.bags?.find((b) => b.id === id);
      const line = lineOf(after, id);
      const [had, now] = [before, after].map((cart) => bag?.quantity ?? quantityOf(cart, id));
      // The kept name first: the store may no longer know the product, and then Green says only that.
      const title = old?.items.find((i) => i.id === id)?.name ?? (line ?? asideOf(after, id) ?? lineOf(before, id) ?? asideOf(before, id) ?? bag)?.name ?? names.get(id);
      // A line whose quantity the store does not say is still a line.
      if (quantity ? isThere(after, { id, quantity }) : !line && !asideOf(after, id) && !bag) {
        done.push({ id, name: title, quantity, sum: line?.sum, approx: line?.approx, amount: line?.amount });
        continue;
      }
      // Gippo adds one piece and then sets the amount: the time may end between the two.
      const partly = Boolean(quantity && now) && now !== had && reasons.get(id)?.status === "not_attempted";
      const why = partly ? undefined : reasons.get(id);
      const outOfStock = isOutOfStock(after, id);
      // What the cart shows says more than how the request ended.
      const cut = limits.has(id) && now === limits.get(id) && !outOfStock;
      problems.push({
        id,
        name: title,
        requested: quantity,
        quantity: now,
        status: cut ? "adjusted" : why && why.status !== "failed" ? why.status : now === had || outOfStock ? "failed" : "adjusted",
        reason: cut
          ? `at most ${now} can be ordered`
          : (why?.reason ?? (outOfStock && quantity ? "In the cart, but out of stock." : partly ? "In the cart, but the call ended before its quantity was set. Repeat the same call." : now === had ? "The store did not apply the change." : "The store changed the quantity itself: pack size or stock.")),
        siteMessage: why?.siteMessage,
      });
    }
    return {
      store: name,
      done,
      problems: unlessEmpty(problems),
      otherChanges: unlessEmpty(changedLines(before, after, ids)),
      notRestored: unlessEmpty((old?.aside ?? []).filter((s) => !lineOf(after, s.id) && !asideOf(after, s.id)).map((s) => s.name)),
      otherItems: after.items.filter((i) => !ids.includes(i.id)).length || undefined,
      unavailable: unlessEmpty([...after.items, ...(after.unavailable ?? [])].filter((i) => !ids.includes(i.id) && isOutOfStock(after, i.id)).map((i) => i.name)),
      goodsTotal: after.goodsTotal,
      delivery: after.delivery,
      ...forCheckout(shop, after),
      cartUrl: after.cartUrl,
      note: after.note,
      undo: ids.some((id) => quantityOf(before, id) !== quantityOf(after, id)) ? undo : undefined,
    };
  }, { signal: writing });
}

/** Switches to a saved address. Prices, stock and so the cart depend on it. */
export async function setAddress(name: StoreName, shop: AddressStore, savedId: string, signal: AbortSignal, { lock = withLock, writeMs = WRITE_MS }: Options = {}) {
  const writing = within(writeMs, signal);
  const checking = AbortSignal.timeout(CHECK_MS);
  return lock(name, async () => {
    const old = await shop.deliveryAddress(writing);
    if (!old.saved.some((a) => a.id === savedId)) throw new ShopError(NO_SAVED_ADDRESS);
    const answer = ({ type, active, branch, note }: typeof old) => ({ store: name, type, active, branch, note });
    if (old.active?.id === savedId) return { ...answer(old), unchanged: true };

    const before = await shop.cart(writing, { delivery: false, beforeChange: true });
    let refused: ShopError | undefined;
    try {
      await shop.chooseAddress(savedId, writing);
    } catch (e) {
      if (!(e instanceof ShopError) || !isUncertain(e)) throw e;
      refused = e;
    }
    let now: typeof old;
    try {
      now = await shop.deliveryAddress(checking);
    } catch (e) {
      throw new Unconfirmed("get_delivery_address", e);
    }
    // Without an answer the switch may still come.
    if (now.active?.id !== savedId) throw refused ? new Unconfirmed("get_delivery_address", refused) : new ShopError(`${LABEL[name]} did not switch the address.`);
    let after: Cart;
    try {
      after = await shop.cart(checking);
    } catch (e) {
      return { ...answer(now), note: `The address is switched, but the cart could not be read. Call get_cart and tell the user what changed. ${failure(e).reason}` };
    }
    return { ...answer(now), cartChanges: unlessEmpty(changedLines(before, after)), goodsTotal: after.goodsTotal, goodsTotalBefore: before.goodsTotal, delivery: after.delivery };
  }, { signal: writing });
}
