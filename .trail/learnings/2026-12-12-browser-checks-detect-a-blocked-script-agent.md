---
title: "Browser checks detect a blocked script from the page, not from the browser's console wording"
author: Agent
date: 2026-12-12
branch: fix/309-playwright-ubuntu-26
cost: { minutes: 14, tokens: 117361 }
id: l-f61fb751
scope: repo
status: active
src: agent
touches:
  - package-lock.json
  - package.json
  - scripts/verify-design-preview-browser.mjs
---

## Decided
A browser check that proves the Content Security Policy blocked a script must detect the block from the page itself. Use a `securitypolicyviolation` event (its blockedURI and violatedDirective), or prove the blocked script never ran. The check must still fail if the browser lets the script load.

## Tried and ruled out
Matching Chrome's console message text. Chrome changed the wording between the Chromium builds in Playwright 1.56 and 1.61 ("Refused to load…" became "Loading the script … violates the following Content Security Policy directive"). The check failed in CI although the browser still blocked the script.
Matching a list of known wordings. Chrome can reword the message again in any release.

## Watch out
Console text is browser output, not a contract. Do not base a pass or fail on it.

In the code: scripts/verify-design-preview-browser.mjs (error design_preview_guard_did_not_refuse); Playwright pin in package.json; issue #309.
