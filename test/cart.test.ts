import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { PRICING_MS } from "../src/basket.js";
import { type Change, CHECK_MS, forCheckout, LOOKUP_MS, setAddress, updateCart, WRITE_MS } from "../src/cart.js";
import { Blocked, LoginRequired, NotAttempted, ShopError, Unreachable } from "../src/errors.js";
import { READ_MS, SIGNED_IN_MS } from "../src/server.js";
import { createSnapshots, type Snapshot } from "../src/snapshots.js";
import { each, together } from "../src/stores/shared.js";
import { REQUEST_MS } from "../src/stores/site-api.js";
import type { AddressStore, Amount, Cart, CartLine, DeliveryAddress, Product } from "../src/stores/types.js";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const product = (id: string, extra: Partial<Product> = {}): Product => ({ id, name: `Product ${id}`, price: 2, byWeight: false, available: true, ...extra });
const catalog: Record<string, Product> = {
  milk: product("milk"), bread: product("bread"), eggs: product("eggs"),
  few: product("few", { maxQuantity: 5 }),
  box: product("box", { minQuantity: 6, step: 6, maxQuantity: 15 }),
  gone: product("gone", { available: false }),
  bananas: product("bananas", { byWeight: true, packKg: 1.2 }),
  loose: product("loose", { byWeight: true }),
  bag: product("bag", { bag: true }),
};

interface Fake {
  cart?: Record<string, number>;
  aside?: string[];
  bags?: Record<string, number>;
  /** Changes how a line of the cart looks. */
  look?: (line: CartLine) => Partial<CartLine>;
  addressRequired?: true;
  /** Throws, or changes the cart in its own way. */
  onPut?: (a: Amount, cart: Map<string, number>) => boolean | void;
  onRemove?: () => boolean | void;
  /** Called with the number of the read, from 1. */
  onRead?: (n: number, cart: Map<string, number>) => void;
  onLookup?: (id: string) => void;
}
function fakeStore({ cart: start = { bread: 1 }, aside = [], bags = {}, look = () => ({}), addressRequired, onPut, onRemove, onRead, onLookup }: Fake = {}) {
  const cart = new Map(Object.entries(start));
  const log: string[] = [];
  let reads = 0;
  let address = "home";
  const shop = {
    checkout: "Sign in.",
    isId: (id: string) => /^[a-z]+$/.test(id),
    async cart(signal: AbortSignal, { delivery = true, beforeChange = false } = {}): Promise<Cart> {
      if (signal.aborted) throw new NotAttempted();
      log.push(beforeChange ? "read before a change" : delivery ? "read with delivery" : "read");
      onRead?.(++reads, cart);
      const items = [...cart].map(([id, quantity]) => ({ id, name: `Product ${id}`, quantity, sum: quantity * 2 })).map((i) => ({ ...i, ...look(i) }));
      return {
        items, unavailable: aside.length ? aside.map((id) => ({ id, name: `Product ${id}`, available: false as const })) : undefined,
        bags: Object.entries(bags).map(([id, quantity]) => ({ id, name: `Product ${id}`, quantity })),
        goodsTotal: items.reduce((s, i) => s + i.sum, 0), delivery: delivery ? { price: 5 } : undefined, cartUrl: "https://example.by/cart", addressRequired, note: addressRequired && "Choose an address.",
      } as Cart;
    },
    async products(ids: string[], signal?: AbortSignal) {
      log.push(`look up ${ids}`);
      return { products: await each(ids, async (id) => {
        if (signal?.aborted) throw new NotAttempted();
        onLookup?.(id);
        const p = catalog[id];
        if (!p) throw new ShopError("no such product", 404);
        return p;
      }) };
    },
    put: (amounts: Amount[], _before: Cart, signal?: AbortSignal) =>
      each(amounts, async (a) => {
        if (signal?.aborted) throw new NotAttempted();
        log.push(`put ${a.id} ${a.quantity}${a.packKg ? ` of ${a.packKg} kg` : ""}`);
        if (onPut?.(a, cart) !== true) cart.set(a.id, a.quantity);
      }),
    remove: (ids: string[], _before: Cart, signal?: AbortSignal) =>
      together(ids, async () => {
        if (signal?.aborted) throw new NotAttempted();
        log.push(`remove ${ids}`);
        if (onRemove?.() === true) return;
        for (const id of ids) {
          cart.delete(id);
          if (aside.includes(id)) aside.splice(aside.indexOf(id), 1);
        }
      }),
    async deliveryAddress(): Promise<DeliveryAddress> {
      return { type: "delivery", active: { id: address, address: `${address} street` }, saved: [{ id: "home" }, { id: "work" }], branch: "Branch" };
    },
    async chooseAddress(id: string) {
      log.push(`choose ${id}`);
      address = id;
    },
  };
  return { shop: shop as unknown as AddressStore, cart, log, aside, writes: () => log.filter((l) => /^(put|remove|choose)/.test(l)) };
}
type Lock = <T>(store: unknown, work: () => Promise<T>) => Promise<T>;
const lock: Lock = (_store, work) => work();
const signal = new AbortController().signal;
const list = (changes: Record<string, number>): Change[] => Object.entries(changes).map(([id, quantity]) => ({ id, quantity }));
const update = async (fake: { shop: AddressStore }, changes: Record<string, number>, options = {}) => plain(await updateCart("green", fake.shop, list(changes), signal, { lock, ...options }));
const statuses = (r: any) => (r.problems ?? []).map((p: any) => [p.id, p.status, p.quantity]);

