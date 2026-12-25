# 2. Few tools with a `store` parameter, reads apart from writes

Date: 2026-12-24 · Status: accepted

## Context

In many clients the tool definitions are in the context of every conversation, and studies show that an agent chooses worse among many tools. The clients also ask for permission tool by tool.

## Decision

- One set of tools for all stores, ten at the moment, with a parameter `store` or `stores`.
- Searches, comparisons, carts and past orders cover all enabled stores by default. A change always needs the name of one store.
- Reading and changing are separate tools with the matching MCP hints.
- Input schemas are flat, without `anyOf`, `oneOf` or `$ref`.
- Names, descriptions and input schemas together have a limit in characters, checked by a test.

## Why

- A set of tools for each store was the state before: 22 tools, many of them alike.
- With a default store, an agent could fill the wrong cart.
- With reads apart, a client can allow them once and ask only before a change.
- Some clients reject schemas with `anyOf` and the like. Which ones was not recorded.

## Consequences

- The limit was 8,000 characters, then 9,200, and is 9,700 since 2026-12-25. Each time new functions needed the room. It is almost used up, so a new function should extend an existing tool or shorten another text.
- A client cannot allow changes in one store only: the permission is for `update_cart` as a whole. `--stores` is the way to do that.
- Rules that a schema cannot say, such as "`restore` goes alone", are checked in the code and answered with an error.
- `compare_basket` was marked read-only at first. Since 2026-12-25 it is not, because it saves product pairs on the computer, so a client may ask before it.
