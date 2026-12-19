---
title: "Keep the named section-id and field-path refusals before the validator, and let the guard pass shape faults on"
author: Agent
date: 2026-12-19
branch: fix/459-shape-check-before-field-paths
cost: { minutes: 8, tokens: 154343 }
id: l-2653d258
scope: repo
status: active
src: agent
touches:
  - packages/application/src/content-publication.test.ts
  - packages/site-definition/src/editable-fields.test.ts
  - packages/site-definition/src/editable-fields.ts
  - packages/application/src/content-publication.ts
---

## Decided
The approval and publish paths run the field path check before the validator (isDefinition). This order must stay. The validator also refuses a repeated section id or a repeated field path, but it only answers yes or no, so the Owner would lose the ADR-0072 sentence that names the id and the pages. A draft in a wrong shape (for example the pre-1.7.0 `home` shape with no `pages` list) is handled inside the guard: it throws only RepeatedSectionIdError or DuplicateEditableSiteFieldPathError, and leaves every other fault to the validator.

## Tried and ruled out
Running isDefinition before requireUniqueFieldPathsToPublish (the fix that #459 described). It made 5 tests fail: the #434 repeated-id approval tests, the repeated field path approval test, and two #447 publish table rows. Those drafts got revision_stale and not their named refusal.

## Watch out
Other places call requireUniqueSectionIds directly with no guard: applySiteDefinitionEdits and the two content-revisions write paths. An old-shape draft there still throws a TypeError.

In the code: packages/site-definition/src/editable-fields.ts requireUniqueSiteFieldPaths; packages/application/src/content-publication.ts requireUniqueFieldPathsToPublish callers in createContentApprovalFingerprint and requireExactRevision.