test("amounts are final, other lines stay, and the answer holds no full cart", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2, milk: 9 } });
  const r = await update(fake, { milk: 3, bananas: 2, bread: 0 });
  assert.deepEqual([...fake.cart], [["eggs", 2], ["milk", 3], ["bananas", 2]]);
  assert.deepEqual(r, {
    store: "green",
    done: [{ id: "milk", name: "Product milk", quantity: 3, was: 9, sum: 6 }, { id: "bananas", name: "Product bananas", quantity: 2, sum: 4 }, { id: "bread", name: "Product bread", quantity: 0, was: 1 }],
    otherItems: 1, goodsTotal: 14, delivery: { price: 5 }, deliveryPrice: 5, withDelivery: 19, cartUrl: "https://example.by/cart", checkout: "Sign in.",
  });
  // The delivery terms are asked for once, at the end.
  assert.deepEqual(fake.log, ["read before a change", "look up milk,bananas", "put milk 3", "put bananas 2 of 1.2 kg", "read", "remove bread", "read with delivery"]);
});

test("a repeated call writes nothing", async () => {
  const fake = fakeStore({ cart: { milk: 3 } });
  const r = await update(fake, { milk: 3, eggs: 0 });
  assert.deepEqual([r.problems, fake.log], [undefined, ["read before a change"]]);
  // What was never there is not a removal.
  assert.deepEqual(r.done.map((d: any) => [d.id, d.was]), [["milk", undefined], ["eggs", 0]]);
});

test("what cannot be ordered is not sent, and says why", async () => {
  const fake = fakeStore();
  const r = await update(fake, { few: 9, box: 3, gone: 1, loose: 1, bag: 2, nothing: 1, milk: 1 });
  assert.deepEqual(fake.writes(), ["put few 5", "put milk 1"]);
  assert.deepEqual(r.done.map((d: any) => d.id), ["milk"]);
  assert.deepEqual(r.problems.map((p: any) => [p.id, p.status, p.quantity, p.reason]), [
    ["few", "adjusted", 5, "at most 5 can be ordered"],
    ["box", "failed", 0, "sold from 6"],
    ["gone", "failed", 0, "out of stock"],
    ["loose", "failed", 0, "the weight of a pack is unknown, so it cannot be ordered"],
    ["bag", "failed", 0, "The store counts the bags itself."],
    ["nothing", "failed", 0, "no such product"],
  ]);
  assert.equal(r.problems[0].name, "Product few");
});

test("a store that answers OK and does something else is caught", async () => {
  const fake = fakeStore({ onPut: (a, cart) => (a.id === "milk" ? true : a.id === "eggs" ? (cart.set("eggs", 4), true) : undefined) });
  const r = await update(fake, { milk: 1, eggs: 3 });
  assert.deepEqual(statuses(r), [["milk", "failed", 0], ["eggs", "adjusted", 4]]);
  assert.match(r.problems[0].reason, /did not apply/);
  assert.match(r.problems[1].reason, /changed the quantity itself/);
});

test("nothing is removed when something could not be added", async () => {
  const fake = fakeStore({ cart: { bread: 1 } });
  const r = await update(fake, { bread: 0, gone: 1 });
  assert.deepEqual([...fake.cart], [["bread", 1]]);
  assert.deepEqual(statuses(r), [["bread", "not_attempted", 1], ["gone", "failed", 0]]);
  assert.match(r.problems[0].reason, /Kept/);
});

