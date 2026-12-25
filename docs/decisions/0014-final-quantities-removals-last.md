# 14. Set final quantities, remove last, then read the cart again

Date: 2026-12-24 · Status: accepted

## Context

An agent repeats calls, stores answer "OK" to things they did not do, and a call can end halfway. The cart is real, and the user may order without looking at it closely.

## Decision

- `update_cart` takes the final quantity of each product, not an addition. 0 removes it. Other goods stay, unless `replace` is given.
- New goods are written first. Something is removed only when everything new is in the cart.
- After writing, the server reads the cart again and reports what is there: `done`, `problems` with the reason, and lines that somebody else changed.
- More than a store sells at once is cut to its limit and reported as `adjusted`.

## Why

- Repeating "add two" gives four. Repeating "there should be two" is safe, and what is already right is not sent again.
- If the new product turns out to be unavailable, a swap in the other order loses the old one as well.
- A list of requests that were accepted says little. The review found cases where a removal that had failed was reported as done.
- Cutting to the limit saves a refusal and a second call.

## Consequences

- One product that cannot be added holds back all removals of the call. They are reported, and the agent can repeat them alone.
- Each change costs more requests, because the cart is read before and after it.
- If the cart cannot be read after a write, the whole answer is `unknown`, and the agent has to look at the cart first.
- An agent that means "one more" has to know how many are there. The description also tells it to ask first when the cart holds goods the user did not speak of.
