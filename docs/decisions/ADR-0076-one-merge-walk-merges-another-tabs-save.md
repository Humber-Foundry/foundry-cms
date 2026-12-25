# ADR-0076: One merge walk merges another tab's save

- **Status:** Accepted
- **Date:** 2026-12-24
- **Issue:** [#539](https://github.com/Humber-Foundry/foundry-cms/issues/539),
  part of [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Related:** [ADR-0032](ADR-0032-page-composition-slot-per-page.md),
  [ADR-0072](ADR-0072-a-section-id-is-unique-across-the-whole-site.md),
  [ADR-0074](ADR-0074-the-field-check-runs-the-save-final-check.md)

## Context

When another tab saves the draft, the page editor merges that save with the
Owner's unsaved draft. Before this decision, the merge was four separate
pieces of code in `content-editor-history.ts`:

- three conflict checks: page structure, default-language text, and
  translations;
- the merge itself, `mergeExternalRevision`, with the hidden-language merge
  and the final check (ADR-0074);
- the same work again for each Undo and Redo step.

Four tickets change this merge from four sides: #539 (speed), #540 (text
whose place is gone), #543 (sections that fail the final check) and #547
(values that are not text, and list items). The ways considered were:

- **A. Four separate fixes.** Each ticket changes the same functions in
  turn. Each change must rebuild the old/new comparison, and the four pieces
  keep separate rules for "changed".
- **B. One three-way merge walk.** The stored draft is the base. The walk
  reads the base, the Owner's draft and the incoming draft part by part, by
  stable id, and one rule decides each part.
- **C. Replay the unsaved changes through the save's own code.** The editor
  applies its save body to the incoming draft.

## Decision

1. **B.** The merge is one walk, `mergeContent`, in
   `packages/site-definition/src/content-merge.ts`. It takes plain drafts
   (the base, the sent draft while a save runs, the Owner's draft or an Undo
   or Redo step, and the incoming draft) and the page component registry. It
   imports no registry and no editor state, so the server can call it too.
   `mergeContentStep` merges one Undo or Redo step. The editor reads the
   conflicts of `mergeContent` before it applies another tab's save, so the
   typing in the canvas goes into the draft before a conflict locks it
   (#547).
2. **Parts.** Each kind of part is compared as a table: the structure of
   each page by page id, each default-language field by path, and each
   translation by language and path. Since #547, also each value of a
   registered section that is not text, by path, the order of each list in a
   registered section, and the presence of each item of that list, by item
   id. A translation's text and its basis are one value (#300, #391). A
   section's hidden languages are merged language by language (#431).
3. **Three rules stay.**
   - **Put-back.** A field whose section the other tab removed, on a page
     that stays, and a navigation item, are put back and reported as a
     conflict. Only an owner that cannot come back (a page, a language or a
     post) can later send its text to a recovery list (#540).
   - **Base.** The base is the stored draft and, while a save runs, the
     draft it was sent from too (#326). A part is changed by the Owner when
     the Owner's value differs from either. It is changed on both sides when
     the incoming value also differs from both, and from the Owner's value.
   - **Final check.** The merged draft is judged once. When it fails, the
     local values are put back one at a time in passes, and the values still
     refused are left out (ADR-0074, #525). The left-out rule covers texts and
     translations. Since #547, the merged values that are not text must pass
     the final check too: a section whose merged values fail it takes this
     tab's own copy. The changed lists of these sections are conflicts; only
     when none of them has a changed list, their changed values are. A section the other tab moved to another page also takes this
     tab's own copy there, with the same conflicts. A translation whose text
     the merge took away is taken out of the draft. A section that takes this
     tab's own copy is a conflict on every path, also when the first merged
     draft passes the final check. If the merged draft still fails the final
     check after the passes, it is a conflict too, even when no field is
     named for it. The draft is not changed for this. This rule gives the
     cases of #543 a conflict; #543 adds the name of their page as a
     structure conflict.
4. **No new rule in the first step.** The first pull request gives exactly
   the results of the merge before it. A generated old/new comparison in the
   reference site proves it for every case: every pair of the #525 general
   check, moved sections, hidden languages, translations with a basis, Undo
   and Redo steps, a running save, and a second merge. `npm test` runs a
   default set, in which every kind of Owner change and every save runs at
   least once. The full set runs with `MERGE_COMPARISON=full`, once on the
   last head before each pull request of the plan. The old merge stays
   in `apps/reference-site/src/test-support/content-merge-reference.ts` as
   the reference until the last pull request of the plan removes it.
5. **The order of the later changes.** Each one is a pull request of its
   own, and each one changes the comparison only in named new cases:
   speed (#539), values that are not text and list items (#547), the page
   of a merged draft that fails the final check (#543), and text whose
   place is gone (#540). #543 does this:
   - When the merged draft fails the final check and no conflict names a
     page, a field or a translation, the walk names each page whose sections
     this tab changed. The conflict note names each such page by its title.
     With two such pages, one of them may not be the cause.
   - A page structure from browser recovery is applied only when it does not
     make a draft that passes the final check fail it. The check looks at the
     draft after the step, and then at the draft before it, each without the
     translations of a removed section, as the save would store it. A draft
     that already fails still takes the record. A refused record stays a row
     in the recovery notice, and saving goes on.
6. **Canonical JSON text.** The walk compares translation entries with the
   site-definition package's own `canonicalJson`. It is in the internal file
   `canonical-json.ts`, which the package index does not export. The
   application package's `canonicalJson`, which makes every stored hash, does
   not change.

## Why not A or C

- **A** changes the same lines four times, and each change must prove again
  that the other results stay. Its pieces build their field lists for each
  draft object, so it cannot skip the parts that did not change, and the
  speed goal of #539 is out of reach with 100 Undo steps.
- **C** is coarser. A save carries a whole section, so two tabs that change
  different properties of one section would become a conflict. The restore
  of a built-in section after a saved deletion is refused by the save's code,
  so C would also turn those cases into conflicts.

## Consequences

- One function holds the merge rules, so the four tickets each add a rule in
  one place.
- The editor's `concurrentConflicts` and the reducer use the same walk. The
  reducer gets the conflicts and the merged draft from one call.
- A known false conflict stays in the first step: a value that an earlier
  merge took from the other tab counts as the Owner's change at the next
  merge (the X/Y/Z case). #547 fixes it.
- The Node times of one merge, from 10 to 100 Undo steps, are reported in
  the first pull request. They are not a gate, and the file has no assert on
  time. The first pull request shows that the walk is not slower than the old
  merge, and what one step costs. The speed goals belong to the second pull
  request. `apps/reference-site/src/content-merge-timing.test.ts` makes the
  times only when the environment variable `MERGE_TIMING` is `1`; every
  normal run skips it. It prints each row when it is measured and stops at a
  budget of 60 s (`MERGE_TIMING_BUDGET_MS` gives a larger budget). To make
  the numbers again:

  ```sh
  MERGE_TIMING=1 npx vitest run \
    apps/reference-site/src/content-merge-timing.test.ts --reporter=default
  ```

  `--reporter=default` is needed when an AI agent runs the command. Vitest
  then picks its agent reporter, which does not show the console output of
  a test that passes, so the rows are not shown.
- One function keeps only the site's languages in a section's hidden
  languages: `withSiteHiddenLanguages` in `content-merge.ts`. The walk and
  the editor's browser recovery (`content-editor-recovery.ts`) both call
  it, so the two cannot drift apart.
