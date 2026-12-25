# 7. End every call within a minute, and say what was not done

Date: 2026-12-24 · Status: accepted

## Context

Some clients give up on a call after about 60 seconds. Adding 50 new products to Gippo could take 152 requests. If the client gives up while the server goes on writing, nobody knows what is in the cart.

## Decision

- Reading starts no request after 45 seconds, writing none after 35. The check of the cart after a write starts none after 48. One request has 10 seconds.
- Looking up products before a write takes at most 15 seconds, pricing a list 30, so that a slow store leaves time for the rest.
- What was not reached is returned as `not_attempted`. Repeating the call goes on from there.
- A write without an answer is never repeated by the server. If the cart does not show it, its status is `unknown`.

## Why

- The longest lists cannot fit into a minute, so a call has to be able to stop cleanly.
- A request that timed out may still have been carried out by the store. The old servers called that `failed`, which invited the agent to write it again.
- Gippo and Green were read one request at a time at first, and two searches sent together took 41 seconds. Since 2026-12-25 they get up to three reads at once, which was 2.4 to 2.7 times faster. Writes go one by one, and so do all requests to Edostavka.

## Consequences

- A long list may need several calls. The descriptions tell the agent to repeat them.
- The cart is read again even if the client has cancelled the call.
- The time limit is a timer of its own in `src/time.ts`. The shorter way, `AbortSignal.timeout` inside `AbortSignal.any`, can be collected as garbage in Node.js 22, and then the limit never comes.
- The three lanes for Gippo and Green are given out in turn, so a slow request can hold up another while a lane is free.
