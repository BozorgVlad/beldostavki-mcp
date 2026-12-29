# Decisions

Why this server is the way it is. Each file records one decision: the situation, what was decided, what else was considered, and what it costs. A decision that was changed later keeps its file and points to the new one. The rules that follow from them are in the [design](../design.md). If a file here and the code disagree, the code is right and the file needs a correction.

| N | Decision | Date | Status |
|---|---|---|---|
| [1](0001-one-server-for-three-stores.md) | One MCP server for three stores, and the old servers stay | 2026-12-24 | accepted |
| [2](0002-few-tools-writes-apart.md) | Few tools with a `store` parameter, reads apart from writes | 2026-12-24 | accepted |
| [3](0003-quantity-in-pieces-or-packs.md) | `quantity` always means pieces, or packs of weighed goods | 2026-12-24 | accepted |
| [4](0004-numbers-not-a-winner.md) | Compare what the buyer pays, and name no winner | 2026-12-24 | accepted |
| [5](0005-short-answers-as-tables.md) | Short answers: only useful fields, as text tables | 2026-12-24 | accepted |
| [6](0006-english-code-russian-readme.md) | English inside, Russian for the user | 2026-12-24 | accepted |
| [7](0007-end-within-a-minute.md) | End every call within a minute, and say what was not done | 2026-12-24 | accepted |
| [8](0008-lock-between-processes.md) | A lock between processes through a Windows pipe | 2026-12-24 | amended by 24 |
| [9](0009-do-not-get-around-protection.md) | Never get around a store's protection: stop, wait, ask less | 2026-12-24 | amended by 22 |
| [10](0010-fake-sites-and-consent.md) | Tests use fake sites, live writes need consent | 2026-12-24 | accepted |
| [11](0011-barcode-then-agent.md) | Match goods by barcode, then let the agent decide and remember it | 2026-12-24 | accepted |
| [12](0012-login-stays-out-of-the-model.md) | Sign in on a local page, so the model never sees the login | 2026-12-24 | accepted |
| [13](0013-edostavka-in-a-browser-window.md) | Edostavka: sign in on the store's site in a separate window | 2026-12-24 | replaced by 21 |
| [14](0014-final-quantities-removals-last.md) | Set final quantities, remove last, then read the cart again | 2026-12-24 | accepted |
| [15](0015-short-ids-for-gippo.md) | Short ids for Gippo products | 2026-12-25 | accepted |
| [16](0016-tests-in-their-own-folder.md) | Tests are built into a folder of their own | 2026-12-25 | accepted |
| [17](0017-what-is-left-out.md) | No ordering and no payment, and what else is left out | 2026-12-25 | accepted, partly open |
| [18](0018-substitutes-only-with-approval.md) | A substitute needs the user's approval, and it is remembered | 2026-12-25 | accepted |
| [19](0019-keep-earlier-carts.md) | Keep earlier carts, so that a change can be undone | 2026-12-25 | accepted |
| [20](0020-install-from-one-file.md) | Install from one file, or with one command | 2026-12-25 | accepted |
| [21](0021-edostavka-on-our-own-page.md) | Edostavka: sign in on our own page, the window only for the address | 2026-12-25 | accepted, not tried live |
| [22](0022-pass-the-check-as-given.md) | Pass the site's check for programs as given, and pause when it fails | 2026-12-25 | accepted |
| [23](0023-shelf-prices-from-infoprice.md) | Shelf prices from Infoprice, as a tool that is off by default | 2026-12-26 | accepted |
| [24](0024-lock-on-macos-and-linux.md) | The lock between processes on macOS and Linux too | 2026-12-26 | accepted |
| [25](0025-cart-and-comparison-checks.md) | Confirm removals, verify pairs and check small splits exhaustively | 2026-12-29 | accepted |
