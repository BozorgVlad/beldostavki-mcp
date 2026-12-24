import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { LABEL, LoginRequired, ShopError } from "./errors.js";
import type { StoreName } from "./stores/types.js";

export interface Session {
  readonly dir: string;
  readonly file: string;
  /** Read on every call, so a new login works without a restart. */
  read(): string | undefined;
  save(value: string): void;
}

/** A login goes into a header: refuse anything that could add another header or cookie. */
export const VALID: Record<StoreName, RegExp> = {
  edostavka: /^[\w-]+$/,
  gippo: /^[\w.|~+/=-]+$/,
  green: /^[\w.-]+=[\w.%+/=-]+(; [\w.-]+=[\w.%+/=-]+)*$/,
};

export function createSession(store: StoreName, file: string, valid: RegExp): Session {
  return {
    dir: dirname(file),
    file,
    read() {
      let value: string;
      try {
        value = readFileSync(file, "utf8").trim();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
      if (value && !valid.test(value)) throw new LoginRequired(store);
      return value || undefined;
    },
    save(value) {
      if (!valid.test(value)) throw new ShopError(`${LABEL[store]} returned a login in an unknown format. The site may have changed.`);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      // A new file replaces the old one, so loose permissions are not inherited.
      const fresh = `${file}.${process.pid}.new`;
      writeFileSync(fresh, value, { mode: 0o600 });
      renameSync(fresh, file);
    },
  };
}

/** The same files as in the three separate servers, so nobody has to sign in again. */
export const sessions: Record<StoreName, Session> = {
  edostavka: createSession("edostavka", join(homedir(), ".edostavka-mcp", "token"), VALID.edostavka),
  gippo: createSession("gippo", join(homedir(), ".gippo-market-mcp", "token"), VALID.gippo),
  green: createSession("green", join(homedir(), ".greendostavka-mcp", "session"), VALID.green),
};
