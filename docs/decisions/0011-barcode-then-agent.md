# 11. Match goods by barcode, then let the agent decide and remember it

Date: 2026-12-24 · Status: accepted

## Context

To compare stores, the server has to know which goods are the same. Gippo and Green give barcodes. Edostavka gives none: product cards had no code, and its search found nothing for four codes from Gippo.

## Decision

For an item without a pick in a store, the server looks in this order:

1. a pair that was confirmed before;
2. the barcode, between Gippo and Green, only if the codes are equal;
3. a substitute the user has [approved](0018-substitutes-only-with-approval.md);
4. up to three candidates by brand, size and percentage, such as fat.

Candidates are never counted in a sum. The agent picks one by name. Goods picked as `exact` in two or more stores are remembered in a local file of store names and product ids.

## Why

- The rule by brand, size, percentage and words was tried on 165 Green products, with barcodes as the answer. It named a single product 52 times and was right 46 times. The mistakes were mostly another variety of the same brand, which a reader of the name sees at once. So the server offers and does not decide.
- People buy the same goods again, so confirmed pairs make later comparisons exact.
- Nutrition facts were tried too: often missing, and equal for different flavours.
- InfoPrice.by finds Evroopt prices by barcode, but its answer has neither the barcode nor Edostavka's product number, and its prices are from physical stores. They cannot stand in for Edostavka's own: of 95 goods paired by name on 2026-12-26, 71 were dearer in Edostavka, 5 equal and 19 cheaper, by 11% in the median. Dairy was steadily 10 to 15% dearer, coffee mostly equal or cheaper. Since then it is used for shelf prices only: see [23](0023-shelf-prices-from-infoprice.md).

## Consequences

- A wrong `exact` pick is remembered. A later one replaces it, and picking the same product as `similar` or `substitute` forgets the pair and all that was joined to it, since nobody knows which part was right. Pairs whose known size, number of pieces or percentage differ are not saved, and the name of a found product is always shown.
- Store codes for weighed goods are not barcodes and are ignored.
- "Nothing similar" only means that nothing passed the rules. The agent has to search before it says that a store lacks something.
