---
title: "The merge walk must list the incoming draft's fields only when the page structure agrees"
author: Agent
date: 2026-12-25
branch: refactor/539-merge-walk
cost: { minutes: 16, tokens: 298433 }
id: l-ba0b39db
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/src/content-editor-history.ts
  - docs/decisions/ADR-0076-one-merge-walk-merges-another-tabs-save.md
  - docs/decisions/DECISION-LOG.md
  - packages/site-definition/src/canonical-json.ts
  - packages/site-definition/src/content-merge.ts
  - packages/site-definition/src/index.ts
  - packages/site-definition/src/languages.ts
  - apps/reference-site/src/content-merge-comparison.test.ts
  - apps/reference-site/src/content-merge-timing.test.ts
  - apps/reference-site/src/test-support/content-merge-reference.ts
---

## Decided
The content merge walk (ADR-0076) gives exactly the old merge's results in its first step. To stay equal, it keeps the old order of work, not only the old rules.

## Watch out
- Listing a draft's fields throws on a repeated field path. The old merge listed the incoming draft's fields and translations only when no page structure conflicted. If the walk lists them earlier, a merge that used to pass with a structure conflict now throws.
- An Undo or Redo step with a conflict is dropped before the merge runs. Running the merge first can throw for the same reason.
- The editor compares drafts by JSON text, so merged objects must keep the old key order. The comparison test checks the JSON text too, not only deep equality.
- A plain port of the old merge was about 690 code lines. Plan the line cap of later merge pull requests from the real count.

In the code: packages/site-definition/src/content-merge.ts (partTable with withIncoming, mergeContentStep), apps/reference-site/src/content-merge-comparison.test.ts, apps/reference-site/src/test-support/content-merge-reference.ts.
