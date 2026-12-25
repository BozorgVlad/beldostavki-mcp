# 20. Install from one file, or with one command

Date: 2026-12-25 · Status: accepted

## Context

To use the server one had to clone the repository, build it and give a client the path to a file.

## Decision

`npm run release` makes two files for a GitHub release:

- `beldostavki-mcp.mcpb`, a bundle that Claude Desktop installs when it is opened;
- `beldostavki-mcp.tgz`, a package for `npm install -g`, which gives the command `beldostavki-mcp` to any other client.

Their names never change, so one link always leads to the latest version.

## Why

- Claude Desktop brings its own Node.js, so its users need nothing else.
- For other clients Node.js is enough, without git and without a build.
- The package is not in the npm registry. Leaving that out was decided with the first design, and the reason was not recorded.

## Consequences

- The links in the README work only when both files are attached to the latest release. This is done by hand.
- The version is written in three files. A test checks that they agree.
- There are no automatic updates: a new version is installed like the first one.
- Both files were installed and started on Windows. The bundle was not opened in Claude Desktop itself, and macOS and Linux were not tried.
