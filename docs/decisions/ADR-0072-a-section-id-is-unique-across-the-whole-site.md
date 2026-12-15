# ADR-0072: A section id is unique across the whole site

- **Status:** Accepted
- **Date:** 2026-12-15
- **Issue:** [#434](https://github.com/Humber-Foundry/foundry-cms/issues/434)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Supersedes in part:** [ADR-0017](ADR-0017-page-scoped-editable-field-paths.md),
  the statement in its Context that a section id is unique inside its page
  and nowhere else
- **Related:** [ADR-0033](ADR-0033-page-lifecycle-operations.md) section 4,
  [ADR-0032](ADR-0032-page-composition-slot-per-page.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)
  section 9

## Context

ADR-0017 states that a section id is unique inside its page and nowhere else,
so two pages may hold sections with the same id. The field path keeps their
fields apart, because a field path of a page below the home page starts with
the page id.

Field paths are not the only thing that finds a section by its id. A
translation, the editor's merge of another tab's save, an anchor link, a
recovery record and a review line all name a section by its id. ADR-0033
already chose fresh ids for a duplicated page, because "a shared section id is
confusing wherever a section is named without its page". But nothing checked
the rule:

- The Site Definition check refused a repeated page id or slug, and no
  repeated section id, on one page or across pages.
- The editor save refused a repeated id only inside the submitted page. A
  crafted or faulty request could give a section the id another page holds.
- `freshSectionId` counted only the ids of one page. A page prefix alone does
  not keep an id free: a hand-written section id on another page can be the
  same text.

## Decision

**A section id is used once on the whole site. The check refuses a repeat,
on one page or across pages, and names the id and every page that holds it.**

1. **The rule is added on top of ADR-0017. It does not reverse it.** ADR-0017
   rejected an alternative that used the bare section id in a field path and
   made section ids unique across the site in its place. This decision keeps
   the page id in every field path, exactly as ADR-0017 decided, so no stored
   path, published file or MCP field list changes. It adds the site-wide rule
   beside the prefix.
2. **The Site Definition check refuses a repeat.** `isBaseSiteDefinition`
   calls `requireUniqueSectionIds`. A save, a page operation and a publish
   call it before the field path check, so the Owner reads one sentence that
   names the id and its pages:
   - Two copies: `Section id {id} is on page {A} and page {B}. Remove one of
     these sections, then save again.`
   - Three or more pages: `... is on page {A}, page {B} and page {C}. Remove
     all but one of these sections, then save again.`
   - Twice on one page: `... is on page {A} twice. Remove one of these
     sections, then save again.`
   - Mixed: `... is on page {A} twice and page {B}. Remove all but one of
     these sections, then save again.`

   "Remove one" is for exactly two copies, and "Remove all but one" is for
   three or more. "twice" or "3 times" follows a page that holds more than one
   copy. Pages are listed in site page order. A page is named
   `page "Name" (/address)`, in the site's default language. The home page is
   `the home page`. A blank name gives the address alone: `page /about-us`.
   An Owner cannot rename a section id, so the sentence says remove, never
   replace.
3. **The installed site definition fails at module load.** Its message names
   the id and every page with its page id, because its reader edits the JSON
   file: `the home page (/, page_home)` and
   `page "About us" (/about-us, page_1a2b…)`. It ends `Fix the installed site
   definition before you deploy.` The failure shows in the installation's
   build and CI before any deploy.
4. **The save boundary refuses an id another page holds.**
   `applyPageComposition`, which the editor save and MCP restructure both
   go through, refuses a submitted section id that another page holds, with
   the same sentence, which names the id and every page that would hold it.
   It never makes a new id there: a changed id would cut the section off from
   its field paths and translations.
5. **Every flow that creates a section makes a free, page-prefixed id.**
   - Page create, page duplicate and the MCP restructure `add` and
     `duplicate` use `freshSectionId`, seeded with every section id on the
     site.
   - "Add section" in the editor uses `newEditorSectionId`: the page id, the
     section kind and a random part.
   - A Puck duplicate and a section dragged in from the Puck drawer arrive
     with Puck's own id, such as `hero-<uuid>`. `editorSectionId` turns it
     into the page id, the section kind and the letters and digits of Puck's
     id. The result depends only on these inputs. Puck keeps its own id until
     the page reloads and sends it again on every change, so a rule that
     counted the ids already taken would give a new id on every save.
   - There is no paste, and no copy between pages.
6. **No migration, and no automatic rewrite of a stored id.** There are no
   releases yet. A stored draft that already repeats an id still opens: the
   draft is not checked when it is read. Every save, page operation and
   publish on it is refused with the sentence above, until the Owner removes
   the copies. The one change accepted is the page operation
   `remove_repeated_section`, described under Consequences.
   `npm run check:section-ids -- <file>` reads one site definition file,
   changes nothing, and names every repeat, so an installation can check its
   file before it upgrades.

## Consequences

- A field edit, a page operation and a publish on a draft that repeats a
  section id give the sentence instead of an unrelated refusal: before, a
  field edit said the blog post did not match the schema, and a publish said
  `revision_stale`.
- A repeat on one page used to be refused as a repeated field path. It is now
  refused first as a repeated section id, which names the cause. The field
  path check still runs after it, for a repeat with another cause, such as
  two list items with one item id.
- A stored draft that repeats a section id still opens in the editor. The
  editor shows the sentence, and the copies of the repeated id list no fields,
  so no field path has to guess a copy.
- Every save is refused while the stored draft repeats an id, also a save
  that removes a copy.
- The one change accepted is the page operation `remove_repeated_section`.
  It names a page, a position on that page and the section id at that
  position. It takes out the section at that position and changes nothing
  else, so no content moves from one copy to another. It is refused when
  another section is at that position, when the id is used once on the site,
  when the page would have no sections, or when a link still points at the id
  and no other copy stays on the page. A position read from an older revision
  gives a revision conflict. The Owner removes the copies one at a time. In
  the editor, Remove section on a copy sends this operation, and it waits
  until the Owner undoes every unsaved change.
- MCP agents have no `remove_repeated_section` tool yet. That follow-up is
  [#443](https://github.com/Humber-Foundry/foundry-cms/issues/443).
- A new section made in the editor has an id that starts with its page id,
  where before it started with `section_`. Ids already stored do not change.
- The public site is not affected. Visitors get the static files of the last
  publish (ADR-0051).

## Alternatives considered

**Give a reused id a new id at the editor save.** A crafted save would then
succeed. It was rejected because a section's field paths and translations are
named after its id, so a silent new id would cut them off.

**Rewrite repeated ids in stored drafts on load.** It was rejected for the
same reason, and because there is no release to migrate yet.

**Count the taken ids for a Puck-made id, as `freshSectionId` does.** It was
rejected because Puck sends the same id on every change until the page
reloads, so the stored id would change on every save.
