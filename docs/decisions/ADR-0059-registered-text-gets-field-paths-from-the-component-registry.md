# ADR-0059: The text of a registered section gets its field paths from the installation's component registry

- **Status:** Accepted
- **Amended:** 2026-12-13 by
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)
  (the translatable field list and the language view take the registry;
  section 3); 2026-12-14 by
  [#343](https://github.com/Humber-Foundry/foundry-cms/issues/343) (draft
  recovery takes the registry; section 3)
- **Date:** 2026-12-13
- **Issue:** [#294](https://github.com/Humber-Foundry/foundry-cms/issues/294)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291),
  section 1.1 (change 1)
- **Related:** [ADR-0017](ADR-0017-page-scoped-editable-field-paths.md),
  [ADR-0032](ADR-0032-page-composition-slot-per-page.md),
  [ADR-0034](ADR-0034-mcp-addresses-every-page.md),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)

## Context

ADR-0052 section 2 gives the text of an installation-registered section a
field path: `<page prefix><sectionId>.props.<key>`, and inside a list
`<page prefix><sectionId>.props.<key>.<itemId>.<field>`. ADR-0056 section 2
gives every list item a stable id.

Before this change, `editableFieldBindings` in
`packages/site-definition/src/editable-fields.ts` skipped every registered
section. So `foundry.content.patch` refused registered text, the review
summary did not name it, and `foundry.section.list` listed registered fields
that `foundry.content.patch` refused.

The Site Definition does not say which props of a registered section are
text. A photo address, a link and a choice are strings too, and only the
registration says that a prop is protected (`editable: false`). The
installation's component registry (`PageComponentRegistry`) holds this.

## Decision

### 1. The field list takes the registry

`listEditableSiteFields`, `updateEditableSiteField` and
`applySiteDefinitionEdits` take the registry as an optional last argument.
With it, each registered section gives one field for each `text`, `textarea`
and `richText` prop that is not protected:

- A prop is at `<sectionId>.props.<key>`. A page below the home page puts its
  page id in front (ADR-0017).
- The text of a list item is at `<sectionId>.props.<key>.<itemId>.<field>`.
  The item's own `id` is not text, so it is not a field.
- An object prop adds its key: `<sectionId>.props.<key>.<field>`.
- A photo, a URL, a link, a choice and a protected prop get no path. They are
  shared structure (ADR-0052 section 1).
- The field's card heading is the registration's label, such as
  "Connector cards". The label of a list item's field holds its position, such
  as "Cards 2: Body". The position is only for the owner to read. The path
  holds the item id, so a reorder does not move a path.

Without the registry, a registered section has no fields, as before.

A field path joins keys with ".", so a key that holds a "." could give two
fields one path: a text prop `a.b` and the field `b` of an object prop `a`.
Publication turns "." into "/" to make a rich-text file name, so a key that
holds a "/" could give two fields one file. To prevent this:

- `createRegisteredPageComponent` and the registry builder refuse a field key
  that does not have the field key shape `^[a-z][A-Za-z0-9_]*$`: a lowercase
  letter, then letters, digits and "_" (`page_component_field_key_invalid`).
  This applies at the top level, in an object and in a list item. So
  `hero-title`, `_label`, `Title`, `a.b`, `a/b` and an empty key are refused.
  This is one rule for three places. The MCP `foundry.content.patch` input
  schema accepts a field path only when each segment has this shape
  (`editableFieldPathPattern` in `mcp-tool-registry.ts`). The shape is also
  safe in a published rich-text file name. A wider key rule would list paths
  that `foundry.content.patch` refuses, or would need a wider MCP input and an
  encoding for file names.
- The same two places refuse two keys at one level that differ only in letter
  case, such as `fooBar` and `foobar`
  (`page_component_field_key_case_twin`). On a file system that ignores letter
  case, as macOS and Windows do by default, their rich-text files are one
  file. The rule applies to every key, not only to `richText` keys, so it
  stays one simple rule. In a list that does not declare `id`, each item gets
  an `id` key, so a field such as `iD` is refused there too. The same key at
  two levels, such as `title` and `details.title`, is allowed, because the
  paths differ.
- Both errors name the component and the key, and give the rename steps
  below.
