# 17. No ordering and no payment, and what else is left out

Date: 2026-12-25 · Status: accepted for ordering and slots, open for the rest

## Context

The list of what the first version leaves out was written on 2026-12-24. A product review a day later went through it again.

## Decision

The server fills a cart and stops there. It never places or pays for an order and never chooses a delivery slot. The user does that on the store's site.

Also left out:

| What | Why | Status |
|---|---|---|
| Menus and recipes | an agent does that without the server | not planned |
| History of prices | too early | open |
| Personal offers, coupons, bonuses, lists of discounts | other things came first; an old price and the card price are shown | open |
| Delivery slots to look at | other things came first; only the minimum orders are read | open |
| Status and delivery time of Edostavka's orders | not known whether the site gives them to programs | open |
| Publishing to npm | the reason was not recorded | open |

## Why

- Ordering and paying were judged too risky. A mistake in a cart can still be put right on the site.
- The request that chooses a slot in Edostavka changes what the user has chosen on the site, so it is never sent. A test checks that reading the cart does not send it.

## Consequences

- Every purchase ends in the browser. Answers about a cart say how to open the right one, because signing in there with another number shows another cart.
- The final price can differ from the comparison by coupons, bags and the weight of the packs.
- For Edostavka the agent cannot tell a cancelled order from a purchase. The tool description says so.
