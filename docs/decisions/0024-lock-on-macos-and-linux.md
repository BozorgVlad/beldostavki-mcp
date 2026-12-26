# 24. The lock between processes on macOS and Linux too

Date: 2026-12-26 · Status: accepted

## Context

The lock of [8](0008-lock-between-processes.md) worked between processes on Windows only. Elsewhere two clients could still overwrite each other's changes in Green. The test of two processes was skipped there, and on macOS it failed once it was turned on.

## Decision

Each system uses a lock that its kernel takes away from a dead process:

- Windows: the named pipe, as before.
- macOS: the file `~/.beldostavki-mcp/<store>.lock`, opened with `O_EXLOCK`.
- Linux: an abstract Unix socket, `beldostavki-mcp-<user id>-<store>`.

The waiting, `busy` and the order inside one process stay the same.

## Why

- [8](0008-lock-between-processes.md) turned down a lock file because it stays behind when its owner dies. Here only the empty file stays. The lock belongs to the open file, and the kernel drops it with the process.
- The file is never deleted. Otherwise one process could lock the deleted file and another a new one with the same name.
- The file is in the home folder, not in the temporary one, because `TMPDIR` can differ between a terminal and a desktop app.
- Linux has no `O_EXLOCK`, and Node.js offers no other file lock. macOS has no abstract sockets. An ordinary socket file stays behind like a lock file.
- Abstract names are shared by all users of a computer, so the name has the user id.

## Consequences

- The test of two processes runs in CI on Windows, macOS and Linux. No client was tried live on Linux.
- If the lock file cannot be opened, nothing is changed and the answer names the file.
- On Linux, processes in different containers do not see each other's lock.
- On another system there is still a lock inside one process only.
