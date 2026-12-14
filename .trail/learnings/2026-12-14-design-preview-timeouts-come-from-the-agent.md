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
The private dashboard check timed out at three waits. Two of them, the design-preview waits, were a product bug. The editor refused every edit while an autosave ran, and it showed no message. A design choice made just as the autosave started was lost. The fix lets the editor take edits while a save runs. The `saved` step keeps a newer working draft and leaves it marked as changed. The next autosave sends it on the revision the save returned.

The third wait, the Design link, is a full page load. Under `next dev` the first visit compiles the route, 4 to 7 s on a local machine. The script now requests each dashboard route once after the first Blog visit, so no timed step waits for a first compile.

## Tried and ruled out
- First-visit route compile as the cause of the two preview waits. A preview update takes 2 to 13 ms after the click, and it makes no request.
- Running the check on a production build. `next start` has no local Owner, and the Worker harness has no content revision setup for the draft screens.
- Disabling the controls in the same step as the save start. Playwright does not re-check "enabled" when it sends a click, so the race stays.

## Watch out
- The save code follows a written model: the header comment of `content-editor-autosave.browser.test.tsx`. It has a table of every save outcome against every owner action, and each cell has a test. Check a save change against that table.
- Pending edits are computed: the working draft against the confirmed revision. Do not collect them from events. Two lost-edit bugs came from storing "the edits at save start" (`preserveWithoutAttempt`) instead of the current difference.
- A save attempt with no server answer is sent again under its key before any other save, even when nothing else is pending (an undo back to the start). The editor shows unsaved work while one exists, and a reload restores it even from a record with no edits.
- Browser recovery storage is written by one effect for every outcome, conflict and stale too, and while a save runs. Every write goes through the workspace lock, so a newer record lands after an older one. The effect skips while recovered edits clash with the draft, while a workspace that opened stale holds its recovered edits outside the draft, and in the moment after `acknowledge()` clears the record.
- After a reload, the editor does not know the draft a restored attempt was built from. The `saved` step then gets `sent: null` and keeps the working draft unless it equals the stored one.
- The status stays `saving` while a save runs, even after an edit or a new revision head, so a second save cannot start beside it.

In the code: `content-editor.tsx` (the derived `status`, `save`, `attemptDraft`, the hydration effect), `content-editor-persistence.ts` (`storeRecoveryRecord` and the storage effect), `content-editor-history.ts` (`statusAfterChange`, the `saved` and `failed` cases), `verifyQuickSecondChoices` in `scripts/verify-private-dashboard-browser.mjs`.
