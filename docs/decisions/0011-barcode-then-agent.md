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
- InfoPrice.by finds Evroopt prices by barcode, but its product numbers are not Edostavka's and its prices are from physical stores. It was looked at again on 2026-12-26, with the same result. Since then it answers another question, what the shelf costs: see [23](0023-shelf-prices-from-infoprice.md).
  - It is alive: 127,044 products, one shop in Minsk for each chain, most prices two to five days old and some older.
  - Its prices are mostly right. In a small sample of milk, oil and buckwheat, paired by name, 11 of 14 were equal to those of Gippo and 7 of 8 to those of Green. The rest differed by 6 to 9% in Gippo and by 0.01 in Green.
  - Edostavka's prices are not those of the Evroopt shelf, so these cannot stand in for its own. Of 95 goods paired by name, 71 were dearer in Edostavka, 5 equal and 19 cheaper, with a median of 11% dearer. Dairy was steadily 10 to 15% dearer, tea and crisps more, and coffee mostly equal or cheaper. One shop, prices three to four days older.
  - The search takes a barcode, but the answer has neither the barcode nor Edostavka's product number. Goods would still have to be matched by name.

## Consequences

- A wrong `exact` pick is remembered. A later one replaces it, pairs whose known size or percentage differ are not saved, and the name of a found product is always shown.
- Store codes for weighed goods are not barcodes and are ignored.
- "Nothing similar" only means that nothing passed the rules. The agent has to search before it says that a store lacks something.
