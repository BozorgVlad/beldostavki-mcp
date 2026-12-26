# 18. A substitute needs the user's approval, and it is remembered

Date: 2026-12-25 · Status: accepted

## Context

In the first real comparison many goods had no exact match in another store. The agent chose substitutes by hand, and a single one of them made most of the difference in price. Nothing that the user had agreed to or ruled out was kept for the next time.

## Decision

- The server never replaces a product by itself. It marks each substitute and says how it differs in amount, percentage or brand.
- The split takes a substitute on its price only if the user has approved it. Without approval it is used only where nothing else is sold. Since 2026-12-26 that holds for `similar` too: the agent chooses the word, and could pass by the approval with it.
- With `approved` on an item, the choice is kept in `preferences.json` for that product and store, in one direction only.
- `shopping_rules` keeps lasting wishes in the user's own words, such as "only roasted cashews". Searches, comparisons and past orders start with them.

## Why

- Whether a substitute is good is a matter of taste. The server knows brand and size, not whether nuts are raw.
- The rules are plain sentences that the server does not interpret. The agent understands them, and nobody has to design fields for every wish.
- A local file is shared by all clients on the computer. The memory of one client would not be.

## Consequences

- That substitutes are shown before they are written to a cart is only an instruction in the tool description. The code cannot check that the user was asked.
- The tool takes 30 rules at most, and all of them are repeated in many answers.
- A damaged file is never written over, since it may hold rules typed by hand. Changes fail until it is repaired.
