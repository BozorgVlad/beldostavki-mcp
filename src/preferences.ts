import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ShopError } from "./errors.js";
import { orElse, replaceFile } from "./session.js";
import { clean } from "./stores/shared.js";
import { STORES, type StoreName } from "./stores/types.js";

/** The user agreed to get `takeId` in the store `take` when they want `id` of `store`. Not true the other way round. */
export interface Substitute {
  store: StoreName;
  id: string;
  take: StoreName;
  takeId: string;
  /** How many of it for one of the wanted product. */
  times: number;
}
export interface Saved { rules: string[]; substitutes: Substitute[] }
export interface Preferences {
  /** Never fails: a comparison is worth more than what is remembered for it. */
  read(): Saved;
  /** The same, but fails like `change`: for the user who asks what is saved. */
  readAll(): Saved;
  /** Fails when the file cannot be written, because the user was promised that it is kept, or when it is damaged: writing would lose what the user has there. */
  change(edit: (saved: Saved) => Saved): Saved;
}

export const MAX_RULES = 30;
const isStore = (value: unknown): value is StoreName => STORES.includes(value as StoreName);

/** Undefined when it is not JSON. */
function readFile(file: string): unknown {
  try {
    // Editors on Windows may put a byte order mark before the text.
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    if (e instanceof SyntaxError) return undefined;
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

function asSubstitute(value: Partial<Substitute> | null | undefined): Substitute | undefined {
  if (!value) return undefined;
  const { store, id, take, takeId } = value;
  const times = Number(value.times);
  if (!isStore(store) || !isStore(take) || typeof id !== "string" || typeof takeId !== "string" || !(times > 0)) return undefined;
  return { store, id, take, takeId, times };
}

/** What the user wants in every client: rules in their own words, and substitutes they agreed to. */
export function createPreferences(file = join(homedir(), ".beldostavki-mcp", "preferences.json")): Preferences {
  /** `whole` accepts no loss of what the user has written there. */
  const load = (whole: boolean): Saved => {
    const saved = readFile(file);
    const isObject = typeof saved === "object" && saved !== null && !Array.isArray(saved);
    const { rules = [], substitutes = [] } = (isObject ? saved : {}) as { rules?: unknown; substitutes?: unknown };
    const isIntact = Array.isArray(substitutes) && Array.isArray(rules) && rules.every((rule) => typeof rule === "string");
    if (!isObject || (whole && !isIntact)) {
      throw new ShopError(
        `${file} is damaged: it has to be a JSON object with a list of texts in rules, and a list in substitutes. ` +
          "Nothing was saved and the file was left as it is. " +
          "Ask the user to correct it, or to rename it and start without the old rules and substitutes, and then repeat the call.",
      );
    }
    const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
    return {
      // More or longer ones than the tool takes are the user's own work, and are not cut.
      rules: list(rules).flatMap((rule) => (typeof rule === "string" ? (clean(rule, 2_000) ?? []) : [])),
      substitutes: list(substitutes).flatMap((value) => asSubstitute(value) ?? []),
    };
  };
  return {
    read: () => orElse("Could not read the preferences", { rules: [], substitutes: [] }, () => load(false)),
    readAll: () => load(true),
    change(edit) {
      // ponytail: two processes changing it at the same moment lose one of the changes; use the lock if that matters.
      const saved = edit(load(true));
      replaceFile(file, JSON.stringify(saved, null, 1));
      return saved;
    },
  };
}

/** Adds and removes rules. One to remove has to be given as it is written. */
export function editRules(rules: string[], add: string[], remove: string[]): string[] {
  const unknown = remove.filter((rule) => !rules.includes(rule));
  if (unknown.length) {
    throw new ShopError(`There is no rule "${unknown[0]}". Give it exactly as in the list: ${rules.join("; ") || "it is empty"}.`);
  }
  const kept = rules.filter((rule) => !remove.includes(rule));
  const added = add.flatMap((rule) => clean(rule, 200) ?? []);
  const edited = [...new Set([...kept, ...added])];
  if (add.length && edited.length > MAX_RULES) {
    throw new ShopError(`There can be ${MAX_RULES} rules at most. Ask the user which ones to remove or join.`);
  }
  return edited;
}