- The registry's validation refuses a registered section that uses one item
  id twice. It also refuses an item id that does not have the item id shape
  (`projectedItemIdPattern`: a lowercase letter, then lowercase letters,
  digits and "_"). This applies also when a list declares its own `id` field.
  The field list gives no path to an item whose id does not have this shape.
- `requireUniqueSiteFieldPaths` takes the registry, so the duplicate-path
  check includes registered text. `applySiteDefinitionEdits`, page add and
  page copy, approval and publication all pass it.

#### Renaming a field key

When this rule was made, every registered field key of the one known
installation already had the field key shape, and no foundation release was
published. So no known installation must rename a key. An installation that
has a refused key renames it in three steps:

1. Rename the key in the component's registration.
2. Rename the stored prop in each page that uses the component. The Site
   Definition stores the props under the key, so the old stored prop is not
   valid for the renamed registration.
3. Save the draft, approve it and publish it.

A published rich-text file of a renamed `richText` prop then has the new
name, so its approval is made again.

### 2. Who passes the registry

- `foundry.content.patch`, through `createMcpDraftApplication`.
- The one save path, `composedAndEditedDefinition` in `content-revisions.ts`,
  which already holds the registry for the composition.
- The review summary, `createContentChangeSummary`. It also names a
  registered section by its label ("Card grid removed"), not as "Section".
- The MCP draft scope check, `mcpRevisionScopes`, so a changed registered text
  needs `content.draft`.
- Approval and publication, through `createContentPublicationApplication`,
  and the published site bundle, `createPublishedSiteBundle` (section 4).
- `foundry.section.list`. It reads `sectionTypeTextFields`, which walks a
  registration by the same rule. Each field it lists has a `path` template
  (`<sectionId>.props.cards.<itemId>.body`), and it lists only text. So every
  path it lists is a path `foundry.content.patch` accepts.

The application factories (`createContentRevisionApplication`,
`createMcpReadApplication`, `createMcpDraftApplication`,
`createMcpPublicationApplication` and `createContentPublicationApplication`)
take the registry as `pageComponents`. Each
uses the foundation registry when none is given, the convention these
factories already follow. The reference installation passes
`installedPageComponentRegistry` to each of them.

### 3. Who does not pass it yet

- **The editor's side panel and its draft recovery.** The canvas already edits
  registered text in place and saves it through the page composition
  (ADR-0032). Each piece of text has one editing surface, so the side panel
  does not list it a second time.
