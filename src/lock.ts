import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Busy, NotAttempted, ShopError } from "./errors.js";
import { sessions } from "./session.js";
import type { StoreName } from "./stores/types.js";

const RETRY_MS = 100;
/** Locks held by this process. */
const held = new Set<string>();
type Release = () => void | Promise<void>;

/** Node.js has no name for this flag of macOS: open the file and lock it in one step. */
const O_EXLOCK = 0x20;

const isTaken = (e: unknown, codes: string[]) => codes.includes((e as NodeJS.ErrnoException).code ?? "");

async function listen(path: string): Promise<Release | undefined> {
  const server = createServer((client) => client.destroy());
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
    return () => new Promise((resolve) => server.close(() => resolve()));
  } catch (e) {
    if (isTaken(e, ["EADDRINUSE", "EACCES"])) return undefined;
    throw e;
  }
}

/** The file stays: if it were deleted, one process could lock the old file and another a new one. */
function lockFile(file: string): Release | undefined {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // Without O_NONBLOCK the whole server would stand still until the lock is free.
    const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600);
    return () => closeSync(fd);
  } catch (e) {
    if (isTaken(e, ["EAGAIN"])) return undefined;
    console.error("Could not open the lock file", e);
    throw new ShopError(`The lock file ${file} cannot be opened, so nothing was changed. Tell the user to check the permissions of this file and its folder.`);
  }
}

/**
 * Claude, Pi and T3 each start their own server, and Green replaces the whole cart on every write.
 * Each of these locks has one owner, and the system takes it away from a process that died.
 * Undefined when another process has it.
 */
async function acquire(name: string): Promise<Release | undefined> {
  switch (process.platform) {
    case "win32":
      return listen(`\\\\.\\pipe\\beldostavki-mcp-${name}`);
    case "darwin":
      return lockFile(join(homedir(), ".beldostavki-mcp", `${name}.lock`));
    case "linux":
      // An abstract socket has no file. All users share these names.
      return listen(`\0beldostavki-mcp-${process.getuid?.()}-${name}`);
    default:
      return () => {};
  }
}

/** Runs the work while nobody else changes the cart, the address or the login of this store. */
export async function withLock<T>(
  store: StoreName,
  work: () => Promise<T>,
  { waitMs = 15_000, signal, name = store }: { waitMs?: number; signal?: AbortSignal; name?: string } = {},
): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    if (signal?.aborted) throw new NotAttempted();
    if (!held.has(name)) {
      held.add(name);
      let release: Release | undefined;
      try {
        release = await acquire(name);
        if (release) return await work();
      } finally {
        await release?.();
        held.delete(name);
      }
    }
    if (Date.now() >= until) throw new Busy(store);
    await sleep(RETRY_MS);
  }
}

/**
 * Waits for a running change of the cart, so that one change never uses two accounts.
 * The login may be given up during that wait, so `wanted` is asked last.
 */
export async function saveLogin(
  store: StoreName,
  login: string,
  wanted: () => boolean = () => true,
  { save = sessions[store].save, name = store as string } = {},
) {
  await withLock(store, async () => {
    if (wanted()) save(login);
  }, { waitMs: 60_000, name });
}
