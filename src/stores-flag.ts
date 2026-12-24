import { STORES, type StoreName } from "./stores/types.js";

/** `--stores gippo,green` or `--stores=gippo,green`. All stores without it. */
export function parseStores(argv: string[]): StoreName[] {
  const [flag, value, ...rest] = argv.flatMap((a) => (a.startsWith("--stores=") ? ["--stores", a.slice("--stores=".length)] : [a]));
  if (flag === undefined) return [...STORES];
  if (flag !== "--stores" || rest.length) throw new Error(`Unknown argument "${flag === "--stores" ? rest[0] : flag}". Use --stores ${STORES.join(",")}.`);
  const names = (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error(`--stores needs a list, for example --stores ${STORES.join(",")}.`);
  for (const name of names) if (!STORES.includes(name as StoreName)) throw new Error(`Unknown store "${name}". Known stores: ${STORES.join(", ")}.`);
  return STORES.filter((s) => names.includes(s));
}
