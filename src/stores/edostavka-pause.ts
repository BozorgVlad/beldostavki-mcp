import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessions } from "../session.js";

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

export function savePause(until: number, file = PAUSE_FILE) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, String(until));
  } catch (e) {
    // This process still remembers the pause.
    console.error("Could not save the pause", e);
  }
}
