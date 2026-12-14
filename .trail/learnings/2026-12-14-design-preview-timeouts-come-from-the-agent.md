---
title: "Design preview timeouts come from the editor dropping an edit made as an autosave starts, not from next dev compiles"
author: Agent
date: 2026-12-14
branch: fix/326-save-during-autosave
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
The private dashboard check timed out at three waits. Two of them, the design-preview waits, were a product bug. The editor refused every edit while an autosave ran, and it showed no message. A design choice made just as the autosave started was lost. The fix lets the editor take edits while a save runs. They stay on screen and in memory, and they are held back from browser storage and from the next save until the save ends. Then they become pending edits as usual.

The third wait, the Design link, is a full page load. Under `next dev` the first visit compiles the route, 4 to 7 s on a local machine. The script now requests each dashboard route once after the first Blog visit, so no timed step waits for a first compile.

## Tried and ruled out
- First-visit route compile as the cause of the two preview waits. A preview update takes 2 to 13 ms after the click, and it makes no request.
- Running the check on a production build. `next start` has no local Owner, and the Worker harness has no content revision setup for the draft screens.
- Disabling the controls in the same step as the save start. Playwright does not re-check "enabled" when it sends a click, so the race stays.
- A full save model in this change: storage written during a save, every write behind the workspace lock, and a status derived from the kept attempt. Three review rounds still found lost edits after reloads and crashes. That work moved to #335.

## Watch out
- If the tab closes or crashes while a save runs, the edits made during that save can be lost. Before this change they were refused, so it is not worse. #335 closes the gap. The header comment of `content-editor-autosave.browser.test.tsx` lists the known cases.
- An edit made while a save runs must not end the running attempt. Ending it sends the next save under a new key, and a save the server already stored then comes back as a false "out of date".
- The `saved` step gets the draft the attempt was built from (`sent`). It is null for an attempt restored after a reload. With null, the editor keeps the working draft unless it equals the stored one.
- A kept attempt is sent again even when an undo left nothing else to save. The server may hold it.
- A stale answer with `acknowledgedRevision` means the server stored the attempt. Its draft becomes the confirmed draft, so an undo made during the save stays a pending edit.

In the code: `content-editor.tsx` (`editsAreAccepted`, `discardEvidenceForChangedDraft`, `save`, `attemptDraft`, the autosave gate), `content-editor-history.ts` (`contentEditorStatusLocked`, `statusAfterChange`, the `saved` and `failed` cases), the storage effect in `content-editor-persistence.ts`, `verifyQuickSecondChoices` in `scripts/verify-private-dashboard-browser.mjs`.
