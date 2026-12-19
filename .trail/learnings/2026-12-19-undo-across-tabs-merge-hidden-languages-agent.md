---
title: "Undo across tabs: merge hidden languages language by language, and find a moved section on another page only when its id is held once"
author: Agent
date: 2026-12-19
branch: fix/431-merge-hidden-languages-per-language
cost: { minutes: 1, tokens: 2486 }
id: l-15bc92ee
scope: repo
status: active
replaces: l-aa6d9f2c
src: agent
touches:
  - apps/reference-site/src/content-editor-history.ts
---

## Decided
- #431 replaces the #339 stop-gap. The history is no longer cleared when another tab changes which languages a section is hidden in, and the "history was cleared" notice is gone.
- The working draft and each undo and redo step merge hidden languages language by language, against the base (the confirmed draft, and the sent draft when there is one). For each language: if this tab changed it from the base, this tab's state is kept. Otherwise the other tab's state is taken. A language that the site no longer offers is still dropped (#376).
- An added section: a step that does not hold a section that the other tab saved with changed hidden languages cannot merge. That step and every step past it are dropped, and the existing undo notice shows. The working draft and the Owner's unsent typing do not change. When no step is dropped, no notice shows and the whole history stays.
- A moved section: a section is first found on the same page, by its id and its place among copies of that id. Only if it is not there is it looked for on other pages, and only when the section id is held exactly once in each draft that is compared. So a repeated id never matches a section on another page.

## Tried and ruled out
- The #339 per-step check that compared hidden languages only for sections on the step's own pages. It missed an added section and a section moved across pages. #431 handles both on purpose, with tests.
- Clearing the whole history (#339). It threw away undo steps that could merge.
- A match by section id alone across all pages. With a repeated id, it matched the wrong copy (Codex found this in #431).

## Watch out
- Never assume section ids are unique when merging; the reducer does not check them. Match by page and place first.
- Tests for history merges must run Undo and Redo after the merge and check the draft, not only the stack length.

In the code: apps/reference-site/src/content-editor-history.ts (withLocalSectionLanguages, sectionAt, stepRemovesSectionChangedElsewhere, rebaseStep); tests in apps/reference-site/src/content-editor-undo-merge.test.ts.
