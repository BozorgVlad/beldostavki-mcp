# beldostavki-mcp: design

This document describes how the server works: its rules, its safeguards, what was found out about the stores and what was checked on their live sites. Why the main choices were made is in [decisions](decisions/README.md). How to install and use the server is in the [README](../README.en.md).

## Purpose

One local MCP server for three grocery deliveries: Edostavka (Evroopt's online store), Gippo and Green. It lets an agent:

- search all stores at once, or only the ones the user named;
- fill the cart of one chosen store;
- compare the cost of a shopping list across stores fairly;
- spend no context on fields that do not help it choose.

The server runs on the user's computer and talks to its client over stdio. It never places or pays for an order.

## Language

Code, comments, docs, tool descriptions, field names, enum values and error messages are in English. Product names, descriptions and reviews stay as the store wrote them. Search queries are in Russian, because the stores' search expects it, and the tool description says so. The local sign-in page is in Russian.

## Tools

Store names: `edostavka`, `gippo`, `green`. Tool descriptions state that Evroopt (Евроопт) means `edostavka`.

| Tool | Input | Stores |
|---|---|---|
| `search_products` | `queries`, `stores?`, `limit?`, `page?`, `sort?` | all by default |
| `get_product` | `store`, `id` | one |
| `compare_basket` | `items`, `stores?`, `find?` | all by default |
| `get_shelf_prices` | `store`, `items`, `allChains?` | one, required; only with `--shelf-prices` |
| `get_cart` | `stores?`, `earlier?` | all by default |
| `update_cart` | `store`, and `items`, `replace` or `restore` | one, required |
| `get_orders` | `stores?`, `last?` | all by default |
| `shopping_rules` | `add?`, `remove?` | none |
| `login` | `store`, `switchAccount?` | one, required |
| `get_delivery_address` | `store` | `gippo` or `green` |
| `set_delivery_address` | `store`, `savedId` | `gippo` or `green` |

- Writes have no default store.
- Reads and writes are separate tools, so a client can allow reads without prompting. `readOnlyHint` and `destructiveHint` are set per tool.
- A product id is always a string. The server checks its format for the given store.
- Gippo's ids have 36 characters, so the model gets a short one, `g` and up to 8 digits, always the same for a product. `~/.beldostavki-mcp/gippo-ids.txt` leads back to the long one. An id that is not there is refused, and the agent searches again. If two products would get the same short id, the second keeps its long one.
- Schemas are flat, without `anyOf`, `oneOf` or `$ref`, because some clients reject them.
- Names, descriptions and input schemas of all tools together stay under 9,700 characters, because they are in the context of every conversation. `get_shelf_prices`, which is off by default, may add 1,700. A test checks both.

Full clears and removals during replace or restore need an accepted MCP form with the removal box checked. The server checks the cart again before writing. Without form support the call fails before any write.

### Connecting a single store

By default the server serves all three stores. `--stores` takes a comma-separated list and limits it:

```bash
claude mcp add --scope user edostavka -- beldostavki-mcp --stores edostavka
```

The `store` and `stores` values then list only the enabled stores, and the descriptions name no others. Tools that make no sense are not registered: `compare_basket` needs two stores, the two delivery address tools need Gippo or Green. An unknown store name stops the server with a clear error.

## Signing in

- `login` opens a one-time page on `127.0.0.1` in the user's own browser. The user types the phone number and the SMS code there, the server passes them to the store and keeps only the login. The page takes Belarusian mobile numbers only. Gippo's page also asks for the consent that the site requires.
- A call waits 30 seconds at most and then answers `waiting` with the address of the page. The next call joins the same login. A login ends after 10 minutes, five wrong codes, or a block.
- **Edostavka.** The code belongs to the visitor's session that asked for it (`POST sms-send` with `phone`, then `POST sms-verification/<code>`). The site either signs that session in or gives another one. A browser window with the site itself opens when the account has no delivery address, or when the user picks it on the page. If the login is already saved and only the address is missing, that window opens at once, signed in. It uses a temporary browser profile, and only the `apiToken` cookie is kept. The login is saved as soon as it works, so closing the window before an address is set does not lose it. A block during the login ends it and starts the usual pause.
- `login` with `switchAccount` opens the page although a login is saved. If what ended is a login from before the call, the answer says so. The old login stays until the new one works. Without `switchAccount` and with a working login, the answer says that no window was opened.
- Logins are kept in `~/.edostavka-mcp/token`, `~/.gippo-market-mcp/token` and `~/.greendostavka-mcp/session`, the same files that the three earlier servers use. They are read on every call, so a new login works without a restart.

## Search

The server does not cut the number of products to save tokens. The agent chooses `limit`: 1 to 30 per query per store, 10 by default, and uses `page` for more. One call takes up to 20 queries. `total` reports how many products the store found. Results are grouped by store, then by query.

A long list across three stores can exceed the result size Claude Code accepts by default, so `search_products` and `compare_basket` declare a higher limit with `anthropic/maxResultSizeChars`.

The answer of `search_products` is text, not JSON: one table per store, with the field names in its first line and a heading for each query. A product that several queries find is listed once, and later queries name its id. Measured on 139 products: 8,023 tokens instead of 11,502. Two models answered 19 questions about each format without a mistake.

Carts, past orders, comparisons and changes of a cart are text too: `name: value` lines and tables. Product cards, addresses, logins and errors of a whole call are JSON.

The description asks for short queries, brand and variety. Of 27 products of a real order, such queries had the right one among the first five 26 times, long ones with size and type 22 times (2026-12-25).

Search needs no login. Without a login or an address, prices come from the store's default location and the response carries a note. In `search_products` and `compare_basket` it says once per store that prices and stock may differ at the user's address, and asks the agent to offer a login or an address before it says what the store has or picks goods to compare. Neither is required. In the first use without this advice, 7 goods picked in Gippo as a guest were not available at the user's address.

### Sorting and ratings

`sort` is `relevance` (default), `cheap`, `expensive`, `rating` or `popular`.

| | Edostavka | Gippo | Green |
|---|---|---|---|
| `cheap`, `expensive` | yes | no | yes |
| `rating`, `popular` | yes | no | no |
| Rating in search results | yes | yes, if the product has any | no |
| Reviews in `get_product` | yes | no | no |

- A store that does not support the requested sort returns its normal order with `sortApplied: relevance`. The server never pretends to have sorted.
- A rating always comes with its count. The tool description says that one or two ratings mean almost nothing.
- Each store's ratings come from its own buyers, so they are not directly comparable across stores.

## What responses contain

Every field must help choose a product or prevent a mistake. Empty values are omitted.

| Response | Kept | Dropped |
|---|---|---|
| Search | `id`, `name`, `price`, `priceWithCard`, `oldPrice`, `per` (if kg), `pack`, `packPrice`, `size`, `unitPrice`, `minQuantity` and `step` (if above 1), `rating`, `ratingCount`, `adultsOnly`, `available: false` | link, stock, `available: true`, gross weight unless no size is known |
| Search, brand | only if the name does not include it | repeated brand |
| Product card | the fields of a search result, link, `maxQuantity`, description, storage, manufacturer, country, and what the store has of ingredients, nutrition, shelf life and reviews | the site's internal fields, names of reviewers |
| Cart | `id`, `name`, `quantity`, `amount` of weighed goods, `sum`, `approx`, `size`, `unitPrice`, goods that ran out, bags, totals, delivery terms and what they mean for this cart, `cartUrl`, `checkout` | other product card fields, the user's address |
| Orders | the rules of the user, `date`, `kind`, `status`, `goodsTotal`, products with `id`, `name` and `quantity` in cart units | receiver, address, phone, bags in Gippo and Green |
| `update_cart` | `done`, `removed` and `problems` for the requested products, `otherChanges`, the number of `otherItems`, `unavailable`, new total, delivery terms and what they mean for this cart, `cartUrl`, `checkout`, `undo` | the full cart |

The store name and notes appear once per store, not on every product.

`price` is always what a buyer pays without a loyalty card, and `priceWithCard` is the card price.

The user's address is returned only by the address tools, without entrance and intercom code. `last` in `get_orders` is 1 to 8 per store, 3 by default. Cancelled orders keep their status, so they are not taken for purchases.

Guideline: at most 80 tokens per product on average in search results. The table takes 58 on average over the three stores. A test checks the field set and the table.

## Units

`quantity` always means pieces, or packs for goods sold by weight.

- **Edostavka.** A product is sold by weight when `quantityInfo.measure === "кг"`. Do not trust `soldByWeight`: it is `false` for potatoes. The site receives `quantity × division` kilograms; reading back is `quantityInBasket / division`. Both are rounded, because 3 × 2.6 and 18.2 / 2.6 are not exact in floating point. `division` is looked up before writing. `startOrderFrom` can differ from `division`, so the minimum is converted and returned separately. For pieces `division` is the step.
- **Gippo.** A product is sold by weight when `short_name_uom` is `КГ`. The site receives `quantity × pass_scales_step` kilograms. Its limit is in kilograms too.
- **Green.** The site itself counts packs of `weightStep` grams, but gives the limit of weighed goods in grams.

A pack can be a range: "2.5 - 2.6 кг", "0,8-1,5кг". Stores compute the sum from a single number, often the maximum, so the server returns that sum with `approx: true`. When the range is known, a cart line shows it, and `compare_basket` adds `sumMin` for the lightest pack.

Sums are rounded to whole kopecks. A product sold by weight with no known step is shown but cannot be added to the cart.

The price per kilogram or litre comes from the store where it can be trusted:

- **Edostavka.** `measurePrice` has two formats: the product card and the cart return text (`Цена за 1 кг. 9,20 р.`), which is parsed into a number and a unit; search returns a bare number (`10.03`) without a unit. For some goods that number is per gram, so it is used only when it is within five times of what the price and the size give.
- **Gippo.** The site's own number is for the card price, so it is used only for goods without one.
- **Green** gives none.

Otherwise the server computes it, and only when the size is clear. Litres are never converted to kilograms. Gross weight (`grossKg`) is never used for this. An unclear size yields no unit price rather than a guess: `300г/170г`, a range such as `300-400 г` or `1-1,5 л`, or a number that may be thousands, such as `1 500 г`. Only after `№5`, `3 в 1` or the end of a code, such as `41/50 330 г`, is the next number known to be a size of its own.

## compare_basket

### Input

Up to 50 items. For each one the agent passes the products it picked, one or more, at most one per store:

```json
{
  "stores": ["edostavka", "gippo", "green"],
  "items": [
    {
      "name": "молоко 2,5%",
      "picks": [
        { "store": "gippo", "id": "g67776370", "quantity": 2, "match": "exact" },
        { "store": "edostavka", "id": "149747", "quantity": 2, "match": "similar" }
      ]
    }
  ]
}
```

Each pick has its own quantity because pack sizes differ between stores. `match` is `exact`, `similar` or `substitute`. The agent sets it and the server echoes it back. `exact` means the same product: brand, variety and size all agree.

### What the server returns

The server reports numbers and never names a winner. The agent explains the result to the user.

For each store:

- `note` when prices and stock are not those of the user's address, as in the [search](#search), also if the login is refused only while candidates are looked for;
- `lines`: `item`, `id`, `quantity`, `match`, `sum`, `sumWithCard` if it differs, and the total weight or volume in `amount` if known. A product that the server found itself also has its `name` and `source`;
- `goodsTotal` without a loyalty card, and `goodsTotalWithCard` if it differs. There is no total without lines, because zero would look like a price;
- `goodsTotalMin` if some packs have a weight range;
- `deliveryPrice` and `withDelivery`, what the user pays, when the terms are known. `belowMinOrder` is what the usual delivery still needs; if the express one takes the order, its price is used and `express` says so. `someSlotsNeed` is what the dearest slot still needs, `toFreeDelivery` what is left to a free delivery. An unknown price is left out, never shown as free;
- on a line that is not the wanted product, `differs`: another amount, percentage or brand, and `sumSameAmount`, its sum recounted to the wanted amount. The wanted product is the first exact pick of the item. Raw or roasted cannot be told from the fields, so the description asks the agent to say what a name leaves open;
- `stopped` with the reason, if the store blocked us or went silent in the middle. It gets no more requests in this call;
- as separate lists: `notPicked` items with their `candidates` or with the reason why they were not looked for; `nothingSimilar`, the names of the items that were looked for in vain; `unavailable` items with the reason, such as `at most 2 can be ordered`; `failed` items whose price could not be read, with the status `failed` or `not_attempted`;
- `delivery`: only what the store itself supplied, otherwise `null`, with the reason in `deliveryUnknown`. The price does not depend on what is in the cart now.

For the whole call:

- `compared`: for every two stores, and for all three, the sums over the items that each of them has: a row `same` with items picked as exact everywhere, and a row `with substitutes`. Sums are recounted to the wanted amount when all amounts are known, so a smaller pack does not look cheaper. `amountsUnknown` names the items where they are not;
- `split`: the cheapest way found to buy the list, with delivery and minimum orders, without card prices. Every group of stores that has all the items is tried; at equal prices the smaller one wins. A `similar` product or a `substitute` that the user approved, before or in this call, competes on price like the exact goods; one that nobody approved is ignored unless nothing else exists. `substitutes` of a store names the items that are not exact there. At equal prices and as many deliveries the exact goods win. Prices are compared by equal amounts, so the goods total can exceed that of one store. A store where so little cannot be ordered is used only if there is no other way. Stores without a known delivery price are named in `deliveryUnknown`, and as few of them as possible are used, whatever the prices of the goods. `amountsUnknown` names the items whose offers could not be recounted to one amount. Goods are moved between the stores to reach a free delivery or a minimum order when that saves more than they cost there. Up to 8,192 combinations are also checked exhaustively. Larger searches use the heuristic alone and can miss the optimum;
- `singleStore` in `split`: what one store alone would cost, and what is `missing` there or is sold there only as a substitute that nobody approved (`onlySubstitute`), because a trifle sold in one place can force a second delivery. It is the store with the most items, the cheapest among equals. It is given when the split needs several deliveries, or when another store is cheaper even if what it lacks cost as much as in the split. The delivery is not in its price if `deliveryUnknown` names it. The server does not judge what is a trifle.

Bags are never part of goods totals.

### Finding the same product in another store

If an item has no pick in one of the requested `stores`, the server looks for the same product there, in this order (with `find` false without the last one, and the missing items are named in `notPicked`):

1. **Remembered pair.** The user's list repeats, so confirmed pairs are kept (see below). Marked `source: remembered`.
2. **Barcode**, between Gippo and Green only. Marked `source: barcode`.
3. **Approved substitute.** The user agreed to it before. Marked `source: approved` and `match: substitute`, with as many packs for one wanted product as the user approved.
4. **Candidates by attributes.** One search in the target store, filtered by brand, size and percentage. Up to 3 products are returned in `candidates`, with the fields of a search result. The names that share the most words come first. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.

A found product that cannot be ordered is listed in `unavailable`, and the search goes on. The first two are priced like a pick, with the same number of packs and the `match` of the pick they were found by. A remembered product sold by weight gets as many packs as come closest to the wanted weight. The lookups run after the picks are priced. Pricing has 30 seconds of the call, so a slow store leaves the others time to look.

**Barcode rules**

- A match counts only if the barcode on the found product is equal. The search of both stores is loose, and Green's corrects queries.
- A product that Green found by a barcode is remembered in memory. The next time its price is read again, with all such products in one request, and only a product that is missing there is searched for again.
- One comparison reads the Green account, address and store once. Carts and writes read them every time.
- Only codes of 8, 12, 13 or 14 digits are used. In-store codes are not: 13 digits starting with 2 (or 14 starting with 02), and 8 digits starting with 0 or 2.
- Goods sold by weight never match a piece.

**Attribute rules**

- Goods sold by weight are offered for a wanted piece only if the brand matches, after pieces with as many shared words. They are never counted or remembered as the same.
- An empty list, `nothingSimilar`, means only that nothing passed these rules. The description tells the agent to search that store before it says that the store has none.
- Wanted goods sold by weight need only the main word of the name, because most have no brand; other stores may sell them in bags.
- The query is the first word of the name, the brand and the percentage. After a general word the name starts with the next capital letter: `Продукт из мяса птицы Рулет ароматный` is a `Рулет`. Without a brand it is the first two words that are not a size.
- Brands are compared without case, punctuation, spaces and alphabet: `Махеевъ` equals `Maheev`. Double letters count as one, so `Слуцкий` equals `Слуцкi`. One name may contain the other.
- A brand may also be found in the name of the product: some stores leave the field empty or put the factory there. Goods without a brand need two words in common, or one if they have only one; short words such as `Чай` must be in the name.
- Sizes must be equal within 1%, multipacks included: `8х62.5 г` is 500 g. Percentages must be equal if both names have one.
- An unknown size or percentage does not exclude a candidate: the agent sees the name and decides. Nor does another number of pieces.
- Pieces (`10 шт`, `8 рулонов`) are counted only when the name has no weight or volume. The kilograms of nappies, `9-14 кг`, are not a weight. One piece, `8-10 шт`, `10+2 шт`, `3 упаковки по 10 шт` and `1 000 шт` say nothing certain.
- Nutrition is not used: it is often missing, and different flavours have the same values.

**Remembered pairs**

- Exact picks in two or more stores require a common barcode or `rememberExact: true` from the agent after user confirmation to be stored in `~/.beldostavki-mcp/verified-matches.json`. The file holds store names and product ids only.
- A pair is not saved if the sizes, numbers of pieces or percentages are known and differ, or if only one of the products is sold by weight. Packs of weighed goods need not be equal.
- Pairs that share a product are joined. A joined product counts only if its size and percentage do not contradict the picked one.
- A later verified `exact` pick replaces the old one. If an item has one product of a pair as `exact` and the other as `similar` or `substitute`, the pair is forgotten with everything joined to it, already in that call. A remembered product of another brand says so in `differs`. The answer includes the name of a remembered product, so the agent can notice a wrong pair.

**Approved substitutes**

- `approved` on an item is the user's decision: `true` keeps the substitutes picked there, `false` forgets them. It needs an exact pick, the product that the user wanted.
- They are kept in `~/.beldostavki-mcp/preferences.json` next to the rules, one for each wanted product and store, and work in one direction only.
- What is decided in a call already counts in it: a forgotten substitute is not looked up any more.
- If they cannot be saved, `notSaved` says why and the prices stay. It also names each approved substitute that could not be read, with its store.
- A damaged `preferences.json` is read as an empty one, but never written over: a change fails and names the file, and so does `shopping_rules` when it is asked for the rules. That includes rules that are not a list of texts. Rules written there by hand are not cut or shortened. A byte order mark is not damage.

**Measurements**

- Of 121 products sold in both Gippo and Green, the right one passed the attribute rules for 91. In the order of the store's search it came first 42 times and was among the first three 75 times; ordered by shared words, 80 and 90 times (2026-12-24).
- On a real order of 30 products `compare_basket` offered the right product for 9 of 9 in Gippo and 15 of 18 in Green (2026-12-25).
- In a sample of 60 Green products, 23 were found in Gippo by barcode.
- Brand, size, percentage and name words were tried on 165 Green products against 1,025 from Gippo, with barcodes as the answer key. The rule gave a single product 52 times and it was the right one 46 times. The errors were mostly another variety of the same brand. This is why the server returns candidates and does not decide.
- In 20 searches on Edostavka, about 10 products were really sold there, judged by name. The rule returned 8 of them. The other 2 were multipacks, which the size rule now covers.
- Prices of 50 picks (2026-12-24): Green 2 seconds in one request, Gippo about 8 seconds with one card each, read one after another. The server now reads three at once there. Edostavka also needs one card each, usually 0.5 seconds but at times 5, so 50 cards may not fit into one call. Products of a search made in the last 5 minutes need no request, and a repeated call goes on where the first one stopped. Gippo and Green read their prices again.

### Delivery terms seen on 2026-12-25

| | Edostavka | Gippo | Green |
|---|---|---|---|
| Standard | 0 BYN | 5 BYN, free from 60 | 4.99 BYN, free from 55 |
| Minimum order | 79 to 99 BYN, depends on the slot | unknown | unknown |
| Express | 11.99 BYN, no minimum | unknown | unknown |

These numbers are not in the code. The server reads them from the site and treats them as unknown when the site does not return them:

- **Gippo** gives them with the cart. Orders above 20 kg cost more there, which `compare_basket` does not count.
- **Green** gives them in the profile, in kopecks, for delivery but not for pickup. The profile can also name a reduced cost from some sum. Only a reduced cost of zero has been seen; with any other the price is treated as unknown.
- **Edostavka** has the price of the next slot in the profile (`earliestDelivery.deliveryPrice`) and the express price in the cart. The minimum order is `minOrderAmount` of each slot in `GET basket/slots` (needs a login; lists `standard` and `express`; `0` means no minimum). The answer is about 58 KB for 328 slots, so only the distinct minimums per type are returned to the model. `POST basket/set-slot` changes the user's choice and is never called.

## get_shelf_prices

It is offered only when the server is started with `--shelf-prices`. It compares products of one store with the shelf of the same chain, or of all chains with `allChains`. The shelf prices come from Infoprice.by. Why it is built so is in [decision 23](decisions/0023-shelf-prices-from-infoprice.md).

- Input: a store and up to 50 products with `id`, `quantity` (1 by default) and, in the second call, `pick`.
- `goods` are counted: found by barcode (`shelfName` tells what was found) or picked. `totals` has a line for each chain over the goods that it has: `inStore`, `onShelf`, `difference`, the shop and the days of the prices. `promo` names the chains where the price is a promotion. `difference` is without the loyalty card; `inStoreWithCard` is given when the card changes the sum.
- `choose` lists goods with up to three candidates and their prices for one piece. They are never counted. The rules are those of `compare_basket`: brand, size and percentage. Infoprice has no field for the brand, so it is the part of the name in quotes. A `pick` has to be one of these.
- A barcode counts only if it gives one product whose size and percentage do not contradict, because the answer does not repeat the code. Green needs a product card for each code. If a card cannot be read, the goods are looked for by name.
- `notFound`, `soldByWeight`, `failed` and `notAttempted` name the rest. What cannot be ordered in this quantity fails with the reason, as in `compare_basket`. Goods sold by weight are not looked for, because Infoprice has packed goods only.
- If Infoprice refuses or goes silent, it gets no more requests in that call. What was found stays, and `stopped` has the reason.

**How Infoprice behaves** (2026-12-26)

- `POST https://api.infoprice.by/InfoPrice.Goods` answers without a login or cookies, and with an empty key. It refuses a request that lacks some of the fields that its page sends. One field name, `CompareСontractorId`, has a Cyrillic С.
- `Search` takes words or a barcode. A page has about 45 goods; only the first one is read.
- Prices are texts, dates are `22.12.2026`, and `IsPromotionalPrice` is -1 for a usual price.
- It has one shop of each chain. "Emall.by ПВЗ" among the chains is a pickup point of an online store.
- Some queries without real words end in `Null or empty full-text predicate.` instead of JSON.

**Tokens**, at about 1.55 characters per token, as counted in real sessions with this server: for 20 goods of Edostavka the first answer takes about 2,200 tokens and the second about 700. With all chains the second takes about 1,300.

## Cart

- `update_cart` sets the final quantity. 0 removes the product. Other products are left alone. One call takes up to 50 products.
- Each product to add is looked up first. What cannot be ordered is not sent. More than the store allows is cut to its limit and reported as `adjusted`. A quantity below the minimum or between two steps is refused.
- What the cart already holds is not sent again, so repeating a call is cheap and safe.
- Additions are written before removals. If any wanted product is then missing, out of stock or refused, removals are skipped, so a failed swap does not lose the old product. An amount cut to the store's limit is good enough. With `restore`, so are goods that were in the cart before the call and ran out: they stay there and are reported, but the addition can still be undone.
- `done` lists what the cart holds as asked, with the quantity before the call in `was` if there was another one, `removed` the ids and known names of what is gone, `notInCart` what was to be removed and was not there. `problems` lists the rest with `requested`, `quantity`, `status` and `reason`. Everything `not_attempted` for one reason shares one line.
- The description tells the agent to ask first when the cart has goods that the user did not speak of.
- `replace` also removes everything that is not in `items`, in the same order: first the new goods, then the removals.
- After writing, the server reads the cart again, even if the call was cancelled, and compares the whole cart. A line the agent did not ask about that changed or vanished is reported in `otherChanges`.
- Statuses in `problems`: `adjusted`, `failed`, `unknown` and `not_attempted`. A product that got in with another amount is `adjusted`, also when the time ended before its amount was set. If a request got no answer it stays `unknown`, because the amount may still change.
- Edostavka's delivery terms need up to two more requests, so they are left out when nothing was written or a removal was held back.
- Before a change Edostavka is asked for the account again, not from memory. Without a clear answer nothing is written.
- If the cart cannot be read after a write, the whole answer is `unknown` and tells the agent to call `get_cart` first.
- A write that timed out is `unknown` unless the cart already shows the wanted quantity. It is never repeated.
- A product kept in the cart but out of stock is reported as unavailable, not as done.
- `amount` is what all packs of a weighed product weigh together, "3.6 kg" or "3-3.6 kg", so that 3 bananas do not become 3 packs unnoticed. It is left out when the pack is unknown.
- Bags are listed separately with their ids, cannot be edited and are left out of past orders. Green's write must still send them, because it replaces the whole cart.
- `checkout` in `get_cart` and `update_cart` says what the user must know before opening `cartUrl`: sign in with the same phone number as here. In Green also that the cart opens from the page header, and that a cart in the browser that is not empty replaces this one, with what to do. A cart without goods to order has none.
- With `checkout` come the fields of `compare_basket` about delivery: `deliveryPrice`, `express`, `belowMinOrder`, `someSlotsNeed`, `toFreeDelivery` and `withDelivery`, which is without bags. They are left out when the total or the terms are unknown. The delivery price of a Gippo cart is what the site charges for that cart. If it charges although the cart has reached the sum for a free delivery, as it may for heavy ones, `freeFrom` is left out.

**Earlier carts**

- A cart is kept in `~/.beldostavki-mcp/carts-<store>.json` just before the first write of a call, and again after the last one, because the browser copy of Green may replace what the call has filled. The last twenty are kept for each store. A call adds one or two, since the cart before it is usually the one after the last call, so at least ten changes can be undone. A call that writes nothing adds none.
- `undo` is the id of the cart before the call, and `get_cart` with `earlier` lists all of them. When a call is repeated because something was not attempted, only the `undo` of the first one is the cart before the whole change, and the description says to keep it. `restore` sets the cart to one of them, with the same amounts even when they are not whole steps, unless the store no longer sells so much at once. Everything that was added since is removed, and named.
- Lines that were out of stock or had no known quantity cannot be put back: they are not removed, and `notRestored` names those that are gone. Problems of a restore are named as in the kept cart, because the store may no longer know the product.
- An earlier cart is looked up under the lock and only for the login it was kept with, of which the file holds a short hash. So after a new login, even to the same account, they are usually out of reach.
- The cart being restored is not pushed out by the new ones. If the cart before the change cannot be kept, the change goes on and the answer has no `undo`; if the one after it cannot, the answer is the same.

**Address**

- `set_delivery_address` switches to a saved address and verifies the change against the requested id. The response lists the cart lines that changed or ran out, and the total before and after. The active address is not sent again. If only the cart cannot be read afterwards, the answer still has the new address, with a note.
- In Gippo the switch resets the payment method. In Green pickup becomes delivery; express stays express.
- New addresses are added by the user on the site. In Edostavka the user sets the address in the window that `login` opens.

**Lock.** Each client starts its own server process. Green replaces the whole cart on every write, so two writes at once can lose products. The server holds a lock of the store while it changes a cart or an address or saves a login: on Windows the named pipe `\\.\pipe\beldostavki-mcp-<store>`, on macOS the locked file `~/.beldostavki-mcp/<store>.lock`, on Linux the abstract socket `beldostavki-mcp-<user id>-<store>`. Only one process can hold it, and the system releases it if the owner dies. Another process waits up to 15 seconds, then answers `busy` with nothing written. Calls within one process wait in the same way, because agents send several at once. The test of two processes runs in CI on all three systems. The lock cannot stop the user's own browser or phone.

A login is saved under the same lock, so a login in another client cannot split one update across two accounts.

## Rules of the user

`shopping_rules` keeps up to 30 lasting wishes in the user's own words, such as "кешью только жареный", in `~/.beldostavki-mcp/preferences.json`. Answers of `search_products`, `compare_basket` and `get_orders` start with them, so every client knows them where products are chosen, also when a past order is repeated. The server does not interpret them. The agent changes them only when the user says so.

## Time budget

Some clients give up after about 60 seconds, and adding 50 new products to Gippo can take about 150 requests, so a call must be able to stop cleanly.

- Edostavka and Infoprice get one request at a time and at most two a second, Gippo and Green up to three reads at once. Writes always go one by one.
- One request has 10 seconds.
- Reads start no request after 45 seconds, so a reading call ends within 55.
- Writes start none after 35, the wait for the lock included. Then the cart is checked, and the check starts no request after 48, so a change ends within 58.
- Looking up the products to add takes at most 15 of these, so a slow store still gets the products it has answered for.
- Queries and items that were not reached are returned as `not_attempted`.
- A time limit is a timer of its own. `AbortSignal.timeout` inside `AbortSignal.any` is not used: Node.js 22 can collect it as garbage, and the limit never comes.

## Failures

Stores answer independently and in parallel. A store's status is `ok`, `login_required`, `address_required`, `busy`, `not_attempted`, `unknown` or `failed` with a reason. The whole call is an error only if no store answered. An empty result and a failure are different answers. One store's results never stand in for another's. An unexpected answer to one query does not discard the others. A missing or malformed required field (id, quantity, unit, price, total) is an error or unknown, never a zero.

**Names.** When the computer cannot find a site by its name (`ENOTFOUND`, `EAI_AGAIN`), the answer and the sign-in page say so and advise to check the internet connection, VPN or DNS, so that it is not taken for a block. In everything else it counts as a site that did not answer: the store gets no more requests in this call, a write stays `unknown`, and Edostavka's pause does not start.

**Blocks.** The body is checked before the status code: an HTML page means the store is blocked, never `login_required`, unless it comes with a server error, which means that the store is down. Edostavka's page of verification for programs is the one exception: it carries the cookie the API wants, so the server sends that cookie back once and repeats the request, as in [22](decisions/0022-pass-the-check-as-given.md). If the check stays for a saved login but not for a guest, searches go on as a guest and the rest reports a block without a pause. After any other HTML page or HTTP 429, or a 403 that is not a login refusal, the server sends that store nothing more in this call. The response says that the site requires a browser check or limits requests. The server forges no cookies or headers and does not pose as a browser. Its `User-Agent` says that it is an unofficial program.

**Edostavka only: pause, pacing and cache.**

- After a block the server leaves the site alone for one hour. The time is kept in `~/.edostavka-mcp/blocked-until`, so all clients wait together, and the response says when the pause ends. Another block after that starts a new pause.
- An HTML 403 on a saved login can also mean that the login expired. The server then asks for a profile as a guest: if guests are served, the answer is `login_required`; if not, it is a block.
- Requests start at least 0.5 seconds apart in each server process. A refused login is skipped by searches for 5 minutes, not tried for every query, and is used again as soon as it works.
- A repeated identical search is answered from memory for 5 minutes. The cards read by `compare_basket` and `update_cart` are cached too, but goods that were out of stock are asked for again. The cache is dropped after a login. Carts and the cards of `get_product` are never cached.

## Security and privacy

- Each store has its own client with a fixed origin, login file and format check. The origin is checked before the login is attached, and API redirects are refused. A test proves that no store's login reaches another host.
- Gippo and Green barcode and catalogue requests are sent without a login. Edostavka search uses the saved login if there is one, and the response says when it fell back to a guest session. Green searches go to Diginetica, as they do on Green's own site: the text of the query and the number of the store, never the login.
- The sign-in page has a random address, a Host check and accepts JSON requests only. Five codes and five SMS are allowed, counted before each request, so parallel ones cannot slip past. Nothing is saved after the login has ended.
- Login attempts and their addresses are kept per store. SMS requests have a cooldown of one minute per store.
- The Edostavka window is controlled over a private pipe, not a debugging port. Temporary browser profiles are removed after the login, and forgotten ones at startup.
- Text written by a site is data, not instructions. The descriptions of the reading tools say so. Site messages go in their own `siteMessage` field. Control and invisible characters are removed, the length is capped, and an answer above 10 MB is refused.
- Tokens, the phone number and the SMS code never reach the model's context. Carts, past orders, the rules of the user and, from the address tools, delivery addresses do.

## How the sites behave

What was found on the live sites or in their own code, beyond the units, delivery terms and blocks described above.

**All stores**

- A site can answer "OK" to a change that it did not make. Only the cart read afterwards tells.
- Search is loose and returns other goods too.

**Edostavka**

- All requests go through `/api/v2?path=…`, with the login in the `apiToken` cookie. Every visitor gets such a session from the home page.
- Visitors have a profile and a cart too. The profile of a guest has no `dateRegistration`, that of an account without an address no `currentRecipient`.
- The site remembers the last sort for the session, so the sort is always sent.
- Sorting by rating ranks every text match, so `сметана` starts with sour cream flavoured chips.
- The size is often missing in `productName` and stands in `packagingInfo`; the site joins them on its pages.
- There is no barcode. None was found in three live product cards, and the search returned nothing for four barcodes taken from Gippo.
- Past orders come 8 to a page, in no documented order, and do not say which were cancelled.
- On 2026-12-24 the site first returned a browser check, then 403, then stopped responding.
- On 2026-12-25 it showed every program a page of verification with the value of the `hg-security` cookie in it. The home page gave a session once that cookie was sent back, and a guest search with it returned real prices. A saved login and the sign-in were not tried.
- On 2026-12-26 it did not show that page, neither to a guest nor to a saved login.

**Gippo**

- The API is on `app.willesden.by`. The cart on the server knows the address and the store, so prices and stock follow it.
- A new account is set to pickup by the site itself, until an address is chosen. The answers say so.
- The price can require the loyalty card (`is_loyalty_promo`); `promo_price_before` is then the price without it. If that is missing, only the card price is known.
- The barcode comes with every product.
- There is no list by ids: five forms of an `ids` parameter were ignored. So many prices take one request each.
- The site allows 100 of a product when it has no limit of its own.
- A new product is added first and then gets its amount. The answer to the first request holds the cart, so one piece or pack needs no second request.
- The site adds bags itself and counts them in `products_total`. The server takes them out.
- `delivery_cost` is for the current cart. Zero may only mean that this cart is large enough.
- Goods that ran out are moved to a list of their own and are removed with another request.

**Green**

- `PUT carts/<id>/products` replaces the whole cart, bags included.
- The site keeps a copy of the cart in the browser and, if it is not empty, sends it over the one on the server. The server can neither see nor clear that copy.
- There is no cart page: the cart opens from the header of any page.
- While the user changes an order that is already placed, the cart has the status `edit`. The server then refuses to write.
- For delivery the site takes the store from the zone around the address, not from the store saved with the address: zones change, saved addresses keep the old store.
- The search box uses Diginetica. The site's own `products/search/` matches most of the catalog and fails on some phrases. Diginetica answers for unknown stores too, so only the ids and their order come from it, and prices and stock are asked from Green.
- Barcodes are only in the product card.
- A card price holds only if the product has both `bonusCardDiscountSale` and the filter `discount`; the site checks the same two marks.
- Past orders include in-store purchases made with the loyalty card. They come without prices and are marked in `kind`.

## Checks on the live sites

**2026-12-24, Edostavka, reads only.** Search, sorting by rating, product card, cart and delivery slots work, and no block followed.

**2026-12-24, Edostavka, writing through the earlier server.** Bananas (`division` 1.2) sent as 1.2 kg were stored as 1.2, the total grew by 1.2 × 4.99, and quantity 0 removed them. The other lines did not change. Quantities that are not a multiple of `division` were not tried; the server never sends them.

**2026-12-24, writing in all three stores.** One piece (salt) and two packs of a product sold by weight (bananas) were added, the same call was repeated, then both were removed.

- Every amount and sum was as asked. Two packs were 2.4 kg in Edostavka, 2.2 kg in Gippo and 2 packs of up to 1.2 kg in Green.
- The repeated call took 0.4 to 1.1 seconds instead of 2.1 to 5.2, because it wrote nothing.
- Afterwards each cart had the same lines, amounts and total as before. In Green that included a product out of stock and the bags.
- Gippo added a bag by itself and took it away again. It was listed apart from the products.

**2026-12-25**

- Gippo: one new pack was put into the cart with one request, and `restore` brought an earlier cart back.
- Gippo and Green: 15 queries sent at once took about 5 seconds in Gippo and 9 to 11 in Green, without a refusal.
- Edostavka: the window with the store's site saved a new login. This was before the server had a sign-in page of its own for Edostavka.

**2026-12-26, Edostavka, sign-in and reads.** A guest search, and the profile, the cart with delivery slots and a search with a saved login work. The sign-in page took a real SMS code and saved the new login; the account had an address, so the window with the site did not open. The site showed no check, so passing it with a saved login or during the sign-in is still not tried.

**Not checked live**

- passing Edostavka's check for programs with a saved login or during the sign-in;
- the window for the address after the sign-in page of Edostavka;
- the sign-in pages of Gippo and Green: no check through this server is recorded;
- `replace` on a real cart, and `restore` in Edostavka and Green;
- switching the address;
- amounts above the limit;
- the bundle for Claude Desktop in the real app;
- Linux, and on macOS anything but a guest search, which worked in all three stores on 2026-12-26.

Real carts are changed in such checks only with the consent of their owner.

**Known gaps**

- `goodsTotal` of Edostavka was never seen with a paid delivery, so it is not proven that it leaves the delivery out.
- A range of pack weights in Green can come out as 0.7-0.9 kg where the site says 0.7-1.
- After five SMS the sign-in page says to start again, but the login goes on until its 10 minutes end.

## Code

Node.js 22+, TypeScript, two dependencies: `@modelcontextprotocol/server` and `zod`.

| File | Responsibility |
|---|---|
| `src/index.ts` | startup |
| `src/server.ts` | tool definitions |
| `src/flags.ts` | the flags `--stores` and `--shelf-prices` |
| `src/shelf.ts` | `get_shelf_prices`: requests to Infoprice, pairs and sums |
| `src/stores/types.ts` | shared product, cart and store types |
| `src/stores/edostavka.ts`, `gippo.ts`, `green.ts` | site requests and mapping to the shared types |
| `src/stores/site-api.ts` | HTTP client of Gippo, Green and Infoprice |
| `src/stores/edostavka-api.ts`, `edostavka-pause.ts` | HTTP client of Edostavka: guest session, pacing, cache, pause after a block |
| `src/stores/shared.ts` | helpers that keep the three stores alike |
| `src/stores/view.ts` | which product fields the model sees |
| `src/stores/short-ids.ts` | short ids for Gippo |
| `src/text.ts` | answers as lines and tables |
| `src/basket.ts` | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
| `src/compare.ts` | lines, totals, delivery, comparison of stores and the split, no network |
| `src/cart.ts` | `update_cart` and `set_delivery_address`: checks, order of writes, report |
| `src/size.ts` | size and pack parsing |
| `src/match.ts` | brand and size rules |
| `src/remembered.ts` | remembered pairs and their file |
| `src/preferences.ts` | rules of the user and approved substitutes |
| `src/snapshots.ts` | carts before and after the last changes |
| `src/login/attempt.ts` | lets short calls follow one long login |
| `src/login/sms.ts`, `sms-page.ts` | the local sign-in page of every store |
| `src/login/edostavka.ts`, `browser.ts` | the browser window for Edostavka |
| `src/session.ts` | saved logins, safe writing of files |
| `src/lock.ts` | lock between processes |
| `src/time.ts` | time limits |
| `src/errors.ts` | errors the model can act on |
| `manifest.json`, `scripts/release.mjs` | the bundle for Claude Desktop and the package for `npm install -g` |

## Testing

`npm test` runs against fake sites only and sends nothing to a store. The tests cover quantity conversion for each store, size parsing, the field set and response size, a sort the store does not support, partial failure, `--stores`, the lock between two processes, a write that lands after a timeout, a cart line lost to another writer, the time budget, a blocked site, logins staying with their own store, `compare_basket` (missing items, a failed store, unknown delivery, card prices, weight ranges, split) and matching (equal and unequal barcodes, brands in two alphabets, multipacks, candidates never counted in totals, remembered pairs).

## The earlier servers

[edostavka-mcp](https://github.com/BozorgVlad/edostavka-mcp), [gippo-market-mcp](https://github.com/BozorgVlad/gippo-market-mcp) and [greendostavka-mcp](https://github.com/BozorgVlad/greendostavka-mcp) serve one store each and can still be connected. Do not connect one of them and this server to the same store at the same time: the earlier one ignores the lock.

## Out of scope

Placing or paying for an order, meal planning, price history, automatic substitutions, deciding by name that two products are the same, a command line interface, and publishing to npm.