test("a write without an answer is unknown, unless the cart shows it", async () => {
  const lost = fakeStore({ onPut: () => { throw new Unreachable("green"); } });
  assert.deepEqual(statuses(await update(lost, { milk: 1, eggs: 1 })), [["milk", "unknown", 0], ["eggs", "not_attempted", 0]]);
  // Never repeated.
  assert.deepEqual(lost.writes(), ["put milk 1"]);

  const landed = fakeStore({ onPut: (a, cart) => { cart.set(a.id, a.quantity); throw new ShopError("HTTP 500", 500); } });
  assert.equal((await update(landed, { milk: 1 })).problems, undefined);

  const refused = fakeStore({ onPut: () => { throw new ShopError("Refused.", 422, "Нельзя"); } });
  const { problems } = await update(refused, { milk: 1 });
  assert.deepEqual([problems[0].status, problems[0].reason, problems[0].siteMessage], ["failed", "Refused.", "Нельзя"]);
});

test("a product whose lookup got no answer was not written, so it is not unknown", async () => {
  const fake = fakeStore({ onLookup: (id) => { if (id === "eggs") throw new Unreachable("green"); } });
  const r = await update(fake, { milk: 1, eggs: 1, few: 1 });
  assert.deepEqual([r.done.length, statuses(r)], [1, [["eggs", "failed", 0], ["few", "not_attempted", 0]]]);
});

test("a cart that cannot be read after a write is unknown, not a success", async () => {
  for (const error of [new Unreachable("green"), new Blocked("green"), new LoginRequired("green")]) {
    const fake = fakeStore({ onRead: (n) => { if (n > 1) throw error; } });
    await assert.rejects(update(fake, { milk: 1 }), (e: ShopError) => e.status === "unknown" && /Call get_cart before/.test(e.message) && e.message.includes(error.message));
  }
});

test("a cart that cannot be read or has no address is not touched", async () => {
  const fake = fakeStore({ addressRequired: true });
  await assert.rejects(update(fake, { milk: 1 }), (e: ShopError) => e.status === "address_required" && e.message === "Choose an address.");
  const signedOut = fakeStore({ onRead: () => { throw new LoginRequired("green"); } });
  await assert.rejects(update(signedOut, { milk: 1 }), LoginRequired);
  assert.deepEqual([...fake.writes(), ...signedOut.writes()], []);
});

test("wrong ids and repeated ids are refused before any request", async () => {
  const fake = fakeStore();
  await assert.rejects(update(fake, { "149747": 1 }), /not an id of green/);
  await assert.rejects(updateCart("green", fake.shop, [{ id: "milk", quantity: 1 }, { id: "milk", quantity: 2 }], signal, { lock }), /twice/);
  assert.deepEqual(fake.log, []);
});

test("lines that others changed are named, goods set aside too", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2 }, aside: ["gone"], onRead: (n, cart) => { if (n === 2) { cart.delete("eggs"); cart.set("few", 1); cart.delete("bread"); fake.aside.push("bread"); } } });
  const r = await update(fake, { milk: 1 });
  assert.deepEqual(r.otherChanges, [
    { id: "bread", name: "Product bread", was: 1, outOfStock: true },
    { id: "eggs", name: "Product eggs", was: 2, quantity: 0 },
    { id: "few", name: "Product few", was: 0, quantity: 1 },
  ]);
  assert.deepEqual(r.unavailable, ["Product gone", "Product bread"]);
});

test("goods set aside can be removed, and are not a success when asked for", async () => {
  const fake = fakeStore({ cart: {}, aside: ["gone", "milk"] });
  assert.deepEqual((await update(fake, { gone: 0 })).done, [{ id: "gone", name: "Product gone", quantity: 0 }]);
  const r = await update(fake, { milk: 1 });
  assert.deepEqual(statuses(r), [["milk", "failed", 1]]);
  assert.match(r.problems[0].reason, /out of stock/);
});

test("when the time ends, the cart is still checked and the rest is not attempted", async () => {
  const stop = new AbortController();
  const fake = fakeStore({ onPut: () => stop.abort() });
  const r = plain(await updateCart("green", fake.shop, list({ milk: 1, eggs: 1 }), stop.signal, { lock }));
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r)], [["milk"], [["eggs", "not_attempted", 0]]]);
  assert.equal(fake.log.at(-1), "read with delivery");
});

