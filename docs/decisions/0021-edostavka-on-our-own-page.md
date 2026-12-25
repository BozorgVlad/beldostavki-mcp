# 21. Edostavka: sign in on our own page, the window only for the address

Date: 2026-12-25 · Status: accepted

## Context

Gippo and Green sign in on a [local page](0012-login-stays-out-of-the-model.md), Edostavka in [a window of its site](0013-edostavka-in-a-browser-window.md). The window needs Chrome or Edge and is a second way to learn. The site's own login turned out to be two plain requests, one for the number and one for the code, and no captcha was seen.

## Decision

Edostavka uses the same local page. The window opens only when the account has no delivery address, or when the user chooses it on the page.

## Why

- All three stores now sign in alike, in the user's usual browser.
- Page, SMS limits and protection were already shared by Gippo and Green, so little code was added.
- The window stays, because the address still has to be set on the site, and because the page may fail.
- The site's check for programs is completed as given, as in [22](0022-pass-the-check-as-given.md). If the site still refuses, the login ends and the usual [pause](0009-do-not-get-around-protection.md) starts.

## Consequences

- The phone number and the code now go through the server on their way to Edostavka, as for the other two. They are not stored and not shown to the model.
- The requests come from the server and not from a browser, so a block that stops searches stops the login too.
- The sign-in page was tried on the live site on 2026-12-26, with a real SMS and an account that has an address: the code was accepted, the new login was saved and the cart was read with it. The site showed no check for programs then, so a sign-in that meets the check ([22](0022-pass-the-check-as-given.md)) is tested against a fake site only.
- An account without an address still needs Chrome or Edge.
