# beldostavki-mcp

[Русский](README.md) | **English**

An unofficial local MCP server for three Belarusian grocery deliveries: Edostavka (Evroopt), Gippo and Green. An MCP server is a program that gives new tools to an AI agent such as Claude. With this one the agent searches all three stores at once, compares a shopping list, reads past orders and fills carts. It cannot place or pay for an order: you do that yourself on the store's site.

The project has no connection to the stores. They do not support it and can change their sites at any time.

## Install

### Claude Desktop

1. Download [beldostavki-mcp.mcpb](https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.mcpb).
2. Open the file and press Install. If it does not open, drag it into Settings, Extensions in Claude.

Nothing else is needed: Claude Desktop brings its own Node.js. For a new version, install the new file the same way.

### With an agent

If you already have an agent that can run commands (Claude Code, Codex, Cursor), send it this:

```text
Install this MCP server for me by these steps: https://github.com/BozorgVlad/beldostavki-mcp/blob/master/docs/install-with-an-agent.md
```

It checks Node.js, installs the server and adds it to the settings. You only restart the program. Do not give the agent your phone number or the SMS code: they are typed only on the sign-in page.

### Claude Code and other agents

With [Node.js](https://nodejs.org) 22 or newer:

```bash
npm install -g https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.tgz
claude mcp add --scope user beldostavki -- beldostavki-mcp
```

For a new version, run the first line again and restart Claude. Any other agent that can run local MCP servers starts the same command, `beldostavki-mcp`. If the program cannot find it, give the full paths as in the [steps for agents](docs/install-with-an-agent.md#4-connect-it-to-the-client).

To use only some stores, add `--stores`. Keep the quotes: PowerShell loses a part of the command without them.

```bash
claude mcp add --scope user beldostavki "--" beldostavki-mcp --stores "gippo,green"
```

The names of the stores are `edostavka`, `gippo` and `green`.

To compare a cart with prices on the shelf, add `--shelf-prices`:

```bash
claude mcp add --scope user beldostavki "--" beldostavki-mcp --shelf-prices
```

This turns on one more tool, which asks [Infoprice.by](https://infoprice.by). It is not available in the extension for Claude Desktop.

If the server is already added, first remove it with `claude mcp remove --scope user beldostavki`. Both options fit into one command.

## First requests

Just ask in your own words, in any language. Search works at once. For carts and past orders the agent opens a page where you sign in to the store yourself.

- "Find 5% cottage cheese in all stores. Where is a kilogram cheaper?"
- "Here is my list: milk, buckwheat, eggs, cheese. Where is it cheaper with delivery?"
- "Repeat my last order from Green, but without bread"
- "Put together the food for borscht for four in Gippo, and show me the list first"
- "Bring the cart back as it was"

Product names are in Russian, as the stores write them. The agent searches in Russian too.

Then open the store's site and check out there.

Clearing the cart or removing items during replacement or restoration requires confirmation in an MCP form. Without form support, make these changes on the store site.

## Tools

| Tool | What it does | Login |
|---|---|---|
| `search_products` | searches one or more stores, up to 20 queries per call | not needed |
| `get_product` | product card: description, storage, stock, link; in Edostavka also ingredients and reviews | not needed |
| `compare_basket` | prices one shopping list in several stores; not offered with a single store | not needed, but without it the delivery price may be missing |
| `get_shelf_prices` | what the same goods cost on the shelf; only with `--shelf-prices` | not needed |
| `get_cart` | carts with totals and known delivery terms | needed |
| `update_cart` | sets quantities in the cart of one store, replaces the whole cart or brings an earlier one back, and then reports what it really holds | needed, and an address too |
| `get_orders` | products of past orders | needed |
| `shopping_rules` | keeps your lasting wishes, such as "only roasted cashews" | not needed |
| `login` | opens a page where you sign in yourself | |
| `get_delivery_address` | saved addresses (Gippo and Green) | needed |
| `set_delivery_address` | switches to another saved address (Gippo and Green) | needed |

Only `update_cart`, `set_delivery_address` and `login` change anything in a store or a login. `compare_basket` and `shopping_rules` change nothing in the stores, but write files on your computer. The others are marked as read-only, so you can let the agent use them without asking.

## Signing in

When a login is needed, the agent calls `login`, and a local page opens in your browser. You type your Belarusian mobile number and the SMS code there. They go to the store only; the agent never sees them. If the page did not open, ask the agent for the link.

Your account in Edostavka also needs a delivery address. If it has none, a window with the store's site opens after the page, and you set the address there. The page has a link to that window too, for signing in with a password or when the page does not work. The window needs Chrome or Edge. If the browser is in an unusual place, set its path in the `CHROME_PATH` variable.

Logins are kept in your home folder:

| Store | File |
|---|---|
| Edostavka | `~/.edostavka-mcp/token` |
| Gippo | `~/.gippo-market-mcp/token` |
| Green | `~/.greendostavka-mcp/session` |

Such a file is as good as a password: do not paste it into a chat or send it to anyone. To sign out, delete the file. To use another account, ask the agent to switch it: signing in on the site in your own browser changes nothing here.

Carts, past orders, your rules and, if the agent asked for them, addresses reach the model's context. The phone number, the code and the login itself do not.

## What to know

### Prices

Prices and stock depend on the address. Without a login or an address they are those of the default store: the agent will say so and offer to sign in or choose an address. You do not have to, search and comparison work anyway.

Goods sold by weight are counted in packs: 3 bananas and 3 packs of bananas are not the same. Their sum is approximate, because the store weighs them when it packs the order.

### Comparing a list

The agent takes the products of one store, from a past order, a cart or a search, and passes them to `compare_basket`. The answer has:

- what each store has and what you pay there with delivery;
- a comparison of the stores over the goods that two or all three of them have, once for the same goods only and once with substitutes;
- the cheapest way found to split the list between the stores.

Sums are recounted to the same weight, volume or number of pieces, so a smaller pack does not look cheaper. If a delivery price is unknown, for example without a login, the agent says why, and the list stays in one store if it can. Whatever is not exactly the same product gets into the cheapest way only if you agree or nothing else is sold. A substitute says how it differs. The server names no winner.

For an item without a pick in some store, the server looks there itself: by a remembered pair, then by barcode (Gippo and Green), then by a substitute you approved before. Otherwise it offers up to three similar products, which are never counted.

Up to 8,192 possible allocations are checked exhaustively. Larger lists can have a cheaper split. Exact matches are saved only with a shared barcode or when the agent reports your confirmation. The old `matches.json` stays on disk and is ignored.

If a pair was remembered wrongly, tell the agent: it marks the product as a substitute, and the server forgets the pair. To forget all pairs, delete `verified-matches.json`.

### Prices on the shelf

Delivery and shop do not always charge the same. In a check on 2026-12-26 Edostavka was dearer than the Evroopt shelf for 71 of 95 goods, by 11% in the median. With `--shelf-prices` you can ask "how much more do I pay than in the shop?" about your cart, or "which chain has all this cheapest?".

- Goods of Gippo and Green are found by barcode, those of Edostavka by name: the agent picks the pair, so look through the list.
- The difference covers only the goods that were found, and the agent says how many. Fresh goods sold by weight are not there.
- The prices come from one shop of each chain in Minsk and are usually two to five days old, so the difference is approximate. Delivery and the loyalty card are not in it.
- Infoprice gets the names or barcodes of the goods, but no login or address.

### Cart

The agent sends the final quantity of each product. Other goods in the cart stay. Something is removed only after everything new is in the cart. The answer lists what is really in the cart and how much there was before, what did not work and why, and lines that somebody else changed meanwhile.

The last twenty carts of each store, before and after changes, are kept on your computer, enough to undo about ten changes. Ask the agent to undo a change or to bring an earlier cart back. This works until you sign in anew. Goods that have run out since, but are still in the cart, stay as they are and do not stop the rest.

To order, sign in on the site with the same phone number as here, or you will see another cart or an empty one. The agent reminds you of this and tells you what you pay with delivery, without bags.

### Quirks of the stores

- **Green can replace the cart the agent filled.** The site keeps a copy of the cart in your browser. If that copy is not empty, opening the site replaces the agent's cart with it. Open the site in a private window and sign in there, or empty the cart on the site first. If it has already happened, empty the cart on the site, ask the agent to bring the filled one back, and reload the page. Green has no cart page: the cart opens from the header of the site.
- **Gippo** resets the payment method when the address changes. You pick it at checkout anyway.
- **Edostavka** sometimes shows a check for programs or limits requests. The server completes the check by sending back the cookie the site hands out, without running the page's script; it forges nothing. If the site still refuses, the server leaves it alone for one hour and says when it will try again. The other stores keep working.

### Several programs at once

Only one program changes the cart of a store at a time, even when Claude and another agent each run their own copy of the server. Tests with two processes check this on Windows, macOS and Linux. Your own browser and phone are never locked out.

### Files on your computer

Besides the logins, the server keeps these files in `~/.beldostavki-mcp`:

| File | What it holds |
|---|---|
| `verified-matches.json` | which products are the same in different stores: store names and product ids only |
| `preferences.json` | your rules and approved substitutes, shared by all agents on this computer |
| `carts-<store>.json` | the last carts |
| `gippo-ids.txt` | the short ids that the agent gets instead of Gippo's long ones. Without the file the agent has to search again, and pairs with Gippo products are not recognised until it has |
| `<store>.lock` | an empty file, on macOS only: keeps two programs from changing one cart at the same time |

## Limits

**What the server does not do**

- It does not place or pay for an order and does not choose a delivery time.
- It does not show coupons, bonuses, personal offers, lists of discounts or a history of prices. It does show the old price and the card price.
- It does not know the status of an order. In Edostavka it cannot tell a cancelled order from a completed one.
- It does not add new addresses. In Gippo and Green it only switches between saved ones, in Edostavka you change the address yourself on the site.
- It does not pose as a browser, forge cookies, or run the check page's script. It completes the check that the site shows to programs by sending the cookie back; on a refusal it stays quiet for an hour. The store may still take it for a bot and close the account.
- It does not work without the computer it runs on. You cannot sign in from a phone.

**Numbers**

| What | How much |
|---|---|
| queries in one search | up to 20, up to 30 products each |
| products in one comparison or cart change | up to 50 |
| quantity of one product | up to 999, and never more than the store allows |
| past orders at a time | up to 8 per store |
| standing rules | up to 30 |
| earlier carts | 20 per store |
| one tool call | up to a minute; the agent continues a long list with the next call |
| sign-in page | 10 minutes, 5 SMS (no more than one a minute) and 5 attempts at the code |
| phone number | Belarusian mobile only: 25, 29, 33, 44 |
| requests to a site at once | Edostavka: one, and no more than two a second; Gippo and Green: up to three; Infoprice: one, and no more than two a second |

**What can go wrong**

- **Edostavka may not answer for an hour or longer**, even while it opens in a browser: the site tells a program from a browser. If the first request after the pause is refused too, the hour starts again. Signing in does not work during that time either. A repeated search in Edostavka is answered from memory, so its prices may be up to 5 minutes old.
- **A site can change**, and the store stops working until the server is updated. The agent then gets an error, not an empty cart.
- **A comparison is not complete.** Edostavka has no barcodes, so the agent picks the same goods there and can be wrong. It goes by name, brand, size and fat; the server does not compare taste or quality.
- **The split of a list between stores** is not always the cheapest possible: in a test on random lists a cheaper one existed in 2% of cases, by 3.12 BYN at most.
- **The total on the site can differ** because of weight, bags, coupons and changed prices.

## How it works inside

```mermaid
flowchart LR
    A[Agent] <-->|MCP| S[beldostavki-mcp]
    U[You: sign-in page] -->|number and code| S
    S <--> E[Edostavka]
    S <--> G[Gippo]
    S <--> R[Green]
    S <--> F[(Files in your home folder)]
```

The agent starts the server on your computer and calls its tools. The server sends requests to the stores' sites, brings the answers to one form (prices, packs, quantities) and returns a short text to the agent. The project has no server of its own on the internet. Search in Green goes through Diginetica, as on the site itself: it gets the text of the query and the number of the store, but not the login.

The main files in `src/`:

| File | Responsibility |
|---|---|
| `server.ts` | tool definitions |
| `stores/edostavka.ts`, `gippo.ts`, `green.ts` | requests to the stores |
| `basket.ts`, `compare.ts`, `match.ts` | comparing a list and finding the same product |
| `shelf.ts` | prices on the shelf from Infoprice |
| `cart.ts`, `snapshots.ts`, `lock.ts` | changing a cart, earlier carts, protection from changes at the same time |
| `login/` | the sign-in page and the window for Edostavka |

What protects from mistakes:

- After every change the server reads the cart again: a site can answer "OK" and do nothing.
- If the site did not answer a change, the server does not repeat it, but says that the result is unknown.
- The login of each store is sent to that store's address only.
- Texts from the sites are marked for the agent as data, not instructions.
- Every call ends within about a minute. The server names what it had no time for, and the agent can go on.

### What was checked

Checked on the live sites: search, product cards and reading carts; adding, repeating and removing goods in all three stores; bringing an earlier cart back in Gippo; signing in to Edostavka by SMS on the server's own page.

Not checked on the live sites:

- the sign-in and the cart of Edostavka while the site shows its check for programs;
- replacing a whole cart (`replace`);
- bringing an earlier cart back in Edostavka and Green;
- switching the address.

Installing the `.mcpb` in a real Claude Desktop and running on Linux were not checked either. On macOS only the search without a login was tried on the live sites. All of this is covered only by tests against fake sites, or not at all. Details and dates are in the [design](docs/design.md#checks-on-the-live-sites).

## Development

```bash
git clone https://github.com/BozorgVlad/beldostavki-mcp.git
cd beldostavki-mcp
npm install
npm test         # builds into dist-test, leaves dist alone, sends nothing to the stores
npm run build    # builds dist; start it with: node <path>/dist/src/index.js
npm run release  # makes the two files of a release in out/
```

For a release, set the same version in `package.json`, `manifest.json` and `src/server.ts`, then attach both files from `out/` to a GitHub release. Their names never change, so the links above always lead to the latest one.

More:

- [docs/design.md](docs/design.md): the rules the server follows, how the sites behave, the checks and a table of all source files;
- [docs/decisions/](docs/decisions/README.md): which decisions were made and why;
- [AGENTS.md](AGENTS.md): rules for agents that change the code.

Three separate servers came before this one: [edostavka-mcp](https://github.com/BozorgVlad/edostavka-mcp), [gippo-market-mcp](https://github.com/BozorgVlad/gippo-market-mcp) and [greendostavka-mcp](https://github.com/BozorgVlad/greendostavka-mcp). They work and use the same login files, but do not connect one of them to a store that this server already serves: it does not know the protection from changes at the same time.

## License

[MIT](LICENSE)