test("a slow lookup leaves time to write what is known", async () => {
  const fake = fakeStore();
  const { products } = fake.shop;
  fake.shop.products = async (ids, given) => {
    const first = await products(ids.slice(0, 1), given);
    await new Promise((resolve) => given!.addEventListener("abort", resolve));
    return { products: [...first.products, ...(await products(ids.slice(1), given)).products] };
  };
  const waiting = setTimeout(() => {}, 5_000);
  const r = await update(fake, { milk: 1, eggs: 1 }, { lookupMs: 20 });
  clearTimeout(waiting);
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r)], [["milk"], [["eggs", "not_attempted", 0]]]);
});

test("the whole change happens inside the lock", async () => {
  const fake = fakeStore();
  const locked = async <T>(_store: unknown, work: () => Promise<T>, options?: { signal?: AbortSignal }) => {
    // So that waiting for the lock ends with the time of the call.
    assert.ok(options?.signal);
    fake.log.push("lock");
    try {
      return await work();
    } finally {
      fake.log.push("unlock");
    }
  };
  await update(fake, { milk: 1 }, { lock: locked });
  await setAddress("green", fake.shop, "work", signal, { lock: locked });
  assert.deepEqual(fake.log.filter((l) => /lock|put|choose/.test(l)), ["lock", "put milk 1", "unlock", "lock", "choose work", "unlock"]);
  assert.deepEqual([fake.log[0], fake.log.at(-1)], ["lock", "unlock"]);
});

test("a new address is checked, and the cart tells what it changed", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2 }, onRead: (n, cart) => { if (n === 2) { cart.delete("eggs"); fake.aside.push("eggs"); } } });
  assert.deepEqual(plain(await setAddress("green", fake.shop, "work", signal, { lock })), {
    store: "green", type: "delivery", active: { id: "work", address: "work street" }, branch: "Branch",
    cartChanges: [{ id: "eggs", name: "Product eggs", was: 2, outOfStock: true }], goodsTotal: 2, goodsTotalBefore: 6, delivery: { price: 5 },
  });
});

test("the active address is left alone, an unknown one is refused", async () => {
  const fake = fakeStore();
  assert.equal(((await setAddress("green", fake.shop, "home", signal, { lock })) as any).unchanged, true);
  await assert.rejects(setAddress("green", fake.shop, "nope", signal, { lock }), /no saved address/);
  assert.deepEqual(fake.log, []);
});

test("an address that did not switch is an error, a lost answer is checked", async () => {
  const ignored = fakeStore();
  ignored.shop.chooseAddress = async () => {};
  await assert.rejects(setAddress("green", ignored.shop, "work", signal, { lock }), /did not switch/);

  const landed = fakeStore();
  const choose = landed.shop.chooseAddress;
  landed.shop.chooseAddress = async (id) => { await choose(id); throw new Unreachable("green"); };
  assert.equal(((await setAddress("green", landed.shop, "work", signal, { lock })) as any).active.id, "work");

  // Without an answer the switch may still come.
  const late = fakeStore();
  late.shop.chooseAddress = async () => { throw new Unreachable("green"); };
  await assert.rejects(setAddress("green", late.shop, "work", signal, { lock }), (e: ShopError) => e.status === "unknown" && /get_delivery_address/.test(e.message));

  const refused = fakeStore();
  refused.shop.chooseAddress = async () => { throw new ShopError("Refused.", 422); };
  await assert.rejects(setAddress("green", refused.shop, "work", signal, { lock }), /Refused/);
});

test("a switched address is not hidden by a cart that could not be read", async () => {
  const fake = fakeStore({ onRead: (n) => { if (n > 1) throw new Unreachable("green"); } });
  const r = plain(await setAddress("green", fake.shop, "work", signal, { lock }));
  assert.equal(r.active.id, "work");
  assert.match(r.note, /Call get_cart/);
});

