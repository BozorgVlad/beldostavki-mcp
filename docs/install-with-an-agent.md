# Installing with an agent

These steps are for an AI agent whose user has asked it to install this server. A person can follow them too. What the server does is in the [README](../README.en.md).

The user has asked for the installation only. Do not sign in to a store and do not change a cart unless they ask for that.

## 1. Claude Desktop

If the user talks to you in Claude Desktop and does not need the server elsewhere, use the bundle. Give them this link, ask them to open the file and press Install, and go to step 5:

https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.mcpb

## 2. Check Node.js

```bash
node --version
```

It has to be 22 or newer. If it is missing or older, ask the user before you install or update it.

## 3. Install the package

```bash
npm install -g https://github.com/BozorgVlad/beldostavki-mcp/releases/latest/download/beldostavki-mcp.tgz
```

If npm has no right to write (`EACCES`, usual on macOS and Linux), do not use `sudo`. Tell the user, and offer Node.js from a version manager such as nvm, or another folder with `npm config set prefix`.

## 4. Connect it to the client

Find two full paths:

```bash
node -p process.execPath
npm root -g
```

The first is `<node>`. The server is `<npm root>/beldostavki-mcp/dist/src/index.js`. Full paths are the safe choice: on Windows some clients cannot start the short command `beldostavki-mcp`, and apps on macOS may not see Node.js from a version manager.

**Claude Code**

```bash
claude mcp add --scope user beldostavki "--" "<node>" "<npm root>/beldostavki-mcp/dist/src/index.js"
```

**Codex**

```bash
codex mcp add beldostavki "--" "<node>" "<npm root>/beldostavki-mcp/dist/src/index.js"
```

**Cursor and most other clients** read a JSON file, for Cursor `~/.cursor/mcp.json`. Check the documentation of the client for the place and the name of the outer field. Add the entry to what is there and keep the other servers. In JSON write Windows paths with `/`.

```json
{
  "mcpServers": {
    "beldostavki": {
      "command": "<node>",
      "args": ["<npm root>/beldostavki-mcp/dist/src/index.js"]
    }
  }
}
```

Options go after the path, only if the user wants them:

| Option | What it does |
|---|---|
| `--stores "gippo,green"` | connects only these stores; the names are `edostavka`, `gippo` and `green` |
| `--shelf-prices` | adds a tool that compares a cart with prices on the shelf |

Keep the quotes around `--` and the list: PowerShell loses them otherwise, and the command fails with `unknown option`. If the server is already added, first run `claude mcp remove --scope user beldostavki`.

If the client has a time limit for a tool call, it should be at least 60 seconds.

## 5. Restart and check

The tools appear only after the client is restarted, so ask the user to do that and to come back. Then call `search_products` with the query `молоко`. It needs no login. Prices from at least one store mean that the server works.

Tell the user what they can ask now, for example "Here is my list: milk, buckwheat, eggs. Where is it cheaper with delivery?"

## Signing in

Search works without it. Carts and past orders need it: call `login` when the user wants them. A page opens in their browser, and they type the phone number and the SMS code there. Never ask for either in the chat, and never read or show the files with saved logins.

## If something is wrong

| What you see | What to do |
|---|---|
| `ENOENT`, or the client cannot start the command | use the full paths from step 4 |
| `Unknown option '--shelf-prices'` | the installed version is older than the option: repeat step 3, or leave the option out |
| no tools after the restart | run the command from step 4 in a terminal: it has to wait silently; an error is printed there |
| one store fails and the others answer | it is that store, not the installation: tell the user what the answer says |

To update, repeat step 3 and restart the client. To remove the server, take its entry out of the client and run `npm uninstall -g beldostavki-mcp`. Saved logins stay in the home folder; the README lists the files. Delete them only if the user asks.