- **The validator.** No translation of a registered text can be stored yet.
  ADR-0061 lets the translatable field list and the language view take the
  registry, so the public site shows a registered translation when one
  exists, but the validator does not take it yet. The tickets that write
  translations (#298, #299) must pass the registry to
  `listTranslatableSiteFields`, `languageView` and the translation check.
  `isBaseSiteDefinition` has no registry, so that check belongs in
  `isSiteDefinitionWithPageComponents`. For the same reason, a translated
  registered `richText` prop has no published file under
  `content/rich-text/_<lang>/` yet.

  Update for #299: the editor writes translations, so it passes the registry
  to `listTranslatableSiteFields`, `languageView` and the new
  `editorLanguageView`. `isSiteDefinitionWithPageComponents` now runs
  `assertRegisteredTranslationsValid`. That check refuses a stored
  translation whose path is not a registered text field of its page, and a
  translated section that the component would refuse. The base check skips
  these paths, because it has no registry.

  Update for #343: draft recovery passes the registry. The side panel still
  does not list registered text. Recovery needs it because a page's
  structure record keeps the text of a section the page already holds. So a
  change to registered text is kept as its own field record, with the
  existing `{ path, value, baseValue }` shape. `draftRecoveryEdits` and
  `durableSchemaRecoveryEdits` list fields with the registry, and both
  recovery sources compare with
  `recoveryFieldValues`, which uses it too. "Use my value" checks a
  recovered field with the registry, as the editor's reducer does. A
  structure record names a registered section by its component, as
  `toPageCompositionIdentity` does with the registry, so a record for a page
  with a registered section matches that page.

  A record written before this change holds registered text only inside the
  structure record. Before recovery compares the edits,
  `withFieldRecordsFromStructure` gives a field record for each text that a
  structure record changes in a registered section that both the record and
  its base hold. A list item the record adds gets a field record with no
  earlier text. A field record the record already holds stays as it is. The
  stale-workspace recovery runs it on the old browser record before it merges
  that record with the saved edits, so a saved field record cannot hide newer
  text. The structure-record upgrade keeps a registered section as it is.
  Before, it refused every page that held one. Schema-upgrade
  recovery (`durableSchemaRecoveryEdits`) also carries each translation, with
  `translationRecoveryEdits`, in the record shape #299 uses.

  Field records make a stored record longer. Both stores now use one limit,
  `maximumRecoveryEdits` (500 edits). No write stores a record over the
  limit: the write is refused, the older record stays, and the edit still
  goes to the server save. A stored record over the limit is not deleted
  when it is read. Recovery stops, and the editor shows the existing
  "recovery storage is unavailable" message.

### 4. A registered rich-text prop is a published rich-text file

Spec #291 section 7 says registered rich-text props become published
rich-text files. `serializeSiteDefinitionRichTextForPublication` takes the
registry. With it, each registered `richText` field is written as Markdown on
the same rule as other rich text: the field path with "/" for ".", under
`content/rich-text/`. For example,
`content/rich-text/section_story/props/story.md`, and inside a list
`content/rich-text/<sectionId>/props/<key>/<itemId>/<field>.md`.

The publication application passes the registry in all three places that
make the files: the files of the commit, the approval fingerprint
(`artifactHash`), and the check that a restore reads back the same files
(`restore_artifact_mismatch`). The serialization version does not change.
These files fit the `content/rich-text/` rule that the current version
already has (ADR-0056 section 1).

A publication made before this change has no file for registered rich text.
The restore check makes two file sets, with and without the registry. It
checks the set whose hash is the approved `artifactHash`, so such a
publication can still be restored. If no set has that hash, it checks the set
with the registry, and the restore is refused.

## Consequences

- An agent can write registered text with `foundry.content.patch`, and a
  reviewer reads which registered text changed.
- A reorder of list items changes no field path, because the path holds the
  item id and the editor keeps each item's id (ADR-0056 section 2).
- A caller that does not pass the registry sees fewer fields. Section 2 lists
  every caller that must pass it. A new caller that reads or writes registered
  text must pass it too.
- A site with a registered `richText` prop gets new published files, so its
  artifact hash changes once. An approval made before this change no longer
  matches and must be made again. A publication made before this change can
  still be restored (section 4). The reference installation has no
  registered `richText` prop, so its published files do not change.
- The Site Definition schema does not change, so there is no schema step. A
  registration with a refused field key now fails when the registry is built.
  Its stored props must be renamed with the key (section 1, "Renaming a field
  key").
- The MCP output schema of `foundry.section.list` gains the required `path`
  on each field. The MCP input schemas do not change.
- The `foundry.content.patch` input also limits a field path to 300
  characters. The Site Definition does not limit the length of an id or a
  field key, so a very long path can be listed and then refused. This was
  already true for fields of built-in sections before this change. A
  separate ticket must decide it:
  [#332](https://github.com/Humber-Foundry/foundry-cms/issues/332).

## Alternatives considered

- **Make `listEditableSiteFields` use the foundation registry when no
  registry is given** — rejected. Such a caller would see the contact form
  block's text but not the installation's own sections: a second, partial
  field list. The application factories keep their foundation default
  (section 2), because each one is built with the installation's registry.
- **Tell text props from their stored values** — rejected. A photo address, a
  link and a choice are strings too, and the stored value does not say that a
  prop is protected.
- **Store the prop kinds in the Site Definition** — rejected. It is a schema
  step for data the installation already declares in its registry.
- **Refuse only a key with "." or an empty key** — rejected. A key such as
  `hero-title` would get a field path that the `foundry.content.patch` input
  schema refuses, and a key with "/" would share a rich-text file with a field
  inside an object.
- **Widen the MCP field path input and encode file names** — rejected. It
  changes a published MCP input schema and the published file names, for keys
  that no known installation uses.
- **Require the registry in every caller now** — rejected for now. The editor
  leaves registered text to the canvas on purpose (section 3).