test("a swap keeps the old product when the new one did not get its amount", async () => {
  const swap = async (options: Fake) => {
    const fake = fakeStore({ cart: { bread: 1, milk: 1 }, ...options });
    const r = await update(fake, { bread: 0, milk: 4 });
    return [fake.cart.has("bread"), statuses(r).map((s: any) => s.slice(0, 2))];
  };
  const kept = ["bread", "not_attempted"];
  assert.deepEqual(await swap({ onPut: () => { throw new ShopError("Refused.", 422); } }), [true, [kept, ["milk", "failed"]]]);
  assert.deepEqual(await swap({ onPut: () => true }), [true, [kept, ["milk", "failed"]]]);
  assert.deepEqual(await swap({ look: ({ id }) => (id === "milk" ? { available: false } : {}) }), [true, [kept, ["milk", "failed"]]]);
  // Added, but its amount was refused.
  assert.deepEqual(await swap({ onPut: (_a, cart) => { cart.set("milk", 2); throw new ShopError("Refused.", 422); } }), [true, [kept, ["milk", "adjusted"]]]);
  // Fewer than asked for, but some.
  assert.deepEqual(await swap({ onPut: (_a, cart) => (cart.set("milk", 3), true) }), [false, [["milk", "adjusted"]]]);
});

test("a cut to the limit of the store is a whole number of steps, and is said again when repeated", async () => {
  const fake = fakeStore({ cart: { bread: 1 } });
  const wanted = { box: 18, few: 9, bread: 0 };
  const first = await update(fake, wanted);
  assert.deepEqual([...fake.cart], [["box", 12], ["few", 5]]);
  assert.deepEqual(first.problems.map((p: any) => p.reason), ["at most 12 can be ordered", "at most 5 can be ordered"]);
  const count = fake.writes().length;
  assert.deepEqual((await update(fake, wanted)).problems, first.problems);
  assert.equal(fake.writes().length, count);
  // Already at the limit is good enough for a swap.
  const full = fakeStore({ cart: { bread: 1, few: 5 } });
  await update(full, { few: 9, bread: 0 });
  assert.deepEqual([...full.cart], [["few", 5]]);
});

test("a line that is still there is never reported as removed", async () => {
  // Weighed goods without a pack size have no quantity.
  const fake = fakeStore({ cart: { loose: 1, eggs: 1 }, look: ({ id }) => (id === "loose" ? { quantity: undefined } : {}), onRemove: () => true });
  const r = await update(fake, { loose: 0 });
  assert.deepEqual([r.done, r.problems[0].status, r.problems[0].reason], [[], "failed", "The store did not apply the change."]);

  const aside = fakeStore({ aside: ["gone"], onRemove: () => true });
  assert.deepEqual((await update(aside, { gone: 0 })).done, []);

  const vanished = fakeStore({ cart: { loose: 1 }, look: () => ({ quantity: undefined }), onRead: (n, cart) => { if (n === 2) cart.delete("loose"); } });
  assert.deepEqual((await update(vanished, { milk: 1 })).otherChanges, [{ id: "loose", name: "Product loose", quantity: 0 }]);
});

test("bags stay as they are, and nobody says otherwise", async () => {
  const fake = fakeStore({ bags: { bag: 2 } });
  for (const quantity of [0, 5]) {
    const r = await update(fake, { bag: quantity });
    assert.deepEqual([r.done, statuses(r), r.problems[0].reason], [[], [["bag", "failed", 2]], "The store counts the bags itself."]);
  }
  assert.deepEqual(fake.writes(), []);
});

test("goods that ran out are named, also when they stay among the others", async () => {
  const fake = fakeStore({ cart: { bread: 1, milk: 1 }, look: ({ id }) => (id === "bread" ? { available: false } : {}) });
  const r = await update(fake, { milk: 1, bread: 1 });
  assert.deepEqual(statuses(r), [["bread", "failed", 1]]);
  assert.deepEqual((await update(fake, { milk: 1 })).unavailable, ["Product bread"]);
});

test("any error after a write is unknown, not failed", async () => {
  for (const options of [{ onRead: (n: number) => { if (n > 1) throw new TypeError("bug"); } }, { onPut: () => { throw new TypeError("bug"); } }]) {
    const silent = mock.method(console, "error", () => {});
    await assert.rejects(update(fakeStore(options), { milk: 1 }), (e: ShopError) => e.status === "unknown" && !e.message.includes("bug"));
    // The cause is in the log.
    assert.equal(silent.mock.callCount(), 1);
    silent.mock.restore();
  }
});

test("no removal starts after the time of the call", async () => {
  const stop = new AbortController();
  const fake = fakeStore({ cart: { bread: 1 }, onPut: () => stop.abort() });
  const r = plain(await updateCart("green", fake.shop, list({ milk: 1, bread: 0 }), stop.signal, { lock }));
  assert.deepEqual([r.done.map((d: any) => d.id), statuses(r), fake.cart.get("bread")], [["milk"], [["bread", "not_attempted", 1]], 1]);
});

