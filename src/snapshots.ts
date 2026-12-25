import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { replaceFile, sessions } from "./session.js";
import type { Cart, StoreName } from "./stores/types.js";

/** A cart as it was before or after a change. */
export interface Snapshot {
  id: string;
  /** Minsk time. */
  time: string;
  goodsTotal?: number | undefined;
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

/** One file for each store, written only under the lock of that store. */
export function createSnapshots(dir = join(homedir(), ".beldostavki-mcp"), ownerOf: (store: StoreName) => string = loginMark): Snapshots {
  const fileOf = (store: StoreName) => join(dir, `carts-${store}.json`);
  const load = (store: StoreName): (Snapshot & { owner: string })[] => {
    try {
      const saved: unknown = JSON.parse(readFileSync(fileOf(store), "utf8"));
      const owner = ownerOf(store);
      return Array.isArray(saved) ? saved.filter((s) => s?.owner === owner && typeof s.id === "string" && Array.isArray(s.items) && Array.isArray(s.aside)) : [];
    } catch (e) {
      // Anything else, such as a locked file, must not end in writing over it.
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  return {
    read(store) {
      try {
        return load(store).map(({ owner, ...snapshot }) => snapshot);
      } catch (e) {
        console.error("Could not read the earlier carts", e);
        return [];
      }
    },
    save(store, cart, keep) {
      try {
        const old = load(store);
        const canReturn = (i: Cart["items"][number]) => Boolean(i.quantity) && i.available !== false;
        const items = cart.items.filter(canReturn).map(({ id, name, quantity }) => ({ id, name, quantity: quantity! }));
        const aside = [...(cart.unavailable ?? []), ...cart.items.filter((i) => !canReturn(i))].map(({ id, name }) => ({ id, name }));
        const last = old.at(-1);
        // Calls that change nothing must not push out the carts that matter.
        if (last && JSON.stringify([last.items, last.aside]) === JSON.stringify([items, aside])) return last.id;
        let id = Date.now();
        while (old.some((s) => s.id === id.toString(36))) id++;
        const snapshot = { id: id.toString(36), owner: ownerOf(store), time: minskTime.format(new Date()), goodsTotal: cart.goodsTotal, items, aside };
        const kept = old.filter((s, i) => s.id === keep || i > old.length - KEPT);
        replaceFile(fileOf(store), JSON.stringify([...kept, snapshot]));
        return snapshot.id;
      } catch (e) {
        console.error("Could not save the cart", e);
        return undefined;
      }
    },
  };
}
