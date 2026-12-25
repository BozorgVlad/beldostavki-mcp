# 3. `quantity` always means pieces, or packs of weighed goods

Date: 2026-12-24 · Status: accepted

## Context

For goods sold by weight Edostavka and Gippo count kilograms, Green counts packs. The old servers passed this on: `quantity: 2` meant two kilograms in one of them and two packs in another. In one server that would order the wrong amount.

## Decision

In every tool `quantity` is a number of pieces, or of packs for goods sold by weight. The adapter of each store converts it to what the site expects and back.

An unknown weight or size stays unknown. Goods sold by weight without a known pack are shown but cannot be put into a cart, and an unclear size such as "300-400 г" gives no price per kilogram.

## Why

- A pack is what the store really sells: 1.5 kg of bananas cannot be ordered if a pack is 1.2 kg.
- An agent has one rule to learn instead of one for each store.
- A wrong price per kilogram is worse than none, because it decides which product looks cheaper.

## Consequences

- Three bananas can become three packs by mistake. So answers about a cart also give `amount`, the weight of all packs together.
- Packs have a range, such as 0.8 to 1.5 kg, and stores count the sum from one number, often the largest. Such sums are marked `approx`, and a comparison gives the lowest possible sum when the range is known.
- Edostavka's own flag for weighed goods is wrong for some of them, so the unit of measure is used instead.
- The conversion was checked on the real carts of all three stores with two packs of bananas.