test("what the cart shows comes before how the request ended", async () => {
  // Gippo adds one piece first, and the time ends before the amount is set.
  const partly = fakeStore({ onPut: (a, cart) => { cart.set(a.id, 1); throw new NotAttempted(); } });
  const r = await update(partly, { milk: 5 });
  assert.deepEqual(statuses(r), [["milk", "adjusted", 1]]);
  assert.match(r.problems[0].reason, /quantity was set. Repeat/);
  // Cut to the limit, written, but the answer was lost.
  const cut = await update(fakeStore({ onPut: (a, cart) => { cart.set(a.id, a.quantity); throw new Unreachable("green"); } }), { few: 9 });
  assert.deepEqual([statuses(cut), cut.problems[0].reason], [[["few", "adjusted", 5]], "at most 5 can be ordered"]);
});

test("an amount that is in the cart but out of stock, or gone again, is no success", async () => {
  const late = (then: (cart: Map<string, number>) => void) => ({ onPut: (_: unknown, cart: Map<string, number>) => { then(cart); throw new NotAttempted(); } });
  const look = (line: CartLine) => (line.id === "bread" ? {} : { available: false as const });
  assert.deepEqual(statuses(await update(fakeStore({ look, ...late((cart) => cart.set("milk", 1)) }), { milk: 5 })), [["milk", "failed", 1]]);
  assert.deepEqual(statuses(await update(fakeStore({ cart: { milk: 2 }, ...late((cart) => cart.delete("milk")) }), { milk: 5 })), [["milk", "not_attempted", 0]]);
  // Cut to the limit, but it ran out meanwhile.
  assert.deepEqual(statuses(await update(fakeStore({ look }), { few: 9 })), [["few", "failed", 5]]);
});

test("a product with only a card price can be put into the cart", async () => {
  catalog.club = product("club", { price: undefined, priceWithCard: 4 });
  assert.deepEqual((await update(fakeStore(), { club: 1 })).problems, undefined);
});

test("every call ends within a minute", () => {
  // The last write ends while the check may still start requests.
  assert.ok(LOOKUP_MS < WRITE_MS && WRITE_MS + REQUEST_MS <= CHECK_MS && CHECK_MS + REQUEST_MS < 60_000);
  assert.ok(PRICING_MS < READ_MS && READ_MS + REQUEST_MS < 60_000);
  assert.ok(SIGNED_IN_MS + 30_000 < 60_000);
});

const memorySnapshots = () => {
  const saved: Cart[] = [];
  return { saved, snapshots: { read: () => [], save: (_: unknown, cart: Cart) => `id${saved.push(cart)}` } };
};

test("the cart is kept before and after a change, and only a real change offers undo", async () => {
  const { saved, snapshots } = memorySnapshots();
  const fake = fakeStore({ cart: { bread: 1 } });
  assert.equal((await update(fake, { milk: 3 }, { snapshots })).undo, "id1");
  assert.deepEqual(saved.map((c) => c.items.map((i) => [i.id, i.quantity])), [[["bread", 1]], [["bread", 1], ["milk", 3]]]);
  assert.equal((await update(fake, { milk: 3 }, { snapshots })).undo, undefined);
  assert.equal((await update(fake, { gone: 1 }, { snapshots })).undo, undefined);
  // Everything is held back, so nothing is written.
  assert.deepEqual(statuses(await update(fake, { gone: 1 }, { snapshots, replace: true })).map((s: any) => s[1]), ["failed", "not_attempted", "not_attempted"]);
  assert.equal(saved.length, 2);
  const refusing = fakeStore({ onPut: () => true });
  assert.equal((await update(refusing, { milk: 1 }, { snapshots })).undo, undefined);
});

test("replace removes everything else, but not before the new goods are in", async () => {
  const fake = fakeStore({ cart: { bread: 1, eggs: 2 }, aside: ["gone"], bags: { bag: 1 } });
  const r = await update(fake, { milk: 1 }, { replace: true });
  assert.deepEqual([[...fake.cart], fake.aside, fake.writes()], [[["milk", 1]], [], ["put milk 1", "remove bread,eggs,gone"]]);
  assert.deepEqual([r.done.map((d: any) => d.id), r.problems, r.otherItems], [["milk", "bread", "eggs", "gone"], undefined, undefined]);
  const failed = fakeStore({ cart: { bread: 1 } });
  assert.deepEqual(statuses(await update(failed, { gone: 1 }, { replace: true })), [["gone", "failed", 0], ["bread", "not_attempted", 1]]);
  assert.deepEqual([...failed.cart], [["bread", 1]]);
  assert.deepEqual((await update(fakeStore({ cart: {} }), {}, { replace: true })).done, []);
});

