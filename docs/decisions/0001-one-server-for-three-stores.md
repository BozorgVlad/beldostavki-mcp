# 1. One MCP server for three stores, and the old servers stay

Date: 2026-12-24 · Status: accepted

## Context

Edostavka, Gippo and Green each had an MCP server of their own. The 22 tools shared names but not units, ids or answer formats, so an agent could not compare stores without mistakes. The server has to work in several clients: Claude, Pi and T3.

## Decision

One new local server in its own repository, with one adapter for each store. The three old servers stay as they are and can still be connected. The flag `--stores` limits the new server to some of the stores.

## Why

- A gateway in front of the old servers needs almost no code, but keeps all 22 tools and the different units and ids.
- A command line tool with an instruction file works only where the agent has a terminal. It can be added later over the same code. MCP works in all three clients.
- One server without a comparison tool leaves the arithmetic to the agent, which gets it wrong.
- A planner that builds a whole basket for a budget would have the server guess tastes, which an agent does better.
- The old servers were first meant to be archived. They stayed because somebody may want to connect one store alone. For the same reason `--stores` stayed, although a store can also be named in every request.

## Consequences

- A fix in shared code helps all stores, and a mistake there breaks all of them. Unit conversion is tested for each store.
- One failing store does not hide the others: each has its own status in the answer.
- Fixes made here do not reach the old servers.
- An old server and this one must not serve the same store together: the old one ignores the [lock](0008-lock-between-processes.md).
- Both use the same login files, so nobody had to sign in again.
