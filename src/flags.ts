import { parseArgs } from "node:util";
import { STORES, type StoreName } from "./stores/types.js";

export interface Flags {
  stores: StoreName[];
  /** Whether Infoprice may be asked for shelf prices. */
  shelfPrices: boolean;
}

/** `--stores gippo,green` or `--stores=gippo,green`: all stores without it. `--shelf-prices` turns on one more tool. */
export function parseFlags(args: string[]): Flags {
  const { stores, "shelf-prices": shelfPrices } = parseArgs({ args, options: { stores: { type: "string" }, "shelf-prices": { type: "boolean", default: false } } }).values;
  if (stores === undefined) return { stores: [...STORES], shelfPrices };
  const names = stores.split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error(`--stores needs a list, for example --stores ${STORES.join(",")}.`);
  for (const name of names) if (!STORES.includes(name as StoreName)) throw new Error(`Unknown store "${name}". Known stores: ${STORES.join(", ")}.`);
  return { stores: STORES.filter((s) => names.includes(s)), shelfPrices };
}