const earlier = (items: Record<string, number>, aside: string[] = []): Snapshot => ({
  id: "old", time: "", items: list(items).map((i) => ({ ...i, name: `Product ${i.id}` })), aside: aside.map((id) => ({ id, name: `Product ${id}` })),
});
const kept = (snapshot: Snapshot) => ({ read: () => [snapshot], save: () => "new" });

test("an earlier cart comes back: what was added since goes, what could not be saved stays", async () => {
  const fake = fakeStore({ cart: { milk: 1, loose: 3, few: 1 }, aside: ["gone"] });
  const snapshots = kept(earlier({ bread: 2, few: 1 }, ["loose", "gone", "eggs"]));
  // Saving the cart of now must not push out the one that is wanted.
  const save = mock.method(snapshots, "save");
  const r = await update(fake, {}, { restore: "old", snapshots });
  assert.equal((save.mock.calls[0]!.arguments as unknown[])[2], "old");
  assert.deepEqual([[...fake.cart], fake.aside], [[["loose", 3], ["few", 1], ["bread", 2]], ["gone"]]);
  // One that is no longer in the cart cannot be put back, and the user has to hear of it.
  assert.deepEqual([r.notRestored, r.undo, r.done.map((d: any) => d.id)], [["Product eggs"], "new", ["bread", "few", "milk"]]);
});

test("an amount that was in the cart comes back, whatever the step", async () => {
  const fake = fakeStore({ cart: {} });
  await update(fake, {}, { restore: "old", snapshots: kept(earlier({ box: 3, bananas: 2.5 })) });
  assert.deepEqual([...fake.cart], [["box", 3], ["bananas", 2.5]]);
  // The store sells 15 at once, though whole boxes of 6 make only 12.
  const most = fakeStore({ cart: {} });
  await update(most, {}, { restore: "old", snapshots: kept(earlier({ box: 15 })) });
  assert.deepEqual([...most.cart], [["box", 15]]);
  const more = fakeStore({ cart: {} });
  await update(more, {}, { restore: "old", snapshots: kept(earlier({ box: 16 })) });
  assert.deepEqual([...more.cart], [["box", 12]]);
});

test("the earlier cart is looked up under the lock, when the login can no longer change", async () => {
  const fake = fakeStore({ cart: { bread: 1 } });
  let saved = [earlier({ milk: 1 })];
  const switching: Lock = (_store, work) => ((saved = []), work());
  await assert.rejects(update(fake, {}, { restore: "old", snapshots: { read: () => saved, save: () => "new" }, lock: switching }), /no earlier cart "old" of green for this login/);
  assert.deepEqual(fake.writes(), []);
});

test("undo is the cart before the call, however many carts are kept, and a failed save after it changes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beldostavki-cart-"));
  try {
    const snapshots = createSnapshots(dir, () => "one");
    const fake = fakeStore({ cart: { bread: 1 } });
    const undos: string[] = [];
    for (let milk = 1; milk <= 30; milk++) {
      // Somebody else changes the cart between the calls, so each one adds two.
      fake.cart.set("eggs", milk);
      undos.push((await update(fake, { milk }, { snapshots })).undo);
    }
    const ids = () => snapshots.read("green").map((s) => s.id);
    assert.deepEqual(undos.slice(-10).filter((id) => !ids().includes(id)), []);
    // The oldest one that is kept: neither save of this call may push it out.
    const oldest = snapshots.read("green")[0]!;
    fake.cart.set("eggs", 99);
    const { undo } = await update(fake, {}, { restore: oldest.id, snapshots });
    assert.ok(ids().includes(oldest.id));
    assert.deepEqual(snapshots.read("green").find((s) => s.id === undo)!.items.map((i) => [i.id, i.quantity]), [["bread", 1], ["eggs", 99], ["milk", 30]]);
    // What the call left is there too, for when the browser copy of Green replaces it.
    assert.deepEqual(snapshots.read("green").at(-1)!.items.map((i) => [i.id, i.quantity]), [...fake.cart]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  let saves = 0;
  const r = await update(fakeStore(), { milk: 1 }, { snapshots: { read: () => [], save: () => (saves++ ? undefined : "first") } });
  assert.deepEqual([saves, r.undo, r.problems], [2, "first", undefined]);
});

