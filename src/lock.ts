import { createServer, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Busy, NotAttempted } from "./errors.js";
import { sessions } from "./session.js";
import { createSnapshots } from "./snapshots.js";
import type { StoreName } from "./stores/types.js";

const RETRY_MS = 100;
/** Locks held by this process. On systems other than Windows there is no more than that. */
const held = new Set<string>();

/**
 * Claude, Pi and T3 each start their own server, and Green replaces the whole cart on every write.
 * Only one process can own a named pipe, and Windows takes it away from a process that died.
 */
async function openPipe(name: string): Promise<Server | undefined> {
  const pipe = createServer((client) => client.destroy());
  try {
    await new Promise<void>((resolve, reject) => pipe.once("error", reject).listen(`\\\\.\\pipe\\beldostavki-mcp-${name}`, resolve));
    return pipe;
  } catch (e) {
    if (["EADDRINUSE", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw e;
  }
}

/** Runs the work while nobody else changes the cart, the address or the login of this store. */
export async function withLock<T>(store: StoreName, work: () => Promise<T>, { waitMs = 15_000, signal, name = store }: { waitMs?: number; signal?: AbortSignal; name?: string } = {}): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    if (signal?.aborted) throw new NotAttempted();
    if (!held.has(name)) {
      held.add(name);
      let pipe: Server | undefined;
      try {
        if (process.platform === "win32") pipe = await openPipe(name);
        if (pipe || process.platform !== "win32") return await work();
      } finally {
        if (pipe) await new Promise((resolve) => pipe!.close(resolve));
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
export async function saveLogin(store: StoreName, login: string, wanted: () => boolean = () => true, { save = (value: string) => {
  sessions[store].save(value);
  createSnapshots().clear(store);
}, name = store as string } = {}) {
  await withLock(store, async () => {
    if (wanted()) save(login);
  }, { waitMs: 60_000, name });
}
