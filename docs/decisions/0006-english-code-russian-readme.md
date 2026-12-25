# 6. English inside, Russian for the user

Date: 2026-12-24, README 2026-12-25 · Status: accepted

## Context

The stores and the names of their goods are in Russian. The code is read by developers, the tool descriptions by a model.

## Decision

- Code, comments, documents, commit messages, tool descriptions, field names and error messages are in English.
- Product names, descriptions and reviews stay as the store wrote them. Search queries are in Russian.
- The local sign-in page is in Russian.
- `README.md` is Russian and `README.en.md` is English, with a link to the other at the top. The same rule came from `edostavka-mcp`.

## Why

- The owner finds English code and documents nicer to read. English descriptions usually also take fewer tokens than Russian ones.
- The search of the stores expects Russian words, and the tool description says so.
- In `edostavka-mcp` the English README came first at the beginning, because GitHub does not choose a language for the reader. The owner turned it round. The reason was not recorded.

## Consequences

- An agent answers in the language the user writes in, whatever the language of the tools.
- There are two kinds of error messages: English ones for the model, and Russian ones for the sign-in page. An English one must not reach that page.
- Both READMEs have to be changed together. Nothing checks that.
