---
title: "Undo across tabs: clear the history when another tab changed hidden languages; never match sections by id alone"
author: Agent
date: 2026-12-15
branch: main
id: l-aa6d9f2c
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/src/content-editor-history.ts
  - apps/reference-site/src/page-composition-puck.ts
---

## Decided
- In #339, when another tab changed which languages any section is hidden in, this tab's whole undo and redo history is cleared. This is a stop-gap. #431 replaces it with a per-language three-way merge.
- The check compares, for each page id, a sorted list of (section id, hidden languages) entries. Only entries with a non-empty list are kept. Duplicates are kept. With a sent draft, incoming counts as changed only when it differs from both persisted and sent.
- Section ids are meant to be unique on the whole site (#434 enforces it).

## Tried and ruled out
- A per-step check that compared hidden languages only for sections in the step's own pages. Codex found an added section and a section moved across pages that the check missed.
- A map keyed by section id alone. A repeated id on another page hid the change, because a Map keeps one entry per key.

## Watch out
- Never assume section ids are unique when merging or matching sections; key by page id and keep duplicates.
- Tests for history rebase must run Undo and Redo after the merge and check the draft, not only the stack length.

In the code: apps/reference-site/src/content-editor-history.ts (rebaseStep, withLocalSectionLanguages), packages/site-definition/src/page-lifecycle.ts (freshSectionId), apps/reference-site/src/page-composition-puck.ts (stableComponentId).
