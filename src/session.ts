import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { LoginRequired, ShopError } from "./errors.js";
import { LABEL, type StoreName } from "./stores/types.js";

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

/** A new file replaces the old one, so nobody reads half a file. Windows ignores the modes: there the home folder protects it. */
export function replaceFile(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const fresh = `${file}.${process.pid}.new`;
  try {
    writeFileSync(fresh, value, { mode: 0o600 });
    renameSync(fresh, file);
  } catch (e) {
    // Another program may hold the old file open. A login must not stay behind under a name nobody deletes.
    rmSync(fresh, { force: true });
    throw e;
  }
}

export function createSession(store: StoreName, file: string): Session {
  const valid = VALID[store];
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
      replaceFile(file, value);
    },
  };
}

/** The same files as in the three separate servers, so nobody has to sign in again. */
export const sessions: Record<StoreName, Session> = {
  edostavka: createSession("edostavka", join(homedir(), ".edostavka-mcp", "token")),
  gippo: createSession("gippo", join(homedir(), ".gippo-market-mcp", "token")),
  green: createSession("green", join(homedir(), ".greendostavka-mcp", "session")),
};
