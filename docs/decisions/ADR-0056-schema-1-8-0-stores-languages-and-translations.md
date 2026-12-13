# ADR-0056: Schema 1.8.0 stores the languages and the translations, with no new serialization version

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** [#293](https://github.com/Humber-Foundry/foundry-cms/issues/293)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Related:** [ADR-0016](ADR-0016-site-definition-page-collection.md),
  [ADR-0033](ADR-0033-page-lifecycle-operations.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md),
  [ADR-0054](ADR-0054-design-projection-covers-site-languages.md)

## Context

ADR-0052 decides how a site with more than one language stores its text.
ADR-0054 decides what the design projection holds. Issue #293 builds the
stored shape in schema 1.8.0, with one projection step (the ADR-0016
pattern). Building it needed some smaller decisions that the spec and those
ADRs do not make:

- whether the published files need a new `contentSerializationVersion`;
- the rule that names each item of an array in a registered section;
- where the reserved slugs live, so a later schema step can add one;
- which language tags are accepted, and how they meet the page slugs;
- which refusal an approval made before the upgrade gets.

## Decision

### 1. No new `contentSerializationVersion`

`foundry.site-publication-artifacts.v3` stays. Its rule is one definition
file at `foundry/published-site.json`, plus any number of Markdown files under
`content/rich-text/`, in folders. A translated rich-text field is published at
`content/rich-text/_<lang>/<field path as folders>.md`. That path already
follows the v3 rule:

- The publisher accepts every file under `content/rich-text/`.
- The artifact hash accepts every path that matches
  `content/rich-text/<segment>/…/<segment>.md`, and `_fr` and `_fr-CA` are
  segments.
- The channel check already proves that the build watch filter rebuilds on a
  nested folder (`content/rich-text/nested/foundry-probe.md`).
- A one-language site publishes the same set of files as before.

A new version would make every installation's channel fingerprint change for
no gain. The schema version already resets every approval once.

Only `value` is published. `basis` is never written to a file. A field that
shows default-language text in a language has no file in that language, and
neither has a section, page or post the language does not show.

### 2. Every item of an array in registered props has a stable id

The id is `<sectionId>_item_<n>`, the rule the built-in sections already use
for their nested items (`remapPageSectionNestedIds`). One function,
`assignRegisteredItemIds`, mints every id:

- The 1.8.0 projection walks the props of each registered section depth
  first: the keys of each object in sorted order, and each item before the
  arrays inside it. Sorted order means a D1 revision row (canonical JSON) and
  a published file (keys as written) give the same ids.
- An array has items only when every entry is an object. Arrays inside an
  object prop and inside an item are walked too. An array of strings has
  nothing to name. A rich-text document is not walked, because its arrays
  hold nodes, not items.
- An item with a well-formed id that no earlier item of its section uses keeps
  it. Every other item gets the first free `<sectionId>_item_<n>`, counted
  from its own position.
- A new registered section, a page copy and a save from the visual editor use
  the same rule. The editor keeps the id an item was submitted with, so a
  reordered card keeps its id.

The validator and the component registry require the id. The renderer never
draws it, so an upgraded page renders the same HTML.

### 3. One list of reserved slugs, in the projection module

The list lives in `site-definition-projection.mjs`, because that plain
JavaScript module cannot import TypeScript. `reservedPageSlugs` in `pages.ts`
is the same value. So the JSON Schema, the page lifecycle and the projection
read one list.

Schema 1.8.0 adds `index` and `404` to the list (#314, decided by the product
owner on 2026-12-13). Public pages are static files (ADR-0051). With the home
page served as `index.html`, `/index` redirects to `/`. `/404` serves the
site's not-found page, `404.html`. So a page at either address cannot be
reached. The change ships in this schema step, so a site pays one version step
and one approval reset.

- The JSON Schema refuses a page at either slug, because it reads the list.
- The page lifecycle refuses either slug in the editor, before a publish, with
  the sentence it uses for every reserved slug.
- The 1.8.0 projection refuses a stored page at any reserved slug with
  `ReservedPageSlugError` (code `site_page_slug_reserved`). The message names
  the page by title and id, and tells the owner to give it another web
  address, then upgrade again. A D1 revision row and the published file get
  the same refusal. The installation build projects the published file, so
  the build stops with this message. A D1 read that fails the upgrade is
  reported as a configuration error, as before.
- The static copy step keeps its own check for these slugs (#283) as a second
  guard.

A slug added to the list later must ship in the same schema step as this
projection rule. Otherwise an installation with such a page fails validation
after it upgrades.

### 4. Language tags

- A tag is a language of two or three lowercase letters, an optional script
  (`Latn`) and an optional region (`CA` or `419`), in the usual case:
  `en`, `fr`, `fr-CA`. A longer language subtag is not accepted, so no tag can
  spell a route word.
- A tag may not be a reserved slug, compared without case.
- No page may take a site language tag as its web address, in any language,
  once the site has more than one language or uses `prefixed` addresses. A
  site with one language and today's addresses has no language segment, so an
  upgraded page whose slug is `en` keeps it.
- The home page is shown in every site language, and its web address is not
  translatable. Every language needs a home page at `/<lang>/`.

### 5. "Absent" means every language, and is the only way to say it

`page.languages`, `post.languages` and `section.hiddenIn` are absent when
the thing is shown in every language. An empty list is refused, so there is
one way to write it. The `translations` maps are absent when there are none.
The projection adds none of these to an upgraded site.

### 6. Each language is checked with the ordinary rules

`isBaseSiteDefinition` writes each language's translations into the fields
and checks the result with the ordinary validator. So a translated text has
the same type and length rules, a translated web address has the same slug
rules and reserved words, and no two pages and no two posts share a slug in
one language. Two pages may not share a slug in a language even when one of
them is not shown there, so showing a page later cannot cause a clash.

### 7. An approval made before the upgrade is refused with `approval_stale`

The stored draft of an open approval is still in its 1.7.0 shape, which the
1.8.0 validator refuses. The refusal would then read `revision_stale`, which
names the draft and not the approval. So the publication check now refuses an
approval whose fingerprint names another schema version with
`approval_stale`, before it reads the draft. A legacy
(`foundry.site-definition.canonical-json.v1`) approval keeps its own rule.

### 8. The language view leaves a missing SEO title or description blank

`languageView` applies decision 16 itself. In a non-default language a
missing SEO title or description is blank, so the SEO fallback runs inside
the language. Neither is reported as default-language text.

### 9. A photo in a shown translation is a published photo

A translated rich-text field can hold a photo that no default-language field
uses. `siteDefinitionMediaAssetIds` reads the `value` of each translation on a
page and on a published post. So the static copy step copies the photo, and
the public media route serves it. A photo found only in a `basis` does not
count, because no page shows a basis. Site-level translations are not read,
because every site field is plain text.

Only content that at least one site language shows adds photos to the set:

- A translation counts only in a language that its page or post is shown in.
- A post translation shows a photo only through the post body, the one
  rich-text field a post has. A plain-text field, such as the title, is text
  even when it holds a media address.
- A page translation can show a photo only through a rich-text field. Today
  the only such field is a built-in section's own field, such as a call to
  action's `body`. A registered section has no translatable field until #294.
  A field path is an owner id and a property path, for example
  `section_cta.body`. The section that holds the field is a built-in section
  with a record (the section or an item in it) with that id and a rich-text
  document at that property path. An id alone is not enough, because the
  validator does not require section ids, or item ids in different sections,
  to be different.
- A translation counts only in a language that shows its holder
  (`hiddenIn`). A translation that no section holds is not a rich-text field,
  so it adds no photo. When more than one section holds a field, the photo
  counts only in a language that shows every one of them, so a photo that may
  be hidden is never published.
- When #294 makes registered fields translatable, this rule must change with
  it. A test checks the set against the photos that `languageView` shows in
  each language, for a site where a registered item has a call to action's
  id. #294 must extend that test to its new fields.
- A section's own photos count when at least one of its page's languages
  shows it. A section hidden in every one of those languages adds nothing.

So a photo that only a hidden translation uses is not copied into the static
files and is not served. A photo that some language shows is served once,
for every language. #291 section 4.5 says "Layout and photos are shared by
English and French", and section 6 says "One photo serves every language."

### 10. Both read paths give the same definition

A D1 revision row goes through `upgradeSiteDefinition`, and the published
file goes through `projectPublishedSiteDefinition`. Before 1.8.0 only the
published-file path gave a page with no `media` an empty list. Now the shared
projection gives every projected page an explicit `media` list, and
`projectPublishedSiteDefinition` is the same projection. So a valid 1.7.0
definition upgrades to the same 1.8.0 definition on both paths, whatever its
key order and whether its pages have `media`.

## Size

Measured on the reference site with one fully translated language
(`language-size.test.ts`): 38 translated fields hold 1,708 bytes of
default-language text. The definition grows from 3,384 to 8,528 bytes: two
copies of the text, plus about 45 bytes for each entry's path key and
`{ value, basis }` wrapper.

- **D1 row limit** — 2,000,000 bytes for one string or row. A definition
  whose text is nearly all of its size about triples with one fully
  translated language. So a one-language definition up to about 650 KB fits
  with one translated language, and each further language adds about two
  times its text again. The reference site is 3.4 KB.
- **Worker size limit** — 64 MiB uncompressed on every plan since
  2026-09-04. The compressed limit is gone. The definition is a few KB of it.

## Consequences

- Every site gets the 1.8.0 shape on read, with no manual step. A 1.7.0 site
  renders the same addresses and HTML.
- `scripts/assert-exact-production-content.mjs` accepts the 1.7.0 content
  hash of a deployment made before the upgrade.
- Every open approval is refused once (ADR-0054). The blog post artifact
  fingerprints and the MCP schema hashes change once, because they carry the
  schema version.
- Writes that remove a field with a translation (a section remove, a page
  copy, a blog update that replaces the post) do not prune or re-key the
  translations yet. Nothing writes a translation in 1.8.0. The tickets that
  add translation writes (#298, #299, #302) must handle them.

## Alternatives considered

- **A new serialization version for the `_<lang>` files** — rejected
  (section 1).
- **Item ids from a hash of the item text** — rejected. An edit to the text
  would change the id and detach the translations.
- **Item ids in props key order as written** — rejected. A D1 row and a
  published file can hold the keys in different orders.
- **A second copy of the reserved slugs in the projection** — rejected. Two
  lists drift, and #314 would have to change both.
- **Reserve every language tag in every site** — rejected. An upgraded
  one-language site with a page at `/en` would fail validation.
- **Leave the old approval to fail as `revision_stale`** — rejected. The spec
  and ADR-0054 promise `approval_stale`, and that names the real reason.
