# 13. Edostavka: sign in on the store's site in a separate window

Date: 2026-12-24 · Status: replaced by [21](0021-edostavka-on-our-own-page.md)

## Context

Edostavka changes a cart only if the account has a delivery address, and the server has no tool to add one. The old `edostavka-mcp` already opened a browser window for both, the login and the address.

## Decision

The window was taken over from `edostavka-mcp`. The server starts Chrome or Edge with a temporary profile and opens the store's login page. The user signs in and sets the address there. The server waits for the cookie with the login, saves it, closes the window and deletes the profile.

## Why

- The user signs in on the real site, so the server never handles the phone number or the code.
- Login and address are done in one place.
- The browser is controlled over a private pipe. The first version used a debugging port without a password, which other programs on the computer could have read.

Why Edostavka did not get a page of our own from the start, as Gippo and Green did, was not recorded.

## Consequences

- It needs Chrome or Edge, or their path in `CHROME_PATH`.
- It is another way to sign in than in the other two stores, with code of its own.
- The window itself is not covered by tests, only the logic around it.
- While the window is open, the server asks the site whether the login works. In the old server it did so every 3 seconds, which may have helped to cause a block. Now it is every 10 seconds.
- The window still exists for the address and as a second way to sign in.
