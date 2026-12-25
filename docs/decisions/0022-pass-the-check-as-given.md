# 22. Pass the site's check for programs as given, and pause when it fails

Date: 2026-12-25 · Status: accepted

## Context

[9](0009-do-not-get-around-protection.md) decided that the server never tries to pass the site's check: a page instead of data was a block, and Edostavka was left alone for an hour. On 2026-12-25 that left the store unreachable for everyone, guest and signed in alike, because the site shows the check to every program. So the check was read. It is a small page with one script: it looks at the browser it runs in, sets a cookie named `hg-security` to a value that is already in the page, and reloads. The value is not computed — the one calculation in the script is thrown away. The API then answers only visitors that send that cookie beside their `apiToken`. The check is a handshake the site offers, not a secret to break.

## Decision

The server completes the handshake by sending back the cookie the page hands out, without running the page's script, and invents nothing:

- It reads the check page, takes the `hg-security` value from it, and sends that value and the cookies of the first answer back to the home page. The home page then hands out a session, as it hands one to any visitor.
- The cookie is kept while it is good — the site sets it for two minutes — and is sent beside the token to the API.
- Nothing is forged: no invented calculation, no browser headers, no posing as a browser. The `User-Agent` still names this server.
- A page without the cookie, a refusal, or HTTP 429 is still a block. The pause, the pacing and the memory of [9](0009-do-not-get-around-protection.md) stand unchanged.

## Why

- The handshake is what a visitor's browser does, so it is the site's own way in, not a way around it. It was verified against the live site on 2026-12-25: a guest search returned real prices.
- Refusing to complete it left Edostavka unusable for everyone while the site kept the check for all programs.
- The pause and the pacing stay, so a site that changes its mind still gets one request at a time, and an hour of quiet after a refusal.

## Consequences

- Guests can search Edostavka again, where it had been blocked since 2026-12-24. This was verified live on 2026-12-25.
- **Requests with a saved login and the sign-in are not tried on the live site yet.** They pass the same check and are tested against a fake site only. The value they send comes from the handshake of a new visitor, not from their own session. If the site ties the value to the session, they will end in a block and the pause.
- The handshake depends on the check staying as it was. If the site begins to verify the calculation, or changes the cookie, the pages will carry no usable value, and the server will block and pause as before. It will not retry forever.
- The check cookie is short-lived, so about every two minutes of steady use a request meets an expired cookie. The check is passed again and the request repeated, which costs a few extra requests. All of it is paced like the rest.
- This is still not official access. A store may treat a program that completes its handshake as a bot regardless, and the hour of pause is the fallback. The risk named in [9](0009-do-not-get-around-protection.md) remains: requests with a saved login pass the check too, and the store could close the user's account for it.
