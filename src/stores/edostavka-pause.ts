import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orElse, replaceFile, sessions } from "../session.js";

/** How long the site is left alone after it blocked us. */
export const PAUSE_MS = 60 * 60_000;
export const PAUSE_FILE = join(sessions.edostavka.dir, "blocked-until");

/** A file, because every MCP client starts its own server and all of them must wait. */
export function readPause(file = PAUSE_FILE): number {
  try {
    const until = Number(readFileSync(file, "utf8"));
    // A damaged file or a wrong clock must not block the store for years.
    return until <= Date.now() + PAUSE_MS ? until : 0;
  } catch {
    return 0;
  }
}

/** If it cannot be saved, this process still remembers the pause. */
export function savePause(until: number, file = PAUSE_FILE) {
  orElse("Could not save the pause", undefined, () => replaceFile(file, String(until)));
}
