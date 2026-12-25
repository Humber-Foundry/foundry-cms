# ADR-0075: A section brought back after a saved deletion is judged against the stored revisions

- **Status:** Accepted
- **Date:** 2026-12-24
- **Issue:** [#548](https://github.com/Humber-Foundry/foundry-cms/issues/548)
- **Related:** [ADR-0032](ADR-0032-page-composition-slot-per-page.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md),
  [ADR-0072](ADR-0072-a-section-id-is-unique-across-the-whole-site.md)

## Context

`applyPageComposition` protects the scaffolding of a section: the ids of
its nested items, its item lists, and the ids and links of its buttons.
A composition may not write those values. A section that a page does not
hold passed only when its protected part equals the scaffold that "Add
section" makes on that page, or a copy of a section already on the page.
This keeps a composition from writing protected values that the Site
Definition never made: a link the Owner cannot edit, or an item list with
other ids.

A saved deletion takes a section off the stored page. When the Owner then
presses Undo, the section comes back unchanged. But its protected part is
not the default scaffold, for example a "Services" section with three
items. So the save refused it, and every later save of the draft was
refused too, until the Owner deleted the section again. Browser recovery
after a reload refused the section for the same reason.

## Decision

1. **The save looks in the stored revisions.** For each section that a
   composition brings to a page that does not hold it, the save asks the
   store once for the newest revision of this workspace, at or below the
   save's base, whose same page holds a section with the same id, the same
   type and the same component. Stored revisions cannot change (migration
   0005), so a revision at or below the base is the history the Owner
   worked on.
2. **The protected part must be equal.** The section passes the scaffold
   check when its protected part equals the one in that revision. The
   variant is not part of this comparison, as for every section new to a
   page; the check of its value still runs. Every other check still runs. A protected value that no stored revision held
   on that page is still refused.
3. **The search has a limit.** The store searches the newest 200
   revisions at or below the base, and revision 0, which holds the seeded
   sections (`sectionOriginalSearchLength`). Past that limit, or when the
   id was used again for the same kind of section with another protected
   part, the save is refused.
4. **An older scaffold may come back.** A scaffold that the server stored
   itself in an earlier revision may come back, also when "Add section"
   would now make another one.
5. **Browser recovery leaves the section to the save.** Browser recovery
   cannot read the stored revisions. So it passes the named option
   `newSectionsJudgedBySave`, which skips only the scaffold check, and only
   for a section new to the page. The save then judges the section. No
   other caller may pass the option; a test keeps it so.
6. **A move to another page stays refused.** The search reads only the
   page that the composition names, so a section taken from another page
   is not found.
7. **The Owner is told which section.** A refusal whose key names a section
   and no field on screen shows: "The section “<name>” could not be put
   back, so your changes are not saved. Delete the section, and saving goes
   on. Your other changes stay." `<name>` is the label of the section type
   in the section menu. The section is read from the sent save first, then
   from the draft. When no label is found, the sentence starts "A deleted
   section could not be put back". For such a refusal, "Review the
   highlighted fields." is not shown, because no field is highlighted.

## Consequences

A save that brings a section back costs one more D1 read per such section,
and only for a section that the base page does not hold. A save with no new
section reads nothing more. The query filters with `instr` on the section
id first, then checks the page, the id and the kind with the JSON
functions, and reads one row.

The French of the section needs no copy. Undo puts back the earlier draft
with its French, and the save carries the composition and the French in one
command. The server writes the French after the composition, so the French
is stored again with its check state as it was.

## Alternatives considered

**Compare with the published version only.** One read. A section that was
added, saved and deleted in the draft before any publish would still be
refused.

**Let the browser send the original with the save.** No read. The server
would then accept protected values that the browser says were there, which
is what the scaffold check is for.
