# ADR-0059: The text of a registered section gets its field paths from the installation's component registry

- **Status:** Accepted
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
To prevent this:

- `createRegisteredPageComponent` and the registry builder refuse a field key
  that does not start with a lowercase letter or holds a character other than
  a letter, a digit or "_" (`page_component_field_key_invalid`). This applies
  at the top level, in an object and in a list item.
- The registry's validation refuses a registered section that uses one item
  id twice. It also refuses an item id that does not have the item id shape
  (`projectedItemIdPattern`: a lowercase letter, then lowercase letters,
  digits and "_"). This applies also when a list declares its own `id` field.
  The field list gives no path to an item whose id does not have this shape.
- `requireUniqueSiteFieldPaths` takes the registry, so the duplicate-path
  check includes registered text. `applySiteDefinitionEdits`, page add and
  page copy, approval and publication all pass it.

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
- **The translatable field list, the language view and the validator.** No
  translation of a registered text can be stored yet. The tickets that write
  translations (#298, #299) must pass the registry to
  `listTranslatableSiteFields`, `languageView` and the translation check.
  `isBaseSiteDefinition` has no registry, so that check belongs in
  `isSiteDefinitionWithPageComponents`. For the same reason, a translated
  registered `richText` prop has no published file under
  `content/rich-text/_<lang>/` yet.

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
- No stored shape changes, so there is no schema step. The MCP output schema
  of `foundry.section.list` gains the required `path` on each field.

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
- **Require the registry in every caller now** — rejected for now. The editor
  leaves registered text to the canvas on purpose (section 3).
