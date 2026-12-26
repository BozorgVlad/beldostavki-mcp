import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { orElse, readJson, replaceFile, sessions } from "./session.js";
import type { Cart, CartLine, StoreName } from "./stores/types.js";

export interface Snapshot {
  id: string;
  /** Minsk time. */
  time: string;
  goodsTotal?: number;
  items: { id: string; name: string; quantity: number }[];
  /** Goods that cannot be put back, because they were out of stock or without a known quantity. */
  aside: { id: string; name: string }[];
}
export interface Snapshots {
  /** Only the carts of the login that is saved now. */
  read(store: StoreName): Snapshot[];
  /** Gives the id of the saved cart, or undefined when it could not be saved. The cart `keep` is not pushed out. */
  save(store: StoreName, cart: Cart, keep?: string): string | undefined;
}

/** For ten changes: each adds the cart after it, and the one before it when somebody else changed the cart meanwhile. */
const KEPT = 20;
const minskTime = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk", dateStyle: "short", timeStyle: "short" });

/** Another account must never get this cart. The login itself is not written down. */
const loginMark = (store: StoreName) => createHash("sha256").update(sessions[store].read() ?? "").digest("hex").slice(0, 16);

type Content = Pick<Snapshot, "items" | "aside">;
function contentOf(cart: Cart): Content {
  const canReturn = (line: CartLine) => Boolean(line.quantity) && line.available !== false;
  const stuck = cart.items.filter((line) => !canReturn(line));
  return {
    items: cart.items.filter(canReturn).map(({ id, name, quantity }) => ({ id, name, quantity: quantity! })),
    aside: [...(cart.unavailable ?? []), ...stuck].map(({ id, name }) => ({ id, name })),
  };
}
const isSame = (a: Content, b: Content) => JSON.stringify([a.items, a.aside]) === JSON.stringify([b.items, b.aside]);

/** The time, moved on while an earlier cart has the same id. */
function freeId(taken: string[]): string {
  let id = Date.now();
  while (taken.includes(id.toString(36))) id++;
  return id.toString(36);
}

/** One file for each store, written only under the lock of that store. */
export function createSnapshots(dir = join(homedir(), ".beldostavki-mcp"), ownerOf: (store: StoreName) => string = loginMark): Snapshots {
  const fileOf = (store: StoreName) => join(dir, `carts-${store}.json`);
  const load = (store: StoreName): (Snapshot & { owner: string })[] => {
    const saved = readJson(fileOf(store));
    if (!Array.isArray(saved)) return [];
    const owner = ownerOf(store);
    return saved.filter((s) => s?.owner === owner && typeof s.id === "string" && Array.isArray(s.items) && Array.isArray(s.aside));
  };
  return {
    read: (store) => orElse("Could not read the earlier carts", [], () => load(store).map(({ owner, ...snapshot }) => snapshot)),
    save: (store, cart, keep) =>
      orElse("Could not save the cart", undefined, () => {
        const old = load(store);
        const content = contentOf(cart);
        const last = old.at(-1);
        // Calls that change nothing must not push out the carts that matter.
        if (last && isSame(last, content)) return last.id;
        const snapshot = {
          id: freeId(old.map((s) => s.id)),
          owner: ownerOf(store),
          time: minskTime.format(new Date()),
          goodsTotal: cart.goodsTotal,
          ...content,
        };
        const kept = old.filter((s, i) => s.id === keep || i > old.length - KEPT);
        replaceFile(fileOf(store), JSON.stringify([...kept, snapshot]));
        return snapshot.id;
      }),
  };
}
