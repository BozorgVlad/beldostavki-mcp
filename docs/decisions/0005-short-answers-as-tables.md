# 5. Short answers: only useful fields, as text tables

Date: 2026-12-24, extended 2026-12-25 · Status: accepted

## Context

Search results take most of the context, much more than the tool definitions. In the old Gippo server a third of an answer was links.

## Decision

- A field stays only if it helps to choose a product or prevents a mistake. Links, stock and the full card are in `get_product`.
- The number of products is not cut to save tokens. The agent asks for 1 to 30 per query, 10 by default, and for further pages.
- Searches, carts, orders, comparisons and cart changes are answered with lines and tables that name the fields once. Product cards, addresses, logins and errors of a whole call stay JSON.
- A change of a cart returns what changed and the new total, not the whole cart.

## Why

- The first proposal was 5 products per query and a limit of 400 tokens. It was rejected: useless text is the problem, not the number of products.
- Measured on one search with 139 products: JSON 11,502 tokens, JSON with rows instead of objects 9,953, a text table 8,023. Two models answered 19 questions about JSON and about the table without a mistake.

## Consequences

- With [short ids](0015-short-ids-for-gippo.md) and each product listed once per answer, the calls of one real session shrank by about 30%.
- Text from a site could look like another row. Line breaks and `|` in it are replaced.
- A program that calls the server gets text to parse instead of JSON. The server is made for agents.
- The delivery address is returned only by the address tools.
