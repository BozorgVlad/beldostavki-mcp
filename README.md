# beldostavki-mcp

One local MCP server for three Belarusian grocery deliveries: Edostavka (Evroopt), Gippo and Green. An agent can search all of them at once, read product cards, carts and past orders. It cannot place or pay for an order.

This is an unofficial project. The stores do not support it and can change their sites at any time.

## Status

Reading and comparing work. Changing carts is planned; until then change carts with the separate servers.

## Install

Node.js 22 or newer.

```bash
npm install
npm run build
claude mcp add --scope user beldostavki -- node "<path>/beldostavki-mcp/dist/src/index.js"
```

Other clients start the same command: `node <path>/beldostavki-mcp/dist/src/index.js`.

To use only some stores, add `--stores`:

```bash
claude mcp add --scope user beldostavki -- node "<path>/beldostavki-mcp/dist/src/index.js" --stores gippo,green
```

## Tools

| Tool | What it does |
|---|---|
| `search_products` | searches one or more stores, up to 20 queries per call |
| `get_product` | ingredients, nutrition, stock, reviews (Edostavka) |
| `compare_basket` | prices one shopping list in several stores; not offered with a single store |
| `get_cart` | carts with totals and known delivery terms |
| `get_orders` | products of past orders |
| `login` | opens a window where you sign in yourself |
| `get_delivery_address` | saved addresses (Gippo and Green) |

## Signing in

Search works without a login. Signing in to Edostavka needs Chrome or Edge; if it is not found, set its path in `CHROME_PATH`. For carts and orders the agent calls `login`, and a page or a browser window opens on your computer. Your phone number and SMS code go to the store only; the agent never sees them.

Logins are kept in your home folder and shared with the separate servers: `~/.edostavka-mcp`, `~/.gippo-market-mcp`, `~/.greendostavka-mcp`. To sign out, delete the file inside.

## Comparing a list

The agent finds products with `search_products` and passes its picks to `compare_basket`. The answer has the lines and totals of each store, totals over the items found in every store, the cheapest split, and the delivery terms the stores report. It names no winner.

For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then it offers up to three similar products, which are never counted.

Pairs that the agent marks as exactly the same product are kept in `~/.beldostavki-mcp/matches.json`, store names and product ids only. A later exact pick replaces a wrong pair. To forget all pairs, delete the file.

## When Edostavka stops answering

Edostavka sometimes shows a browser check or limits requests. The server then leaves it alone for one hour and says when it will try again. It does not try to get around the check. The other stores keep working.

## Development

```bash
npm test
```
