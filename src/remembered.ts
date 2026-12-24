import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { replaceFile } from "./session.js";
import { STORES, type StoreName } from "./stores/types.js";

/** Ids of the same product in different stores. */
export type Same = Partial<Record<StoreName, string>>;

export interface Memory {
  read(): Same[];
  add(found: Same[]): void;
}

const touches = (a: Same, b: Same) => STORES.some((s) => a[s] !== undefined && a[s] === b[s]);

/** A new pair joins what is known about its products and replaces what contradicts it. */
export const merge = (known: Same[], found: Same[]) =>
  found.reduce<Same[]>((all, one) => {
    const old = all.filter((x) => touches(x, one));
    // Where the joined groups name two products, neither is certain.
    const agreed = STORES.flatMap((s) => {
      const ids = new Set(old.flatMap((x) => x[s] ?? []));
      return ids.size === 1 ? [[s, [...ids][0]]] : [];
    });
    return [...all.filter((x) => !old.includes(x)), { ...Object.fromEntries(agreed), ...one }];
  }, known);

/** Pairs that the agent marked as exact. Only store names and product ids. */
export function createMemory(file = join(homedir(), ".beldostavki-mcp", "matches.json")): Memory {
  const load = (): Same[] => {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(saved)) return [];
      return saved.map((x) => Object.fromEntries(STORES.flatMap((s) => (typeof x?.[s] === "string" ? [[s, x[s]]] : []))));
    } catch (e) {
      // No file yet, or a damaged one. Anything else, such as a locked file, must not end in writing over it.
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  return {
    read() {
      try {
        return load();
      } catch (e) {
        // The pairs only save the agent some work.
        console.error("Could not read the pairs", e);
        return [];
      }
    },
    add(found) {
      if (!found.length) return;
      try {
        // ponytail: two processes saving at the same moment lose one of the pairs; use the lock of part 3 if that matters.
        replaceFile(file, JSON.stringify(merge(load(), found)));
      } catch (e) {
        console.error("Could not save the pairs", e);
      }
    },
  };
}
