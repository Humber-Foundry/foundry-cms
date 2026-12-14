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
- An edit must not end a stored save attempt, during a save or after a failed one. The server may already hold it, so the next save sends it again under the same key. Only a server answer ends it. A new key on the old revision is refused as out of date.
- After a reload, the editor does not know the draft a restored attempt was built from. The `saved` step then gets `sent: null` and keeps the working draft unless it equals the stored one.
- The status stays `saving` while a save runs, even after an edit, so a second save cannot start beside it.
- An edit made during a save is not written to browser recovery storage until the save ends. The storage effect skips while the status is "saving". After a failed save, the effect writes the edits together with the stored attempt (`saveAttempt`), so a reload sends the attempt again and then the newer edits. Before this, an unsafe rich-text link could block every save, and a reload lost the edits made after the failure.

In the code: `content-editor.tsx` (`editsAreAccepted`, `discardEvidenceForChangedDraft`, `save`, `attemptDraft`), `content-editor-history.ts` (`contentEditorStatusLocked`, `statusAfterChange`, the `saved` case), `verifyQuickSecondChoices` in `scripts/verify-private-dashboard-browser.mjs`.
