import { parseArgs } from "node:util";
import { STORES, type StoreName } from "./stores/types.js";

/** `--stores gippo,green` or `--stores=gippo,green`. All stores without it. */
export function parseStores(args: string[]): StoreName[] {
  const { stores } = parseArgs({ args, options: { stores: { type: "string" } } }).values;
  if (stores === undefined) return [...STORES];
  const names = stores.split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error(`--stores needs a list, for example --stores ${STORES.join(",")}.`);
  for (const name of names) if (!STORES.includes(name as StoreName)) throw new Error(`Unknown store "${name}". Known stores: ${STORES.join(", ")}.`);
  return STORES.filter((s) => names.includes(s));
}
