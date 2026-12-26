# 8. A lock between processes through a Windows pipe

Date: 2026-12-24 · Status: amended by [24](0024-lock-on-macos-and-linux.md)

## Context

Every client starts its own copy of the server. Green has no request to change one line: each write replaces the whole cart. When two clients changed the Green cart together, the changes of one were lost and the answer still said `ok`. A review reproduced this with the old server. A queue in memory does not help, because the processes do not share it.

## Decision

While the server changes a cart or an address, or saves a login, it holds a named pipe of that store. Only one process can own it. Another call waits up to 15 seconds and then answers `busy`, with nothing written. Calls inside one process wait in the same way.

## Why

- A lock file was the first idea. It stays behind when its owner dies. Windows takes the pipe away from a dead process, so nothing has to be cleaned up.
- Logins are saved under the same lock, so that one change of a cart never uses two accounts.
- The wait was 5 seconds in the first design. It became 15, because an agent may send several changes at once.

## Consequences

- On macOS and Linux there was a lock inside one process only. [24](0024-lock-on-macos-and-linux.md) changed that.
- The lock does not stop the user's own browser or phone, nor the old servers. So the whole cart is compared after a write, and lines that somebody else changed are reported.
- The files with product pairs and preferences are not under this lock. Two processes that save at the same moment can lose one of the changes.
