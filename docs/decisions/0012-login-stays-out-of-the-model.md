# 12. Sign in on a local page, so the model never sees the login

Date: 2026-12-24 · Status: accepted

## Context

Carts and past orders need an account, and all three stores let a user sign in with a phone number and a code from an SMS. What is typed into a chat goes to the model and stays in the history.

## Decision

The tool `login` opens a page on the user's own computer. The user types the number and the code there, the server passes them to the store and keeps only the login, in a file in the home folder. Phone number, code and login never appear in an answer of a tool.

Gippo and Green had this page in their old servers. Edostavka used [a window of its site](0013-edostavka-in-a-browser-window.md) first and has the page since [decision 21](0021-edostavka-on-our-own-page.md).

## Why

- Asking for the number and code in the chat would be simpler, but gives them to the model.
- Another project for Edostavka has the user copy a cookie out of the browser's developer tools by hand, again each time the login expires. A page or a window is easier.
- The page has a random address, answers only on this computer and only to its own requests. Each login allows five codes and five SMS, with a minute between two SMS, also for parallel requests. The old servers could be made to pass the limit of codes.

## Consequences

- The user has to sit at the computer where the server runs.
- Signing in on the store's site in a browser does not change the login here. In the first real session the server stayed in another account because of that. Since 2026-12-25 `login` has `switchAccount`, and the old login stays until the new one works.
- A login takes longer than a tool call may last, so the agent calls `login` again until it is done.
- On Windows the login file is protected only by the permissions of the home folder.
