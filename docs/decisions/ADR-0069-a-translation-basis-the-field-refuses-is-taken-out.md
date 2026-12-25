# ADR-0069: A stored translation basis the field refuses is taken out

- **Status:** Accepted
- **Date:** 2026-12-15
- **Issue:** [#391](https://github.com/Humber-Foundry/foundry-cms/issues/391)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)
  (a translation's `basis` is optional, in place at 1.8.0)
- **Related:** [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md)
  section 4

## Context

A stored translation has a `basis`: the default-language text it was
written or checked against. The translation is out of date when the current
default-language text is not the same (ADR-0052 section 4).

Since #300, a save checks a basis with every limit the field's text meets.
Four other paths did not:

- **Load** of the installed definition and **upgrade** of a stored
  definition checked only the type of a basis. A basis of 301 characters on
  a field that allows 300 was kept.
- **Publication restore** reads an older published definition through the
  same upgrade, so it kept such a basis too.
- **Recovery apply** in the browser put a recovered basis into the working
  draft with no schema check. The server refused it at the next save, so the
  owner saw a save fail on a basis they cannot see.

A site must always load, so these paths may not refuse the definition.

## Decision

**A stored basis that the field would refuse as its text is taken out. The
translation text is never changed or taken out. A translation with no basis
is out of date. `basis` is optional, in place at schema 1.8.0.**

### 1. One shared check

`translationBasisRefusal` in `editable-fields.ts` is the one check of a
basis. A basis must pass the checks the field makes on its own text
(`textRefusal`), and the definition must still pass the final schema check
with the basis written as the translation's text. The save, load, upgrade,
restore and recovery all use it. There is no second copy of the field
limits. The basis of a web address is the one exception: see below.

A basis of a page or blog post web address meets the field's own rules
only (#557). It is never served as an address, so the rules that compare an
address with the rest of the site do not apply to it: another page or post
at the same address in a language, the blog's word, and a language tag.
The field's own rules are every limit the schema puts on an address: its
length, its form and the reserved words. The draft itself still gets the
whole final check.

### 2. Load, upgrade and restore repair the definition

`upgradeSiteDefinition` calls `withoutRefusedTranslationBases`. Give it the
installation's component registry, so the text of a registered section is
checked too. `upgradeInstalledSiteDefinition` and the installed definition
pass it. A publication restore goes through
`upgradeInstalledSiteDefinition`, so it gets the same repair.

- The repair is in memory. Load and upgrade write nothing. The next save
  writes the whole draft, with the repair in it. A restore writes a new
  draft revision anyway, so that revision holds the repaired definition.
- When no basis is refused, the repair returns the same definition object.
  A definition where every basis is accepted keeps the same canonical JSON
  and the same content hash, so no approval resets.
- A definition that the final check refuses for another reason is not
  repaired. Its own check names the fault.

### 3. Recovery apply runs the same check

`withFieldCheckedBasis` checks the basis of each recovered translation edit
before the editor applies it. A basis that fails becomes `null`. The text is
applied. The recovery message adds: "One or more translations need checking:
the text they were checked against no longer fits its field."

### 4. A translation with no basis

- The schema and the `Translation` type make `basis` optional, in place at
  1.8.0. The validator is generated again. An absent basis means "not
  checked against any default-language text", so `isTranslationOutOfDate`
  is true.
- The editor marks such a translation "Not checked yet — check this". Its
  check shows "Not checked yet" in place of the old text. It is never shown
  as up to date. "Still correct" stores the current default-language text as
  its basis, as for any out-of-date translation.
- A translation edit may carry `basis: null`: store the translation with no
  basis. Without it, the server would set the current default-language text
  as the basis and mark the translation as checked. Only the page editor's
  `translationSaveChanges` sends `null`, and only for a working translation
  that has no basis. A default-language edit may not carry it. No MCP input
  takes a basis, so no MCP input takes `null`.
- `foundry.translation.list` lists a translation with no basis as
  `outOfDate`, with no `basis` property. Its output schema already makes
  `basis` optional.

### 5. Rollback rule

A foundation release before this one requires `basis`. Such a release
cannot read a draft row that holds a translation with no basis: the row
fails its schema check. No release has been tagged yet, so no installation
can roll back to such a release today. From now on, an installation that
pins an older release must first save every draft with a release that
accepts no basis, or it must not roll back past this release.

## Consequences

- A stored site always loads, even with a basis that a field refuses.
- The owner sees the translation to check in the editor and in the Publish
  panel warning. The owner never sees a save fail on a basis they cannot
  see.
- D1 revision rows are read with no repair. Every save checks the basis, so
  a row a save wrote holds no refused basis.
