import { parseArgs } from "node:util";
import { STORES, type StoreName } from "./stores/types.js";

export interface Flags {
  stores: StoreName[];
  shelfPrices: boolean;
}

/** `--stores gippo,green` or `--stores=gippo,green`: all stores without it. `--shelf-prices` turns on one more tool. */
export function parseFlags(args: string[]): Flags {
  const { values } = parseArgs({
    args,
    options: { stores: { type: "string" }, "shelf-prices": { type: "boolean", default: false } },
  });
  const { stores, "shelf-prices": shelfPrices } = values;
  if (stores === undefined) return { stores: [...STORES], shelfPrices };
  const names = stores.split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error(`--stores needs a list, for example --stores ${STORES.join(",")}.`);
  const unknown = names.find((name) => !STORES.includes(name as StoreName));
  if (unknown) throw new Error(`Unknown store "${unknown}". Known stores: ${STORES.join(", ")}.`);
  return { stores: STORES.filter((s) => names.includes(s)), shelfPrices };
}
