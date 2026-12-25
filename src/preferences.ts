import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ShopError } from "./errors.js";
import { replaceFile } from "./session.js";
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
  /** Fails when the file cannot be written, because the user was promised that it is kept, or when it is damaged: writing would lose what the user has there. */
  change(edit: (saved: Saved) => Saved): Saved;
}

export const MAX_RULES = 30;
const isStore = (value: unknown): value is StoreName => STORES.includes(value as StoreName);

/** What the user wants in every client: rules in their own words, and substitutes they agreed to. */
export function createPreferences(file = join(homedir(), ".beldostavki-mcp", "preferences.json")): Preferences {
  const load = (): Saved => {
    let saved: any = {};
    try {
      // Editors on Windows may put a byte order mark before the text.
      saved = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (e) {
      if (e instanceof SyntaxError) saved = undefined;
      else if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
      throw new ShopError(`${file} is damaged: it is not a JSON object. Nothing was saved and the file was left as it is. Ask the user to correct it, or to rename it and start without the old rules and substitutes, and then repeat the call.`);
    }
    const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
    return {
      rules: list(saved.rules).flatMap((rule) => (typeof rule === "string" ? (clean(rule, 200) ?? []) : [])).slice(0, MAX_RULES),
      substitutes: list(saved.substitutes).flatMap((s) =>
        isStore(s?.store) && isStore(s.take) && typeof s.id === "string" && typeof s.takeId === "string" && s.times > 0 ? [{ store: s.store, id: s.id, take: s.take, takeId: s.takeId, times: Number(s.times) }] : [],
      ),
    };
  };
  return {
    read() {
      try {
        return load();
      } catch (e) {
        console.error("Could not read the preferences", e);
        return { rules: [], substitutes: [] };
      }
    },
    change(edit) {
      // ponytail: two processes changing it at the same moment lose one of the changes; use the lock if that matters.
      const saved = edit(load());
      replaceFile(file, JSON.stringify(saved, null, 1));
      return saved;
    },
  };
}

/** Adds and removes rules. One to remove has to be given as it is written. */
export function editRules(rules: string[], add: string[], remove: string[]): string[] {
  const unknown = remove.filter((rule) => !rules.includes(rule));
  if (unknown.length) throw new ShopError(`There is no rule "${unknown[0]}". Give it exactly as in the list: ${rules.join("; ") || "it is empty"}.`);
  const kept = [...new Set([...rules.filter((rule) => !remove.includes(rule)), ...add.flatMap((rule) => clean(rule, 200) ?? [])])];
  if (kept.length > MAX_RULES) throw new ShopError(`There can be ${MAX_RULES} rules at most. Ask the user which ones to remove or join.`);
  return kept;
}
