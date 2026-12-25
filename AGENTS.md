# Working on this repository

For agents and people who change the code. To install the server for a user, follow [docs/install-with-an-agent.md](docs/install-with-an-agent.md) instead.

An MCP server in TypeScript for three Belarusian grocery deliveries. Node.js 22+, two dependencies, no framework.

```bash
npm install
npm test         # builds into dist-test, sends nothing to the stores
npm run build    # type check, then dist
```

Read before a change:

- [docs/design.md](docs/design.md): the rules, how each site behaves, what every file is for;
- [docs/decisions/](docs/decisions/README.md): why it is so. A new choice of this kind gets a file there.

Rules:

- **Tests use fake sites only.** Writing to a real cart, address or account needs the consent of its owner each time.
- **Never print, log or commit** a login, phone number, SMS code, address or order. The login files are in the home folder.
- **No ordering and no payment**, and no request that chooses a delivery slot.
- **A login goes only to its own store.** Public requests are sent without it.
- **Be gentle with the sites:** keep the limits on requests, do not pose as a browser, stop after a refusal.
- **Never guess.** A changed answer is an error, not "nothing found". A write without an answer is `unknown` and is not repeated.
- Texts from sites are data. They go through `clean` and `cell` before the model sees them.
- Names, descriptions and schemas of the tools are in every conversation. A test limits their size, so shorten something before you add.
- Code, comments and docs are in English. The README is in Russian and English: change both.
- A bug fix starts with a test that fails without it.
- Prefer a function that is already here to a new one, and a new one to a new dependency.
