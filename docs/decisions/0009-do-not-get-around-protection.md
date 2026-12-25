# 9. Never get around a store's protection: stop, wait, ask less

Date: 2026-12-24 · Status: amended by [22](0022-pass-the-check-as-given.md)

Amended by [22](0022-pass-the-check-as-given.md): the site's check for programs is now completed as given, by sending back the cookie the page hands out, instead of being refused. The pause, the pacing and the memory decided here still stand.

## Context

Edostavka sometimes answers programs with a browser check or a refusal. The old server took that for a lost login: it asked the user to sign in and went on asking, up to 60 requests for a list of 20 products.

## Decision

The server does not try to pass such a check. It forges no cookies or headers, does not pose as a browser and names itself in the `User-Agent`.

- A page instead of data means a block, never a lost login. The store gets no more requests in that call, and the answer says why.
- After a block, Edostavka is left alone for one hour. The time is in a file, so all clients wait together.
- Edostavka gets one request at a time, at least half a second apart. The same search is answered from memory for 5 minutes.

## Why

- Getting around the check breaks with every change of it and could cost the user their account. The only reliable way in would be official access from the store.
- Pacing and memory were first to wait until the cause was known, since memory can show an old price. They were added because too many requests were the likely cause. It was never proved.
- Pause, pacing and memory are for Edostavka only, because only Edostavka blocked the server. So it has an HTTP client of its own, and a review advised against merging it with the other one.

## Consequences

- Edostavka can be missing for an hour or longer while it opens in a browser. A block came back on 2026-12-25. The other stores go on working.
- If the first request after the pause is refused, the hour starts again.
- Half a second is counted in each process, so several clients together ask more often.
- Prices of a repeated search can be up to 5 minutes old. Carts are never answered from memory.
