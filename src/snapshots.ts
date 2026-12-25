import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { replaceFile } from "./session.js";
import type { Cart, StoreName } from "./stores/types.js";

/** A cart as it was before a change. */
export interface Snapshot {
  id: string;
  /** Minsk time. */
  time: string;
  goodsTotal?: number | undefined;
  items: { id: string; name: string; quantity: number }[];
  /** Goods that were in the cart but out of stock. */
  aside: string[];
}
export interface Snapshots {
  read(store: StoreName): Snapshot[];
  /** Gives the id of the saved cart, or undefined when it could not be saved. */
  save(store: StoreName, cart: Cart): string | undefined;
  /** Another account may have signed in, and it must not get this cart. */
  clear(store: StoreName): void;
}

const KEPT = 10;
const minskTime = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk", dateStyle: "short", timeStyle: "short" });

/** One file for each store, written only under the lock of that store. */
export function createSnapshots(dir = join(homedir(), ".beldostavki-mcp")): Snapshots {
  const fileOf = (store: StoreName) => join(dir, `carts-${store}.json`);
  const read = (store: StoreName): Snapshot[] => {
    try {
      const saved: unknown = JSON.parse(readFileSync(fileOf(store), "utf8"));
      return Array.isArray(saved) ? saved.filter((s) => typeof s?.id === "string" && Array.isArray(s.items) && Array.isArray(s.aside)) : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read the earlier carts", e);
      return [];
    }
  };
  return {
    read,
    save(store, cart) {
      const snapshot: Snapshot = {
        id: Date.now().toString(36),
        time: minskTime.format(new Date()),
        goodsTotal: cart.goodsTotal,
        // A line without a quantity could not be put back.
        items: cart.items.flatMap(({ id, name, quantity }) => (quantity ? [{ id, name, quantity }] : [])),
        aside: (cart.unavailable ?? []).map((i) => i.id),
      };
      try {
        replaceFile(fileOf(store), JSON.stringify([...read(store), snapshot].slice(-KEPT)));
        return snapshot.id;
      } catch (e) {
        console.error("Could not save the cart before the change", e);
        return undefined;
      }
    },
    clear: (store) => rmSync(fileOf(store), { force: true }),
  };
}
