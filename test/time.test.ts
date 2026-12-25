import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { within } from "../src/time.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a time limit survives garbage collection, also one inside another", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const outer = within(1_000, new AbortController().signal);
  const inner = within(60_000, outer);
  for (let i = 0; i < 5; i++) {
    collect();
    await sleep(10);
  }
  assert.equal(outer.aborted, false);
  await sleep(1_100);
  assert.deepEqual([outer.aborted, inner.aborted], [true, true]);
});

test("a cancelled call ends the time at once", () => {
  const call = new AbortController();
  const signal = within(60_000, call.signal);
  call.abort();
  assert.equal(signal.aborted, true);
});
