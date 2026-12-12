---
title: "Browser checks detect a blocked script from the page, not from the browser's console wording"
author: Agent
date: 2026-12-12
branch: fix/309-playwright-ubuntu-26
cost: { minutes: 17, tokens: 142635 }
id: l-1a7bc1b3
scope: repo
status: active
replaces: l-f61fb751
src: agent
touches:
  - scripts/verify-design-preview-browser.mjs
  - package-lock.json
  - package.json
---

## Decided
A browser check that proves the Content Security Policy blocked a script or frame must detect the block from the page itself. Listen for the `securitypolicyviolation` event and read its `blockedURI` and `effectiveDirective` (for example `script-src-elem` or `frame-src`). Do not use `violatedDirective`; it is the older, deprecated field. The check must still fail if the browser lets the script load.

## Tried and ruled out
Matching Chrome's console message text. Chrome changed the wording between the Chromium builds in Playwright 1.56 and 1.61 ("Refused to load…" became "Loading the script … violates the following Content Security Policy directive"). The check failed in CI although the browser still blocked the script.
Matching a list of known wordings. Chrome can reword the message again in any release.

## Watch out
Console text is browser output, not a contract. Do not base a pass or fail on it.

In the code: scripts/verify-design-preview-browser.mjs (error design_preview_guard_did_not_refuse); Playwright pin in package.json; issue #309.
