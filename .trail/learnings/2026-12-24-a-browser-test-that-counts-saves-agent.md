---
title: A browser test that counts saves exactly must type one key into a side-panel field
author: Agent
date: 2026-12-24
branch: test/537-split-missing-text-walk
cost: { minutes: 21, tokens: 196730 }
id: l-3352ba51
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/components/canvas-merge.browser.test.tsx
  - apps/reference-site/components/content-editor-languages.browser.test.tsx
  - apps/reference-site/components/call-to-action-body-refused.browser.test.tsx
  - apps/reference-site/components/content-editor-registered-recovery.browser.test.tsx
  - apps/reference-site/components/page-field-refused-text.browser.test.tsx
  - apps/reference-site/components/rich-text-editor-lock.browser.test.tsx
  - apps/reference-site/src/test-support/rich-text-focus.ts
  - apps/reference-site/src/test-support/save-count.ts
  - apps/reference-site/src/content-editor-persistence.ts
---

## Decided
The editor saves 250 ms after the last edit. A side-panel field (an input in the panel) takes each key as an edit, so typing several keys can send several saves when one gap between keys is longer than 250 ms. That is correct product behaviour. A test that types several keys and then checks an exact save count (checkSaveCount and expectedSaves) fails on a busy machine. So where a test needs an exact count, it types one key. Where several keys are the point of the test, it checks the saved texts in order, not their number (the rule from #531).

## Tried and ruled out
- A plain rerun: a pass proves nothing, because the fault depends on load.
- A first proof run that logged body.edits: the newsletter title is a registered section's prop, so a save carries it in body.compositions and edits were empty. Log the stored value after the route applies the save instead, with the test's own fieldText.

## Watch out
- Canvas text is different: it commits only when the Owner leaves the text (or on a lock's flush), so several keys on the canvas give one save at any speed.
- content-editor-autosave waits for each save before the next edit, so its counts do not depend on speed.
- The proof: a 300 ms wait after " n" gave save 1 "Get the newsletter n" and save 2 "Get the newsletter now", and checkSaveCount got 2 in place of 1.

In the code: apps/reference-site/components/canvas-merge.browser.test.tsx (typedPanelTitle, expectedSaves); apps/reference-site/src/test-support/save-count.ts; contentEditorAutosaveDelayMs in apps/reference-site/src/content-editor-persistence.ts; inline-text.tsx (commit on blur).
