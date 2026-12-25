# 10. Tests use fake sites, live writes need consent

Date: 2026-12-24 · Status: accepted

## Context

The sites have no test accounts. A mistake would damage a real cart, and many requests can get the server blocked. But the sites are not documented, so fake answers alone prove little.

## Decision

- `npm test` never reaches a store. The tests replace the network with fake sites that answer in the format of the real ones, without personal data, and use a home folder of their own where files are written.
- Reading is checked by hand on the live sites.
- A write to a real cart needs the owner's consent each time, for named products. The cart is compared before and after.
- Orders are never placed, and the delivery slot is never changed.

## Why

- Writing to Edostavka was to stay switched off until it had been checked live. The check passed on the same day, so it was enabled from the start.
- To learn whether the tests notice anything, mistakes were put into the code on purpose. This showed gaps, which got tests of their own. Thousands of random cart changes with lost answers also ran against sites in memory.

## Consequences

- Checked live in all three stores: adding, repeating and removing a piece and two packs of weighed goods. In Gippo also `restore`.
- Not checked live: switching the address, `replace`, amounts above a store's limit, signing in to Gippo and Green through this server, and [Edostavka's new sign-in page](0021-edostavka-on-our-own-page.md).
- When a site changes, the tests stay green. Only real use shows it. A missing required field is an error, not a zero, so that such a change is noticed.
