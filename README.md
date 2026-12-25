# beldostavki-mcp

One local MCP server for three Belarusian grocery deliveries: Edostavka (Evroopt), Gippo and Green. An agent can search all of them at once, compare a shopping list, read past orders and fill carts. It cannot place or pay for an order.

This is an unofficial project. The stores do not support it and can change their sites at any time.

## Install

### Claude Desktop

1. Download [beldostavki-mcp.mcpb](https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.mcpb).
2. Open the file and press Install. If it does not open, drag it into Settings, Extensions in Claude.

Nothing else is needed: Claude Desktop brings its own Node.js. For a new version, install the new file the same way.

### Claude Code

With [Node.js](https://nodejs.org) 22 or newer:

```bash
npm install -g https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.tgz
claude mcp add --scope user beldostavki -- beldostavki-mcp
```

For a new version, run the first line again and restart Claude. Any other MCP client starts the same command, `beldostavki-mcp`.

To use only some stores, add `--stores`:

```bash
claude mcp add --scope user beldostavki -- beldostavki-mcp --stores gippo,green
```

## First steps

Just ask, in any language. Search works at once. For carts and past orders the agent opens a window where you sign in to the store yourself.

- «Найди творог 5% во всех магазинах, где дешевле за килограмм?»
- «Вот список: молоко, гречка, яйца, сыр. Где выгоднее с доставкой?»
- «Повтори мой последний заказ из Green, но без хлеба»
- «Собери в Gippo продукты для борща на четверых, сначала покажи список»
- «Верни корзину, как была»

Then open the store's site and check out there.

## Tools

| Tool | What it does |
|---|---|
| `search_products` | searches one or more stores, up to 20 queries per call |
| `get_product` | ingredients, nutrition, stock, reviews (Edostavka) |
| `compare_basket` | prices one shopping list in several stores; not offered with a single store |
| `get_cart` | carts with totals and known delivery terms |
| `update_cart` | sets quantities in the cart of one store, replaces the cart or brings an earlier one back, and reports what it really holds afterwards |
| `get_orders` | products of past orders |
| `shopping_rules` | keeps your lasting wishes, such as "only roasted cashews" |
| `login` | opens a window where you sign in yourself |
| `get_delivery_address` | saved addresses (Gippo and Green) |
| `set_delivery_address` | switches to another saved address (Gippo and Green) |

Only `update_cart`, `set_delivery_address` and `login` change anything in a store or a login. `compare_basket` changes no store, but remembers exact pairs and approved substitutes on your computer, and `shopping_rules` keeps your rules there. The others are marked as read-only, so a client can allow them without asking.

## Signing in

Search works without a login. For carts and orders the agent calls `login`, and a page opens in your browser. Your account in Edostavka also needs a delivery address: if it has none, a window with the store's site opens after the page, and you set it there. The page has a link to that window too, for signing in with a password or when the page does not work. The window needs Chrome or Edge; if it is in an unusual place, set its path in `CHROME_PATH`. Your phone number and SMS code go to the store only; the agent never sees them.

Logins are kept in your home folder and shared with the separate servers: `~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`. To sign out, delete the file inside. To use another account, ask the agent to switch it: signing in on the site in your own browser changes nothing here.

## Comparing a list

The agent takes the products of one store, from a past order, a cart or a search, and passes them to `compare_basket`. The answer has the lines of each store and what you pay there with delivery, a comparison of the stores over the goods they share, once for the same goods only and once with substitutes, and the cheapest way to split the list. Sums are recounted to equal amounts, so a smaller pack does not look cheaper. A substitute says how it differs. The answer names no winner.

For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then by a substitute you approved before. Otherwise it offers up to three similar products, which are never counted.

Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file. `gippo-ids.txt` beside it holds the short ids that the agent gets instead of Gippo's long ones; without it the agent has to search again, and pairs with Gippo products are not recognised until it has.

## Filling a cart

The agent sends the final quantity of each product: pieces, or packs for goods sold by weight. Other goods in the cart stay. Something is removed only after everything new is in the cart. The answer lists what is really in the cart, what did not work and why, and lines that somebody else changed meanwhile.

The last twenty carts of each store, before and after changes, are kept on your computer, enough to undo about ten changes. They can be brought back while you stay signed in: ask the agent to undo a change or to bring an earlier cart back. Goods that have run out since, but are still in the cart, stay as they are and do not stop the rest.

To order, sign in on the site with the same phone number as here, or you will see another cart or an empty one. The agent tells you this together with what you pay with delivery, without bags.

Your rules and approved substitutes are in `~/.beldostavki-mcp/preferences.json`. All clients on this computer share them.

- **Green** opens the cart from the header of any page. It also keeps a copy of the cart in your browser. If that copy is not empty, opening the site replaces the cart the agent filled. Open the site in a private window and sign in there, or empty the cart on the site first. If it has already happened, empty the cart on the site, ask the agent to bring the filled one back, and reload the page.
- **Gippo** resets the payment method when the address changes. You pick it at checkout anyway.
- **Edostavka** asks for a delivery address first. If the account has none, `login` opens a window where you set it.

Only one change of a store runs at a time, also when Claude, Pi and T3 each run their own copy of this server. That works on Windows. On other systems two copies can overwrite each other's changes in Green. Your own browser and phone are never locked out.

## When Edostavka stops answering

Edostavka sometimes shows a browser check or limits requests. The server then leaves it alone for one hour and says when it will try again. It does not try to get around the check. The other stores keep working.

## Development

```bash
git clone https://github.com/BozorgVlad/beldostavki-mcp.git
cd beldostavki-mcp
npm install
npm test         # builds into dist-test and leaves dist alone
npm run build    # builds dist; a client can start it with: node <path>/dist/src/index.js
npm run release  # makes the two files of a release in out/
```

For a release, set the same version in `package.json`, `manifest.json` and `src/server.ts`, then attach both files from `out/` to a GitHub release. Their names never change, so the links above always lead to the latest one.

The three separate servers that came before this one are no longer needed. Do not connect one of them to a store that this server fills too: they do not know its lock.

The [design](docs/superpowers/specs/2026-12-24-beldostavki-mcp-design.md) has the rules the server follows and a table of the source files. The plans it was built from are in the git history only.
