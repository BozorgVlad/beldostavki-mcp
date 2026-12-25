import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const FULL = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface Ids {
  /** The id for the model. */
  short(full: string): string;
  /** The site's id, or undefined when this one was never given out. */
  full(id: string): string | undefined;
}

/**
 * Gippo's ids are 36 characters of noise and were a fifth of the tokens of a search. The model gets "g" and up to
 * 8 digits instead, always the same for one product. The file lets another process or a later day read them back.
 */
export function createShortIds(file = join(homedir(), ".beldostavki-mcp", "gippo-ids.txt")): Ids {
  const known = new Map<string, string>();
  let unsaved: string[] = [];

  const load = () => {
    try {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const [, id, full] = /^(g\d{1,8}) (\S+)$/.exec(line) ?? [];
        if (!id || !FULL.test(full!)) continue;
        // Two processes gave it to two products at the same moment: it means neither of them any more.
        known.set(id, (known.get(id) ?? full) === full ? full! : "");
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read the short ids", e);
    }
  };
  const save = () => {
    const lines = unsaved.join("");
    unsaved = [];
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, lines, { mode: 0o600 });
    } catch (e) {
      // They still work until this process ends.
      console.error("Could not save the short ids", e);
    }
  };

  const short = (full: string) => {
    const id = `g${createHash("sha1").update(full).digest().readUInt32BE() % 100_000_000}`;
    // Another process may have given it to another product. One look is enough for all products of an answer.
    if (!known.has(id) && !unsaved.length) load();
    const owner = known.get(id);
    if (owner === undefined) {
      known.set(id, full);
      // One write for all products of an answer, before the answer is sent.
      if (!unsaved.length) queueMicrotask(save);
      unsaved.push(`${id} ${full}\n`);
    }
    // Two products with one short id: the second keeps its long one.
    return owner === undefined || owner === full ? id : full;
  };
  return {
    short,
    full(id) {
      // Another process may have given it out.
      if (!known.has(id)) load();
      // One product must not have two ids, or a cart could not be compared with what was asked.
      return known.get(id) || (FULL.test(id) && short(id) === id ? id : undefined);
    },
  };
}
