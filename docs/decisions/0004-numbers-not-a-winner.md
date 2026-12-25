# 4. Compare what the buyer pays, and name no winner

Date: 2026-12-24, delivery and equal amounts added 2026-12-25 · Status: accepted

## Context

"Where is my list cheaper?" is the main question. Stores lack some goods, sell other pack sizes and have different delivery terms. The first version compared the prices of goods only. In real use the difference between stores was so small that a delivery could outweigh it.

## Decision

`compare_basket` does the arithmetic and returns numbers. The agent draws the conclusion.

- Stores are compared over the goods they share, once for the same goods only and once with substitutes, with sums recounted to equal amounts.
- Delivery prices, free delivery and minimum orders are counted when the site gives them. An unknown price is left out and said, never shown as free.
- `split` gives the cheapest way found to buy the whole list, in one or more stores. `singleStore` shows one store alone and what it lacks.

## Why

- The first idea was to name the cheapest store and rule out incomplete carts. The review of the design dropped it, because delivery prices are not known everywhere.
- A sum over different goods or smaller packs makes the store that lacks more look cheaper.
- `singleStore` exists because a trifle sold in one place can force a second delivery. The server does not judge what is a trifle.

## Consequences

- `split` is not always the cheapest way. Goods are moved to reach a free delivery or a minimum order one store at a time. Against a full search on random realistic lists it missed the best way in about 2% of cases, by 3.12 BYN at most. Before that step it was 35%.
- Loyalty card prices are shown but not used in the split.
- Not counted: bags, and Gippo's extra price for orders above 20 kg.
- An agent can still draw a wrong conclusion from right numbers. The tool description tells it what to say to the user.
