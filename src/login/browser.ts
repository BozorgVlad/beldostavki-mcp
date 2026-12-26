import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { ShopError, WindowClosed } from "../errors.js";

interface Reply { id: number; result?: unknown; error?: { message: string } }

function usualPlaces(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { folders: (string | undefined)[]; programs: string[] } {
  if (platform === "win32") {
    return {
      folders: [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA],
      programs: ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"],
    };
  }
  if (platform === "darwin") {
    return {
      folders: ["/Applications", join(homedir(), "Applications")],
      programs: ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    };
  }
  return {
    folders: ["/usr/bin"],
    programs: ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"],
  };
}

export function browserPaths(platform = process.platform, env = process.env): string[] {
  const { folders, programs } = usualPlaces(platform, env);
  const knownFolders = folders.filter((folder): folder is string => Boolean(folder));
  return programs.flatMap((program) => knownFolders.map((folder) => join(folder, program)));
}

function findBrowser(): string {
  const found = [process.env.CHROME_PATH, ...browserPaths()].find((path) => path && existsSync(path));
  if (!found) throw new ShopError("Chrome or Edge was not found. Set its path in the CHROME_PATH variable.");
  return found;
}

function startBrowser(profile: string, args: string[]): ChildProcess {
  const flags = [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check"];
  try {
    return spawn(findBrowser(), [...flags, ...args], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e instanceof ShopError) throw e;
    throw new ShopError(`Could not start the browser: ${(e as Error).message}`);
  }
}

/**
 * Starts a browser controlled over a private pipe. Unlike a debugging port, a
 * pipe is closed to other processes, and the browser exits when we do.
 */
export function openBrowser(profile: string, args: string[]) {
  const child = startBrowser(profile, args);
  // The browser reads commands from descriptor 3 and answers on descriptor 4.
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const waiting = new Map<number, (reply: Reply) => void>();
  let startError: Error | undefined;
  const closed = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", (e) => {
      startError = e;
      resolve();
    });
  });
  for (const stream of [input, output]) stream.on("error", () => {});

  let buffer = "";
  output.setEncoding("utf8").on("data", (chunk: string) => {
    const messages = (buffer + chunk).split("\0");
    buffer = messages.pop()!;
    for (const raw of messages) {
      const reply: Reply = JSON.parse(raw);
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });

  let lastId = 0;
  async function send<T>(method: string, params: object = {}): Promise<T> {
    const id = ++lastId;
    const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    input.write(`${JSON.stringify({ id, method, params })}\0`);
    const answer = await Promise.race([
      reply,
      closed.then(() => "closed" as const),
      sleep(15_000, "silent" as const, { ref: false }),
    ]);
    waiting.delete(id);
    if (answer === "closed" && startError) throw new ShopError(`Could not start the browser: ${startError.message}`);
    if (answer === "closed") throw new WindowClosed();
    if (answer === "silent") throw new ShopError("The browser is not responding.");
    if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
    return answer.result as T;
  }

  return {
    send,
    async close() {
      input.write(`${JSON.stringify({ id: ++lastId, method: "Browser.close" })}\0`);
      await Promise.race([closed, sleep(5_000, undefined, { ref: false })]);
      child.kill();
    },
  };
}
