#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { LoginAttempt } from "./login/attempt.js";
import { loginEdostavka, removeOldProfiles } from "./login/edostavka.js";
import { SMS_SITES, smsLogin } from "./login/sms.js";
import { createServer } from "./server.js";
import { parseStores } from "./stores-flag.js";
import { Edostavka } from "./stores/edostavka.js";
import { Gippo } from "./stores/gippo.js";
import { Green } from "./stores/green.js";
import type { StoreName } from "./stores/types.js";

/** Aborted when this process is asked to stop, so a login window does not outlive it. */
const stopping = new AbortController();
const shops = { edostavka: new Edostavka(), gippo: new Gippo(), green: new Green() };
const attempts: Record<StoreName, LoginAttempt> = {
  edostavka: new LoginAttempt((onUrl, switching) => loginEdostavka(stopping.signal, switching, onUrl)),
  gippo: new LoginAttempt((onUrl) => smsLogin(SMS_SITES.gippo, stopping.signal, onUrl)),
  green: new LoginAttempt((onUrl) => smsLogin(SMS_SITES.green, stopping.signal, onUrl)),
};

let enabled: StoreName[];
try {
  enabled = parseStores(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
// The client ends the session by closing stdin.
process.stdin.once("end", () => stopping.abort());
serveStdio(() => createServer(enabled, shops, attempts));
// Without retries, so that a locked file does not delay the first answer; the next login tries again.
if (enabled.includes("edostavka")) removeOldProfiles(0);
