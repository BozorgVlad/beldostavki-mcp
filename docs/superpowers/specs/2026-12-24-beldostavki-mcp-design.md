# beldostavki-mcp: one MCP server for three grocery stores

Date: 2026-12-24. Status: approved by the user.

## Goal

There were three separate MCP servers: Edostavka (Evroopt's online store), Gippo and Green, with 22 tools that shared names but differed in units, ids and response formats. This one server replaces them and lets an agent:

- search all stores at once, or only the ones the user named;
- fill the cart of one chosen store;
- compare the cost of a shopping list across stores fairly;
- spend no context on fields that do not help it choose.

Clients: Claude, Pi, T3. The server runs locally over stdio. It never places or pays for an order.

## Language

Code, comments, docs, tool descriptions, field names, enum values and error messages are in English. Product names, descriptions and reviews stay as the store wrote them. Search queries are in Russian, because the stores' search expects it, and the tool description says so. The local login page stays in Russian, as it is now.

## Tools

Store names: `edostavka`, `gippo`, `green`. Tool descriptions state that Evroopt (Евроопт) means `edostavka`.

| Tool | Input | Stores |
|---|---|---|
| `search_products` | `queries`, `stores?`, `limit?`, `page?`, `sort?` | all by default |
| `get_product` | `store`, `id` | one |
| `compare_basket` | `items`, `stores?`, `find?` | all by default |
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
- `login` with `switchAccount` opens the window although a login is saved. If what ended is a login from before the call, the answer says so. The old login stays until the new one works. Without it, the answer says that no window was opened.
- Schemas are flat, without `anyOf`, `oneOf` or `$ref`, because some clients reject them.
- Edostavka has the same local sign-in page as Gippo and Green. The code belongs to the visitor's session that asked for it (`POST sms-send` with `phone`, then `POST sms-verification/<code>`), and the site either signs that session in or gives another one. The site's own window opens only when the account has no address, or when the user picks it on the page. A block during the login ends it and starts the usual pause.

### Connecting a single store

By default the server serves all three stores. `--stores` takes a comma-separated list and limits it, so one store can be connected on its own from the same code:

```bash
claude mcp add --scope user edostavka -- node "<path>/beldostavki-mcp/dist/src/index.js" --stores edostavka
```

The `store` and `stores` values then list only the enabled stores. Tools that no enabled store supports are not registered: with only `edostavka`, the two delivery address tools are absent. An unknown store name stops the server with a clear error.

## Search

The server does not cut the number of products to save tokens. The agent chooses `limit`: 1 to 30 per query per store, 10 by default, and uses `page` for more. `total` always reports how many products the store found. Results are grouped by store, then by query.

A long list across three stores can exceed the result size Claude Code accepts by default, so `search_products` declares a higher limit with `anthropic/maxResultSizeChars`.

The answer of `search_products` is text, not JSON: one table per store, with the field names in its first line and a heading for each query. A product that several queries find is listed once, and later queries name its id. Measured on 139 products: 8,023 tokens instead of 11,502. Two models answered 19 questions about each format without a mistake.

Carts, past orders, comparisons and changes of a cart are text too: `name: value` lines and tables. Product cards, addresses, logins and errors of a whole call are JSON.

The description asks for short queries, brand and variety. Of 27 products of a real order, such queries had the right one among the first five 26 times, long ones with size and type 22 times (2026-12-25).

Search needs no login. The tool description says not to call `login` just to search. Without a login or an address, prices come from the store's default location and the response carries a note.

### Sorting and ratings

`sort` is `relevance` (default), `cheap`, `expensive`, `rating` or `popular`.

| | Edostavka | Gippo | Green |
|---|---|---|---|
| `cheap`, `expensive` | yes | no | yes |
| `rating`, `popular` | yes | no | no |
| Rating in search results | yes | yes, if the product has any | no |
| Reviews in `get_product` | yes | no | no |

- A store that does not support the requested sort returns its normal order with `sortApplied: "relevance"`. The server never pretends to have sorted.
- A rating always comes with its count. The tool description says that one or two ratings mean almost nothing.
- Each store's ratings come from its own buyers, so they are not directly comparable across stores.

## What responses contain

Every field must help choose a product or prevent a mistake. Empty values are omitted.

| Response | Kept | Dropped |
|---|---|---|
| Search | `id`, `name`, `price`, `priceWithCard`, `per` (if kg), `pack`, `packPrice`, `size`, `unitPrice`, `minQuantity` and `step` (if above 1), `rating`, `ratingCount`, `oldPrice`, `adultsOnly`, `available: false` | link, stock, `available: true`, gross weight unless no size is known |
| Search, brand | only if the name does not include it | repeated brand |
| Product card | everything useful: link, stock, ingredients, nutrition, storage, reviews | the site's internal fields |
| Cart | `id`, `name`, `quantity`, `amount` of weighed goods, `sum`, `size`, `unitPrice`, `available: false`, totals, delivery terms and what they mean for this cart, `cartUrl`, `checkout` | other product card fields, the user's address |
| Orders | the rules of the user, `date`, `kind`, `status`, products with `id`, `name` and `quantity` in cart units | receiver, address, phone |
| `update_cart` | `done` and `problems` for the requested products, `otherChanges`, the number of `otherItems`, new total, delivery terms and what they mean for this cart, `cartUrl`, `checkout` | the full cart |

The store name and notes appear once per store, not on every product.

`price` is always what a buyer pays without a loyalty card, and `priceWithCard` is the card price. The old servers disagreed: Gippo's `price` could require its card, Green's did only if a card was linked.

The user's address is returned only by the address tools. `last` in `get_orders` is 1 to 8 per store, 3 by default. Green also includes in-store purchases made with its card, marked in `kind`. Cancelled orders keep their status, so they are not taken for purchases.

Guideline: at most 80 tokens per product on average in search results. The old servers use about 150 for Gippo and 80 for Green. The table takes 58 on average over the three stores. A test checks the field set and the table.

Names, descriptions and input schemas of all tools together stay under 9,700 characters, because they are in the context of every conversation. A test checks this.

## Units

`quantity` always means pieces, or packs for goods sold by weight.

- **Edostavka.** A product is sold by weight when `quantityInfo.measure === "кг"`. Do not trust `soldByWeight`: it is `false` for potatoes. The site receives `quantity × division` kilograms; reading back is `quantityInBasket / division`. Both are rounded, because 3 × 2.6 and 18.2 / 2.6 are not exact in floating point. `division` is looked up before writing. `startOrderFrom` can differ from `division`, so the minimum is converted and returned separately. `measurePrice` has two formats: the product card and the cart return text (`Цена за 1 кг. 9,20 р.`), which is parsed into a number and a unit; search returns a bare number (`10.03`) without a unit.
- **Gippo.** The site receives `quantity × pass_scales_step` kilograms.
- **Green.** The site itself counts packs of `weightStep` grams.

A pack can be a range: "2.5 - 2.6 кг", "0,8-1,5кг". Stores compute the sum from a single number, often the maximum, so the server returns that sum with `approx: true`, plus `sumMin` for the lightest pack when the range is known.

Money is calculated in whole kopecks. A product sold by weight with no known step is shown but cannot be added to the cart.

The price per kilogram or litre comes from the store. If the store gives none, the server computes it only when the size is clear. Litres are never converted to kilograms. Gross weight (`grossKg`) is never used for this. An unclear size yields no unit price rather than a guess: `300г/170г`, a range such as `300-400 г` or `1-1,5 л`, or a number that may be thousands, such as `1 500 г`. Only after `№5`, `3 в 1` or the end of a code, such as `41/50 330 г`, is the next number known to be a size of its own.

## compare_basket

### Input

Up to 50 items. For each one the agent passes the products it picked, at most one per store:

```json
{
  "stores": ["edostavka", "gippo", "green"],
  "items": [
    {
      "name": "молоко 2,5%",
      "picks": [
        { "store": "gippo", "id": "994675c5-ee2e-48f8-9678-be6f27d280f8", "quantity": 2, "match": "exact" },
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

- `lines`: `item`, `id`, `quantity`, `match`, `sum`, and the total weight or volume in `amount` if known;
- `goodsTotal` without a loyalty card, and `goodsTotalWithCard` if it differs. There is no total without lines, because zero would look like a price;
- `goodsTotalMin` if some packs have a weight range;
- `deliveryPrice` and `withDelivery`, what the user pays, when the terms are known. `belowMinOrder` is what the usual delivery still needs; if the express one takes the order, its price is used and `express` says so. `someSlotsNeed` is what the dearest slot still needs, `toFreeDelivery` what is left to a free delivery. An unknown price is left out, never shown as free;
- on a line that is not the wanted product, `differs`: another amount, percentage or brand, and `sumSameAmount`, its sum recounted to the wanted amount. The wanted product is the first exact pick of the item. Raw or roasted cannot be told from the fields, so the description asks the agent to say what a name leaves open;
- `stopped` with the reason, if the store blocked us or went silent in the middle. It gets no more requests in this call;
- as separate lists: `notPicked` items with their `candidates` or with the reason why they were not looked for; `nothingSimilar`, the names of the items that were looked for in vain; `unavailable` items with the reason, such as `at most 2 can be ordered`; `failed` items whose price could not be read, with the status `failed` or `not_attempted`;
- `delivery`: only what the store itself supplied, otherwise `null`. The price does not depend on what is in the cart now.

For the whole call:

- `compared`: for every two stores, and for all three, the sums over the items that each of them has: a row `same` with items picked as exact everywhere, and a row `with substitutes`. Sums are recounted to the wanted amount when all amounts are known, so a smaller pack does not look cheaper. `amountsUnknown` names the items where they are not;
- `split`: the cheapest way to buy the list, with delivery and minimum orders. Every group of stores that has all the items is tried; at equal prices the smaller one wins. A `substitute` that the user approved, before or in this call, competes on price like the other goods; one that nobody approved is ignored unless nothing else exists. `substitutes` of a store names the items that are not exact there. At equal prices and as many deliveries the exact goods win. Prices are compared by equal amounts, so the goods total can exceed that of one store. A store where so little cannot be ordered is used only if there is no other way. Stores without a known delivery price are named in `deliveryUnknown` and counted as free. Goods are moved between the stores to reach a free delivery or a minimum order when that saves more than they cost there. This is tried one store after another, so a slightly cheaper way can be missed;
- `singleStore` in `split`: what one store alone would cost, and what is `missing` there or is sold there only as a substitute that nobody approved (`onlySubstitute`), because a trifle sold in one place can force a second delivery. It is the store with the most items, the cheapest among equals. It is given when the split needs several deliveries, or when another store is cheaper even if what it lacks cost as much as in the split. The server does not judge what is a trifle.

Bags are never part of goods totals.

### Finding the same product in another store

If an item has no pick in one of the requested `stores`, the server looks for the same product there, in this order (with `find` false without the last one, and the missing items are named in `notPicked`):

1. **Remembered pair.** The user's list repeats, so confirmed pairs are kept (see below). Marked `source: "remembered"`.
2. **Barcode**, between Gippo and Green only. Marked `source: "barcode"`.
3. **Approved substitute.** The user agreed to it before. Marked `source: "approved"` and `match: "substitute"`, with as many packs for one wanted product as the user approved.
4. **Candidates by attributes.** One search in the target store, filtered by brand, size and percentage. Up to 3 products are returned in `candidates`, with the fields of a search result. The names that share the most words come first. They are never priced into a total: the agent compares the names, picks one and calls `compare_basket` again, or leaves the item out.

A found product that cannot be ordered is listed in `unavailable`, and the search goes on. The first two are priced like a pick, with the same number of packs and the `match` of the pick they were found by. The lookups run after the picks are priced. Pricing has 30 seconds of the call, so a slow store leaves the others time to look. A remembered product sold by weight gets as many packs as come closest to the wanted weight.

**Barcode rules**

- A match counts only if the barcode on the found product is equal. Green's search corrects queries and can return something else.
- Only codes of 8, 12, 13 or 14 digits are used. In-store codes are not: 13 digits starting with 2, and 8 digits starting with 0 or 2.
- Goods sold by weight never match a piece.

**Attribute rules**

- Goods sold by weight are offered for a wanted piece only if the brand matches, after pieces with as many shared words. They are never counted or remembered as the same.
- An empty list, `nothingSimilar`, means only that nothing passed these rules. The description tells the agent to search that store before it says that the store has none.
- Wanted goods sold by weight need only the main word of the name, because most have no brand; other stores may sell them in bags.
- The query is the first word of the name, the brand and the percentage. After a general word the name starts with the next capital letter: `Продукт из мяса птицы Рулет ароматный` is a `Рулет`. Without a brand it is the first two words that are not a size.
- Brands are compared without case, punctuation, spaces and alphabet: `Махеевъ` equals `Maheev`. Double letters count as one, so `Слуцкий` equals `Слуцкi`. One name may contain the other.
- A brand may also be found in the name of the product: some stores leave the field empty or put the factory there. Goods without a brand need two words in common, or one if they have only one; short words such as `Чай` must be in the name.
- Sizes must be equal within 1%, multipacks included: `8х62.5 г` is 500 g. Percentages must be equal if both names have one.
- An unknown size or percentage does not exclude a candidate: the agent sees the name and decides.
- Nutrition is not used: it is often missing, and different flavours have the same values.

**Remembered pairs**

- When an item has picks marked `exact` in two or more stores, the pair is saved in `~/.beldostavki-mcp/matches.json`. The file holds store names and product ids only.
- A pair is not saved if the sizes or percentages are known and differ, or if only one of the products is sold by weight. Packs of weighed goods need not be equal.
- Pairs that share a product are joined. A joined product counts only if its size and percentage do not contradict the picked one.
- A later `exact` pick replaces the old one. The answer includes the name of a remembered product, so the agent can notice a wrong pair.

**Approved substitutes**

- `approved` on an item is the user's decision: `true` keeps the substitutes picked there, `false` forgets them. It needs an exact pick, the product that the user wanted.
- They are kept in `~/.beldostavki-mcp/preferences.json` next to the rules, one for each wanted product and store, and work in one direction only.
- What is decided in a call already counts in it: a forgotten substitute is not looked up any more.
- If they cannot be saved, `notSaved` says why and the prices stay. It also names each approved substitute that could not be read, with its store.
- A damaged `preferences.json` is read as an empty one, but never written over: a change fails and names the file, and so does `shopping_rules` when it is asked for the rules. That includes rules that are not a list of texts. Rules written there by hand are not cut or shortened. A byte order mark is not damage.

**Why it works this way (measured 2026-12-24)**

- Of 121 products sold in both Gippo and Green, the right one passed the attribute rules for 91. In the order of the store's search it came first 42 times and was among the first three 75 times; ordered by shared words, 80 and 90 times.
- On a real order of 30 products (2026-12-25) the first rules offered the right product for 5 of 9 in Gippo and 15 of 18 in Green, these rules for 9 of 9 and 15 of 18.
- Prices of 50 picks: Green 2 seconds in one request, Gippo about 8 seconds with one card each. Edostavka also needs one card each, usually 0.5 seconds but at times 5, so 50 cards may not fit into one call. Products of a search made in the last 5 minutes need no request, and a repeated call goes on where the first one stopped. Gippo and Green read their prices again.

- Edostavka has no barcode. None was found in three live product cards, and its search returned nothing for four barcodes taken from Gippo.
- In a sample of 60 Green products, 23 were found in Gippo by barcode.
- Brand, size, percentage and name words were tried on 165 Green products against 1,025 from Gippo, with barcodes as the answer key. The rule gave a single product 52 times and it was the right one 46 times. The errors were mostly another variety of the same brand. This is why the server returns candidates and does not decide.
- In 20 searches on Edostavka, about 10 products were really sold there, judged by name. The rule returned 8 of them. The other 2 were multipacks, which the size rule above now covers.
- InfoPrice.by finds Evroopt shelf prices by barcode, but its product numbers are not Edostavka's, the prices are from physical stores, and its API uses its own site's key. It is not used.

### Delivery terms known on 2026-12-25

| | Edostavka | Gippo | Green |
|---|---|---|---|
| Standard | 0 BYN | 5 BYN, free from 60 | 4.99 BYN, free from 55 |
| Minimum order | 79–99 BYN, depends on the slot | unknown | unknown |
| Express | 11.99 BYN, no minimum | unknown | unknown |

These numbers are not hardcoded. The server reads them from the site and treats them as unknown when the site does not return them. Gippo gives them with the cart; orders above 20 kg cost more there, which the server does not count. Green gives them in the profile, in kopecks. For Edostavka the price of the next slot is in the profile, and the minimum order is `minOrderAmount` of each slot in `GET basket/slots` (needs a login; lists `standard` and `express`; `0` means no minimum). The answer is about 58 KB for 328 slots, so only the distinct minimums per type are returned to the model. `POST basket/set-slot` changes the user's choice and is never called.

## Cart

- `update_cart` sets the final quantity. 0 removes the product. Other products are left alone.
- Each product to add is looked up first. What cannot be ordered is not sent. More than the store allows is cut to its limit and reported as `adjusted`. A quantity below the minimum or between two steps is refused.
- What the cart already holds is not sent again, so repeating a call is cheap and safe.
- Additions are written before removals. If any wanted product is then missing, out of stock or refused, removals are skipped, so a failed swap does not lose the old product. An amount cut to the store's limit is good enough. With `restore`, so are goods that were in the cart before the call and ran out: they stay there and are reported, but the addition can still be undone.
- `done` lists what the cart holds as asked, `removed` the ids of what is gone. `problems` lists the rest with `requested`, `quantity`, `status` and `reason`. Everything `not_attempted` for one reason shares one line.
- The description tells the agent to ask first when the cart has goods that the user did not speak of.
- `replace` also removes everything that is not in `items`, in the same order: first the new goods, then the removals.
- A cart is kept in `~/.beldostavki-mcp/carts-<store>.json` just before the first write of a call, and again after the last one, because the browser copy of Green may replace what the call has filled. The last twenty are kept for each store. A call adds one or two, since the cart before it is usually the one after the last call, so at least ten changes can be undone. `undo` is the id of the cart before the call, and `get_cart` with `earlier` lists all of them. `restore` sets the cart to one of them. Everything that was added since is removed, and named. Lines that were out of stock or had no known quantity cannot be put back: they are not removed, and `notRestored` names those that are gone. Problems of a restore are named as in the kept cart, because the store may no longer know the product. An earlier cart is looked up under the lock and only for the login it was kept with, of which the file holds a short hash. The cart being restored is not pushed out by the new ones, and a call that writes nothing adds none. If the cart before the change cannot be kept, the change goes on and the answer has no `undo`; if the one after it cannot, the answer is the same.
- After writing, the server reads the cart again, even if the call was cancelled, and compares the whole cart. A line the agent did not ask about that changed or vanished is reported.
- Statuses in `problems`: `adjusted`, `failed`, `unknown` and `not_attempted`. A product that got in with another amount is `adjusted`, also when the time ended before its amount was set. If a request got no answer it stays `unknown`, because the amount may still change.
- Edostavka's delivery terms need two more requests, so they are left out when nothing was written or a removal was held back.
- Before a change Edostavka is asked for the account again, not from memory. Without a clear answer nothing is written.
- If the cart cannot be read after a write, the whole answer is `unknown` and tells the agent to call `get_cart` first.
- A write that timed out is `unknown` unless the cart already shows the wanted quantity. It is never repeated.
- A product kept in the cart but out of stock is reported as unavailable, not as a plain `ok`.
- `checkout` in `get_cart` and `update_cart` says what the user must know before opening `cartUrl`: sign in with the same phone number as here. In Green also that the cart opens from the page header, and that a cart in the browser that is not empty replaces this one, with what to do. A cart without goods to order has none.
- With `checkout` come the fields of `compare_basket` about delivery: `deliveryPrice`, `express`, `belowMinOrder`, `someSlotsNeed`, `toFreeDelivery` and `withDelivery`, which is without bags. They are left out when the total or the terms are unknown. The delivery price of a Gippo cart is what the site charges for that cart. If it charges although the cart has reached the sum for a free delivery, as it may for heavy ones, `freeFrom` is left out.
- `amount` is what all packs of a weighed product weigh together, "3.6 kg" or "3-3.6 kg", so that 3 bananas do not become 3 packs unnoticed. It is left out when the pack is unknown.
- Bags are listed separately with their ids, cannot be edited and are left out of past orders. Green's write must still send them, because it replaces the whole cart.
- An address change is verified against the requested id. The response lists the cart lines that changed or ran out, and the total before and after. The active address is not sent again. If only the cart cannot be read afterwards, the answer still has the new address, with a note.

**Lock.** Claude, Pi and T3 each start their own server process. Green replaces the whole cart on every write, so two writes at once can lose products; the review reproduced this. The server holds a Windows named pipe, `\\.\pipe\beldostavki-mcp-<store>`, while it changes a cart or an address or saves a login. A second process cannot open the same pipe, and Windows releases it if the owner dies. Another process waits up to 15 seconds, then answers `busy` with nothing written. Calls within one process wait in the same way, because agents send several at once. On other systems version 1 has no lock between processes, and the README says so. The lock cannot stop the user's own browser or phone.

A login is saved under the same lock, so a login in another client cannot split one update across two accounts.

## Rules of the user

`shopping_rules` keeps up to 30 lasting wishes in the user's own words, such as "кешью только жареный", in `~/.beldostavki-mcp/preferences.json`. Answers of `search_products`, `compare_basket` and `get_orders` start with them, so every client knows them where products are chosen, also when a past order is repeated. The server does not interpret them. The agent changes them only when the user says so.

## Time budget

Edostavka gets one request at a time, Gippo and Green up to three reads at once. Writes always go one by one. Some clients give up after about 60 seconds, and adding 50 new products to Gippo can take 152 requests, so a call must be able to stop cleanly. A new product needs one write instead of two when the answer of Gippo shows that it already has the wanted amount.

- Every call has 55 seconds, including the wait for the lock. One request has 10.
- A time limit is a timer of its own. `AbortSignal.timeout` inside `AbortSignal.any` is not used: Node.js 22 can collect it as garbage, and the limit never comes.
- Reads start no request after 45 seconds.
- Writes start none after 35, then the cart is checked. The check starts no request after 48.
- Looking up the products to add takes at most 15 of these, so a slow store still gets the products it has answered for.
- Queries and items that were not reached are returned as `not_attempted`.

## Failures

Stores answer independently and in parallel. A store's status is `ok`, `login_required`, `address_required`, `busy` or `failed` with a reason. The whole call is an error only if no store answered. An empty result and a failure are different answers. One store's results never stand in for another's. An unexpected answer to one query does not discard the others.

**Blocks.** The body is checked before the status code: an HTML page means the store is blocked, never `login_required`. After an HTML page or HTTP 429, or a 403 that is not a login refusal, the server sends that store nothing more in this call. The response says that the site requires a browser check or limits requests. The server does not bypass the check, forge cookies or headers, or retry. The login window also stops with this reason instead of polling.

**Edostavka only: pause, pacing and cache.** These are already implemented in `edostavka-mcp` and are ported from there.

- After a block the server leaves the site alone for one hour, then tries once. The time is kept in `~/.edostavka-mcp/blocked-until`, so all clients wait together, and the response says when the pause ends.
- An HTML 403 on a saved login can also mean that the login expired. The server then asks for a profile as a guest: if guests are served, the answer is `login_required`; if not, it is a block.
- Requests start at least 0.5 seconds apart in each server process. A refused login is skipped by searches for 5 minutes, not tried for every query, and is used again as soon as it works.
- A repeated identical search is answered from memory for 5 minutes. The cache is dropped after a login. Cards read by `compare_basket` are cached too. Goods that were out of stock are asked for again. Carts and the cards of `get_product` are never cached.

A missing or malformed required field (id, quantity, unit, price, total) is an error, not a zero.

## Security and privacy

- Each store has its own client with a fixed origin, login file and format check. The origin is checked before the login is attached, and API redirects are refused. A test proves that no store's login reaches another host.
- Gippo and Green barcode and catalogue requests are sent without a login. Edostavka search uses the saved login if there is one, and the response says when it fell back to a guest session. Green searches go to Diginetica, as they do on Green's own site.
- The login page keeps its random address, Host check and JSON-only requests. The limit of five codes is enforced before each request, and nothing is saved after the login has ended. Today parallel requests bypass that limit.
- Login attempts and their addresses are kept per store. SMS requests have a cooldown per store.
- Temporary Edostavka browser profiles are also cleaned up at startup.
- Text written by a site is data, not instructions. The descriptions of the reading tools say so. Site messages go in their own `siteMessage` field. Control and invisible characters are removed, the length is capped, and an answer above 10 MB is refused.
- Tokens, the phone number and the SMS code never reach the model's context.

## Edostavka live check

On 24 December the site first returned a browser check, then 403, then stopped responding. Therefore:

- the code is ported and tested against a fake API with the field formats of a real cart, but no real addresses, names, phones or tokens;
- reads and cart writes are enabled, and the store reports `failed` when they fail.

Checked on the live site later on 24 December, reads only: search, sorting by rating, product card, cart and delivery slots work, and no block followed. Sorting by rating ranks every text match, so `сметана` starts with sour cream flavoured chips. The `search_products` description therefore tells the agent to use a precise query, or to keep `relevance` and compare ratings itself.

Cart writes were checked too, through the old server and with the user's consent: bananas (`division` 1.2) sent as 1.2 kg were stored as 1.2, the total grew by 1.2 × 4.99, and quantity 0 removed them. The other lines did not change. Several packs and quantities that are not a multiple of `division` were not tried.

## Live check of writing through this server

Done later on 24 December in all three stores, with the user's consent: one piece (salt) and two packs of a product sold by weight (bananas) were added, the same call was repeated, then both were removed.

- Every amount and sum was as asked. Two packs were 2.4 kg in Edostavka, 2.2 kg in Gippo and 2 packs of up to 1.2 kg in Green.
- The repeated call took 0.4 to 1.1 seconds instead of 2.1 to 5.2, because it wrote nothing.
- Afterwards each cart had the same lines, amounts and total as before. In Green these were 18 products, one more that is out of stock, and the bags.
- Gippo added a bag by itself and took it away again. It was listed apart from the products.

Not tried live: switching the address, amounts above the limit, a login through this server.

## Code

A new package: Node.js 22+, TypeScript, the same dependencies (`@modelcontextprotocol/server` and `zod`).

| File | Responsibility |
|---|---|
| `src/index.ts` | startup |
| `src/server.ts` | tool definitions |
| `src/stores-flag.ts` | the `--stores` flag |
| `src/stores/types.ts` | shared product, cart and store types |
| `src/stores/edostavka.ts`, `gippo.ts`, `green.ts` | site requests and mapping to the shared types |
| `src/stores/site-api.ts` | HTTP client of Gippo and Green |
| `src/stores/edostavka-api.ts`, `edostavka-pause.ts` | HTTP client of Edostavka: guest session, pacing, cache, pause after a block |
| `src/stores/shared.ts` | helpers that keep the three stores alike |
| `src/stores/view.ts` | which product fields the model sees |
| `src/stores/short-ids.ts` | short ids for Gippo |
| `src/text.ts` | answers as lines and tables |
| `src/basket.ts` | `compare_basket`: prices the picks, looks for the missing ones, puts the answer together |
| `src/cart.ts` | `update_cart` and `set_delivery_address`: checks, order of writes, report |
| `src/compare.ts` | lines, totals, delivery, comparison of stores and the split, no network |
| `src/size.ts` | size and pack parsing |
| `src/match.ts` | brand and size rules |
| `src/remembered.ts` | remembered pairs and their file |
| `src/preferences.ts` | rules of the user and approved substitutes |
| `src/snapshots.ts` | carts before and after the last changes |
| `src/login/` | login page of every store, browser window for the Edostavka address |
| `src/session.ts` | saved logins |
| `src/lock.ts` | lock between processes |
| `src/time.ts` | time limits |
| `src/errors.ts` | errors the model can act on |
| `manifest.json`, `scripts/release.mjs` | the bundle for Claude Desktop and the package for `npm install -g` |

Saved logins stay where they are (`~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`), so nobody has to sign in again.

## Testing

- The tests cover quantity conversion for each store, size parsing, the field set and response size, a sort the store does not support, partial failure, `--stores`, the lock between two processes, a write that lands after a timeout, a cart line lost to another writer, the time budget, a blocked site, logins staying with their own store, and `compare_basket` (missing items, a failed store, unknown delivery, card prices, weight ranges, split), and matching (equal and unequal barcodes, brands in two alphabets, multipacks, candidates never counted in totals, remembered pairs).
- About 20 real requests run on the old servers and the new one: was the right store and product chosen, and how many calls and tokens did it take. Real carts are changed only with the user's consent.

## The old servers

The three old repositories stay as they are, and any of them can still be connected separately. Do not connect an old server and this one to the same store at the same time: the old one ignores the lock.

## Out of scope for version 1

Meal planning, price history, automatic substitutions, deciding by name that two products are the same, a CLI, publishing to npm, and a remote server for phone and web.
