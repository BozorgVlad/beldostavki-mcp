import { homedir } from "node:os";
import { join } from "node:path";
import { orElse, readJson, replaceFile } from "./session.js";
import { STORES, type StoreName } from "./stores/types.js";

/** Ids of the same product in different stores. */
export type Same = Partial<Record<StoreName, string>>;

export interface Memory {
  read(): Same[];
  /** Adds pairs, and forgets the groups that hold a wrong one. */
  change(found: Same[], wrong: Same[]): void;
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

/** Without the groups that hold a wrong pair. What else was joined to it is no more certain. */
export const apart = (known: Same[], wrong: Same[]) => known.filter((group) => !wrong.some((pair) => STORES.every((s) => pair[s] === undefined || pair[s] === group[s])));

/** Pairs that the agent marked as exact. Only store names and product ids. */
export function createMemory(file = join(homedir(), ".beldostavki-mcp", "matches.json")): Memory {
  const load = (): Same[] => {
    const saved = readJson(file);
    return Array.isArray(saved) ? saved.map((x) => Object.fromEntries(STORES.flatMap((s) => (typeof x?.[s] === "string" ? [[s, x[s]]] : [])))) : [];
  };
  return {
    read: () => orElse("Could not read the pairs", [], load),
    change(found, wrong) {
      if (!found.length && !wrong.length) return;
      // ponytail: two processes saving at the same moment lose one of the pairs; use the lock if that matters.
      orElse("Could not save the pairs", undefined, () => replaceFile(file, JSON.stringify(merge(apart(load(), wrong), found))));
    },
  };
}
