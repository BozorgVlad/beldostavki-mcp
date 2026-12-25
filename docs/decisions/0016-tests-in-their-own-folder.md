# 16. Tests are built into a folder of their own

Date: 2026-12-25 · Status: accepted

## Context

A client can start the server straight from `dist` of the working copy. `npm test` used to delete `dist` and build it again. Meanwhile a client could find nothing there, and a type error left a broken build for all of them.

## Decision

- `npm test` builds into `dist-test` and leaves `dist` alone.
- `npm run build` checks the types first and replaces `dist` only if they are right.
- `npm run release` builds in a third place, under `out`.

## Why

Testing must not touch what is in use. The full review of 2026-12-25 found this. No other way was recorded.

## Consequences

- After a change, `npm test` is not enough: clients get the new code only after `npm run build` and a restart. This is easy to forget.
- Two folders with nearly the same content. Both are ignored by git.
