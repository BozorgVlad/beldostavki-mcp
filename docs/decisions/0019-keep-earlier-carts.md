# 19. Keep earlier carts, so that a change can be undone

Date: 2026-12-25 · Status: accepted

## Context

In a real session many goods were removed from a cart, and the server had kept no copy. Green adds another risk: its site keeps a copy of the cart in the browser, and opening the site can replace the cart the agent has filled.

## Decision

The server keeps the last twenty carts of each store in a local file, before the first write of a call and after the last one. `update_cart` returns `undo`, and `restore` brings that cart back. `get_cart` with `earlier` lists all of them.

## Why

- `restore` is a parameter of `update_cart` and not a new tool, because the [room for tool definitions](0002-few-tools-writes-apart.md) is short. It also goes through the same checks and the same order of writes.
- At first ten carts were kept, and only those before a change. Then a cart that Green's site had replaced could not be brought back. So the cart after a change is kept too, and the number was doubled to still cover ten changes.
- A cart is kept with a short hash of the login. Another account can never get it, and the login itself is not written down.

## Consequences

- `restore` removes everything that was added since, also by the user. It names what it removed.
- Goods that were out of stock when the cart was kept cannot be put back. They are named in `notRestored` if they are gone.
- After signing in again, earlier carts are usually not found, because the login is a new one.
- If the copy cannot be saved, the change goes on without `undo`.
- The file holds product names, quantities and sums, and stays on the computer. Nobody deletes it but the user.
