---
title: "Design preview timeouts come from the editor dropping an edit made as an autosave starts, not from next dev compiles"
author: Agent
date: 2026-12-14
branch: fix/326-private-dashboard-browser-timeout
cost: { minutes: 28, tokens: 174330 }
id: l-09819718
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/components/content-editor.tsx
  - apps/reference-site/src/content-editor-history.ts
  - apps/reference-site/src/content-editor-persistence.ts
---

## Decided
The design-preview timeouts in the private dashboard check were a product bug. The editor refused every edit while an autosave ran, without a message. A design choice made just as the autosave started was lost. The fix lets the editor take edits while a save runs. The `saved` step keeps a newer working draft and leaves it marked as changed. The next autosave sends it on the revision the save returned.

## Tried and ruled out
- First-visit route compile as the cause of the preview waits. A preview update takes 2 to 13 ms after the click.
- Running the check on a production build. `next start` has no local Owner, and the Worker harness has no content revision setup for the draft screens.
- Disabling the controls in the same step as the save start. Playwright does not re-check "enabled" when it sends a click, so the race stays.

## Watch out
- An edit during a save must not call `discardAttempt()`. If the save fails, its retry must send the same attempt under the same key, because the server may already have stored it.
- The status stays `saving` while a save runs, even after an edit, so a second save cannot start beside it.

In the code: `content-editor.tsx` (`editsAreAccepted`, `discardEvidenceForChangedDraft`, `save`, `sentDraft`), `content-editor-history.ts` (`contentEditorStatusLocked`, `statusAfterChange`, the `saved` case), `verifyQuickSecondChoices` in `scripts/verify-private-dashboard-browser.mjs`.