test("an addition can be undone although another product ran out since", async () => {
  const ranOut = ({ id }: CartLine) => (id === "bread" ? { available: false as const } : {});
  catalog.bread = product("bread", { available: false });
  try {
    const undoEggs = async (fake: ReturnType<typeof fakeStore>, options: object) => statuses(await update(fake, {}, { snapshots: kept(earlier({ milk: 1, bread: 1 })), ...options }));
    const line = fakeStore({ cart: { milk: 1, bread: 1, eggs: 1 }, look: ranOut });
    assert.deepEqual([await undoEggs(line, { restore: "old" }), [...line.cart.keys()]], [[["bread", "failed", 1]], ["milk", "bread"]]);
    const aside = fakeStore({ cart: { milk: 1, eggs: 1 }, aside: ["bread"] });
    assert.deepEqual([(await undoEggs(aside, { restore: "old" })).map((s: any) => s[0]), [...aside.cart.keys()], aside.aside], [["bread"], ["milk"], ["bread"]]);
    // Gone from the cart, so what is there now stays.
    const gone = fakeStore({ cart: { milk: 1, eggs: 1 } });
    assert.deepEqual([await undoEggs(gone, { restore: "old" }), gone.writes()], [[["bread", "failed", 0], ["eggs", "not_attempted", 1]], []]);
    // Put back, but it ran out on the way: it was not in the cart before.
    catalog.bread = product("bread");
    const late = fakeStore({ cart: { milk: 1, eggs: 1 }, look: ranOut });
    assert.deepEqual([await undoEggs(late, { restore: "old" }), late.cart.has("eggs")], [[["bread", "failed", 1], ["eggs", "not_attempted", 1]], true]);
    // Other calls still hold back.
    for (const [changes, options] of [[{ milk: 1, bread: 1 }, { replace: true }], [{ bread: 1, eggs: 0 }, {}]] as const) {
      const other = fakeStore({ cart: { milk: 1, bread: 1, eggs: 1 }, look: ranOut });
      await update(other, changes, options);
      assert.deepEqual(other.writes().filter((w) => w.startsWith("remove")), []);
    }
  } finally {
    catalog.bread = product("bread");
  }
});

test("a product that the store no longer knows is named from the earlier cart", async () => {
  const snapshots = kept(earlier({ vanished: 1, lost: 1 }));
  const fake = fakeStore({ cart: { lost: 1 }, look: () => ({ name: "not sold in this store", available: false }) });
  const r = await update(fake, {}, { restore: "old", snapshots });
  assert.deepEqual(r.problems.map((p: any) => [p.id, p.name]), [["vanished", "Product vanished"], ["lost", "Product lost"]]);
});

test("weighed goods say how much they weigh together", async () => {
  const fake = fakeStore({ look: ({ id }) => (id === "bananas" ? { amount: "3.6 kg" } : {}) });
  assert.deepEqual((await update(fake, { bananas: 3, milk: 1 })).done.map((d: any) => d.amount), ["3.6 kg", undefined]);
});

test("the way to the checkout and the money are told only for a cart with goods", async () => {
  const shop = { checkout: "Sign in." } as unknown as AddressStore;
  const line = { id: "a", name: "A", quantity: 1 };
  const view = (cart: Partial<Cart>) => plain(forCheckout(shop, { items: [line], cartUrl: "", ...cart }));
  const delivery = { price: 5, freeFrom: 60 };
  assert.deepEqual(view({ goodsTotal: 40, delivery }), { deliveryPrice: 5, toFreeDelivery: 20, withDelivery: 45, checkout: "Sign in." });
  assert.deepEqual(view({ goodsTotal: 70, delivery }), { deliveryPrice: 0, withDelivery: 70, checkout: "Sign in." });
  assert.deepEqual(view({ goodsTotal: 40, delivery: { price: 0, minOrder: [79, 99] } }), { belowMinOrder: 39, checkout: "Sign in." });
  for (const unknown of [{ goodsTotal: 40, delivery: null }, { goodsTotal: 40 }, { delivery }]) assert.deepEqual(view(unknown), { checkout: "Sign in." });
  assert.deepEqual(view({ items: [], goodsTotal: 0, delivery }), {});
  const emptied = await update(fakeStore(), { bread: 0 });
  assert.deepEqual([emptied.checkout, emptied.withDelivery], [undefined, undefined]);
});
