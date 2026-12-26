# 23. Shelf prices from Infoprice, as a tool that is off by default

Date: 2026-12-26 · Status: accepted

## Context

The user expected Edostavka to charge what the Evroopt shop charges. It does not, as [11](0011-barcode-then-agent.md) shows. So "what does ordering cost me more than going to the shop" is a fair question, and no store answers it.

[Infoprice.by](https://infoprice.by) lists shelf prices of ten chains, Evroopt, Gippo and Green among them. It was turned down in [11](0011-barcode-then-agent.md) as a source of Edostavka's own prices. That still holds. Here the shelf price itself is wanted, and those are mostly right: in a small sample paired by name 11 of 14 were equal to Gippo's online prices and 7 of 8 to Green's.

## Decision

One more reading tool, `get_shelf_prices`, only when the server is started with `--shelf-prices`.

- The agent passes a store and product ids with quantities, for example a whole cart. The server looks for each product on Infoprice and compares it with the shelf of the same chain, or with all chains if asked.
- Goods of Gippo and Green are found by barcode and counted at once, if the code gives a single product whose size and percentage do not contradict.
- Other goods are looked for by the rules of `compare_basket`. Up to three candidates are offered and not counted. The agent picks one and calls again. A pick that is not a candidate of its product is refused.
- The server does the sums, each chain over the goods that it has. It says how many goods were counted, in which shop and on which days the prices were taken.
- What was not found, is sold by weight or failed is named, never guessed.

## Why

- Off by default: Infoprice has no official access for programs. The tool uses the requests of its own page, which can change or stop at any time. Whoever wants that turns it on. The other tools do not depend on it.
- Ids instead of names: the server knows the barcode, brand and size, and the agent has no queries to write.
- The server does the sums, as in [4](0004-numbers-not-a-winner.md), and the agent draws the conclusion.
- Two calls instead of an automatic choice, because of the mistakes counted in [11](0011-barcode-then-agent.md).

It was tried live as a guest on 2026-12-26. Of 20 usual goods of Edostavka 14 to 15 had candidates and 2 are sold by weight. By barcode 8 to 9 of 14 goods were counted at once in Gippo and 9 to 12 of 14 in Green.

## Consequences

- The difference is approximate: one shop of each chain, in Minsk, with prices usually two to five days old.
- Fresh goods sold by weight are not on Infoprice, so a part of most carts stays uncompared.
- Requests go one by one, at most two a second, and answers are kept in memory for six hours. Fourteen goods of Gippo took 25 seconds, and 1 second when asked again. A long list may need a second call, which goes on where the first one stopped.
- Infoprice gets the names or barcodes of the goods. It gets no login, address or quantity.
- The number of pieces in a pack, as of toilet paper, is compared only for goods found by barcode. Among the candidates the agent has to read the names.
- A picked pair is not remembered, so the agent picks again next time.
- The bundle for Claude Desktop starts without the flag, so the tool is not available there.
