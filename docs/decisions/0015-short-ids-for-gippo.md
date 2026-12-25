# 15. Short ids for Gippo products

Date: 2026-12-25 · Status: accepted

## Context

Gippo identifies a product by 36 random characters. The other two stores use short numbers. The ids of all found products are in the context, and the agent writes them again for a comparison or a cart.

## Decision

The model gets `g` and up to 8 digits, computed from the long id, so the same product always has the same one. A local file, `gippo-ids.txt`, leads back to the long id.

## Why

- On 2026-12-24 this was measured on one search and rejected: it saved 1% of the tokens.
- On the answers of a real session a day later it saved 20% of the tokens of the searches and was the largest single saving. The decision was turned round.
- An id computed from the long one is the same in every client and on every day. Numbers given out in order would not be.
- The file is needed because the short id cannot be computed back.

## Consequences

- An id that is not in the file is refused, and the agent has to search again. This happens on another computer or after the file was deleted. Remembered pairs with Gippo goods are then not recognised either, until a search has shown them again.
- Two products can get the same short id. The second one then keeps its long id. If two processes gave it out at the same moment, it means neither of them.
- The file only grows. Nothing removes old lines.
