---
title: "Read an installed site definition through the projection, and keep editor-made section ids the same on every save"
author: Agent
date: 2026-12-15
branch: fix/434-unique-section-ids
cost: { minutes: 35, tokens: 477501 }
id: l-f688912f
scope: repo
status: active
src: agent
touches:
  - apps/reference-site/components/visual-component-editor.tsx
  - apps/reference-site/src/content-revision-client.ts
  - apps/reference-site/src/page-composition-failure-message.test.ts
  - apps/reference-site/src/page-composition-failure-message.ts
  - docs/decisions/ADR-0017-page-scoped-editable-field-paths.md
  - docs/decisions/ADR-0072-a-section-id-is-unique-across-the-whole-site.md
  - packages/application/src/content-revisions.test.ts
  - packages/application/src/content-revisions.ts
  - packages/site-definition/src/component-composition.test.ts
  - packages/site-definition/src/component-composition.ts
---

## Decided
A section id is unique across the whole site (ADR-0072, #434). The id of a section that Puck makes (duplicate, drawer drag) is rewritten by a fixed rule: page id + section kind + the letters and digits of Puck's own id. The rule does not count the ids that are already taken.

## Tried and ruled out
Using freshSectionId (which counts taken ids) for Puck-made ids. Puck keeps its own id ("hero-<uuid>") until the page reloads and sends it again on every change, so a counting rule gives page_hero on one save and page_hero_2 on the next. The section then loses its field paths and translations.

A scan of JSON files that looks only for a "pages" list. Installed site definitions (foundry/published-site.json) are stored in the older schema 1.1.0 shape with one "home" object. A scan that does not project them first finds nothing and reports a false "no repeats".

## Watch out
Run projectPublishedSiteDefinition (site-definition-projection.mjs, plain Node) before you read pages from any stored site definition file.
A repeated section id on one page also gives a repeated field path. blogPostIdsForSiteDefinitionEdits runs on the stored draft before any other check and throws the field path error first, so the save maps it to the section id sentence.

In the code: packages/site-definition/src/page-lifecycle.ts (editorSectionId, freshSectionId, siteSectionIds); packages/site-definition/src/section-ids-core.mjs; scripts/check-section-ids.mjs; packages/application/src/content-revisions.ts (blogPostIdsOfEdits).
