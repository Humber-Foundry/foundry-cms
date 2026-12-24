# ADR-0056: Schema 1.8.0 stores the languages and the translations, with no new serialization version

- **Status:** Accepted
- **Amended:** 2026-12-14 by
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)
  (`site.languages` may hold `blogWords`, added in place at 1.8.0); and
  2026-12-15 by
  [ADR-0069](ADR-0069-a-translation-basis-the-field-refuses-is-taken-out.md)
  (a translation's `basis` is optional, in place at 1.8.0); and 2026-12-15 by
  [ADR-0070](ADR-0070-one-language-tag-check-and-input-is-normalized-first.md)
  (one check of the tag form in section 4, and public input is normalized
  before it); and 2026-12-24 by
  [#506](https://github.com/Humber-Foundry/foundry-cms/issues/506) (an item
  that the Owner makes in the side panel gets a random id, a note in
  section 2)
- **Date:** 2026-12-12
- **Issue:** [#293](https://github.com/Humber-Foundry/foundry-cms/issues/293)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0016](ADR-0016-site-definition-page-collection.md)
  (the reserved slugs), [ADR-0013](ADR-0013-blog-post-images.md) and
  [ADR-0026](ADR-0026-analytics-and-media-occurrences-per-page.md) (the
  published photo set)
- **Related:** [ADR-0033](ADR-0033-page-lifecycle-operations.md),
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

Later, [ADR-0058](ADR-0058-publication-dates-feed-the-static-sitemap.md)
moved new publications to `foundry.site-publication-artifacts.v4`, to add
`foundry/published-dates.json`. That change is for the sitemap dates, not
for languages. v4 keeps the same rule for rich-text paths, so the `_<lang>`
files need no version of their own in v4 either.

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
- Note (#506): an item that the Owner makes in the visual editor's side
  panel ("Add item", or "Duplicate") gets its id when it is made, before the
  editor holds it. The id is `<sectionId>_item_r` and 16 random lowercase hex
  characters. The letter `r` keeps it apart from every numbered id, and an
  id is never used again. So a new item cannot take the id of a deleted
  item whose translations are still in the draft. The rule above keeps this
  id, because it is well formed. It applies only to arrays whose items do
  not declare their own `id`.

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
Amended 2026-12-15: a legacy approval no longer has its own rule. It is
refused as `approval_stale` at the same place (ADR-0073).

### 8. The language view leaves a missing SEO title or description blank

`languageView` applies decision 16 itself. In a non-default language a
missing SEO title or description is blank, so the SEO fallback runs inside
the language. Neither is reported as default-language text.

### 9. Two photo sets: the published set and the referenced set

A translated rich-text field can hold a photo that no default-language field
uses. A section can be hidden in one language and shown in another. So the
published photo set must follow what each language shows.

`siteDefinitionMediaAssetIds` in
`packages/site-definition/src/media-references.ts` is the only source of the
set. For each language in `site.languages.available`, it makes
`languageView(definition, language)` and collects the photos of that view:
each page's photo occurrences, each photo in a page's sections, and the main
image, share image and body photos of each public post. The set is the union
over all the languages. So:

- A photo that only a translation uses is published, because the view of
  that language shows it.
- A photo in a section that one language hides is published only if another
  language shows it.
- A photo found only in a `basis` is not published, because no view shows a
  basis. An unpublished post adds no photo.
- A photo that every language has stopped using leaves the set. The static
  copy step then removes its files, as #287 does.
- A one-language site has one view, the definition itself. Its set is the
  same as before 1.8.0.

There is no second rule about which section holds a translated field.
`languageView` removes hidden sections before it applies the translations, so
the set always matches what the site shows. #294 gave registered text field
paths, but not translations (ADR-0059). When a later ticket makes registered
text translatable, the set follows with no change here.

If a language view cannot be made, for example because two shown sections
give one field path, the function throws and names the reason. It never
gives a smaller set. The validator already refuses a definition that gives
one field path twice, in any language, so a saved draft or an approved
revision never makes a view fail. The validator only answers yes or no, so
a save, a page operation and a publish first call
`requireUniqueSiteFieldPaths`, which names the path:

- A save or a page operation is refused with a validation error on that
  path: "Two parts of the site use the field <path>. Give one of them
  another id."
- An approval or a publish is refused with `site_field_path_duplicate` and
  the path.

The static copy step is plain Node and cannot run TypeScript. So the
reference site has a route, `/__foundry/published-photos.json`, under the
reserved `__foundry` path. It is `force-static`, so Next.js prerenders it at
build time from the published definition. It returns a sorted JSON list of
the published photo ids and nothing else: no draft photo, no `basis` photo
and no photo that only a hidden section holds. The copy step reads the
prerendered body from `.next/server/app/__foundry/published-photos.json.body`.
It does not copy the list into the static assets.

If the list is missing, is not valid JSON, is not a list, or holds an id that
is not a valid asset id, the copy step stops the build with a message that
says so. It never takes an empty list, because an empty list would remove
every published photo as stale.

The public media route serves only the photos in the published set. If no
language view of the published site can be made, it answers 503 with
`published_site_invalid` and logs the field path, because it cannot know
which photos are public.

The referenced photo set, `siteDefinitionReferencedMediaAssetIds`, answers a
different question. The published set asks "which photos can the public
see?". The referenced set asks "which photos does the site still use?". It
holds every photo reference in the stored definition, for every page and
every post, published or not: each placed occurrence, each photo in every
section, shown or hidden, each page's share image, each post's main image,
share image and body photos, and each photo in the `value` of a translation
in any language. It does not hold a `basis` photo, because a basis is a copy
of old text, not a use. Before languages existed the used-photo set also left
out unpublished posts and page share images. That was a gap, and this set
closes it. It never makes a language view, so it cannot fail.

- The Photos page uses the referenced set to refuse a delete. A section that
  every language hides can be shown again, so its photo must stay.
- The media application checks the referenced set of the published site and
  every open draft workspace before it deletes a photo, regardless of who
  owns the draft or which delete path called it. A refusal returns
  `media_asset_referenced` and names the published site, the caller's draft,
  another member's draft, or a draft photo placement as applicable. The
  response does not expose another member's workspace id or content. D1
  records the referenced set with each saved draft revision. Its migration
  backfills canonical references in existing open drafts; the application
  reads every current open draft on the primary database with the same
  reference helper, including encoded paths the SQL backfill cannot decode.
  D1's delete reservation and content save share an atomic guard:
  a save adding a reference and a delete of that photo cannot both succeed.
  Local development uses its shared media-content coordinator for the same
  save/delete ordering. The media route uses the application rule and has no
  separate delete rule.
- An editor's photo access for a draft preview uses the referenced set too.
  The editor may need any photo the draft holds.

The referenced set is wider than the published set. It also holds photos
that no language shows now, unpublished posts' photos and page share images.
This is not a second rule for the published set: each set has one function
and one question.

A photo that some language shows is served once, for every language. #291
section 4.5 says "Layout and photos are shared by English and French", and
section 6 says "One photo serves every language."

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

  Update for #299: the save command now takes out the translations of a
  section or a list item that a page composition removes
  (`pruneTranslations`). This covers a save from the editor and a section
  restructure, because both apply a page composition. A page copy does not
  copy the translations of the page. A blog update is still for #302.

  The save command takes a page composition as default-language content. It
  does not turn French text inside a composition into translations. The
  editor does that split in the browser (`applyLanguageViewChange`), so it
  sends a default-language composition and edits that name a language. A
  client that writes a page in another language, such as the MCP tools of
  #298, must send the same split.

  Update for #298: the MCP tools write every language.

  - `foundry.content.patch` makes a language write on a copy of the draft
    (`setTranslation`, `clearTranslation`) and builds the save with
    `translationSaveChanges`. `foundry.blog.update` in another language puts
    the post into the editor language view, turns it back with
    `applyLanguageViewChange`, and builds the save with
    `translationSaveChanges`. No MCP tool has its own copy of the split.
  - A section remove takes its translations with it, as above. A page copy
    takes no translation, because its sections have new ids. A blog update
    with no language keeps every translation and `languages`, and takes out a
    translation whose field is gone (`pruneTranslations`). This closes the
    blog part left for #302.
  - A page composition may change a section's `hiddenIn`. It is a layout
    choice, like the section's place on the page, so `foundry.page.restructure`
    `show_in` and `hide_in` go through the composition boundary.

  Five choices the spec did not make were decided for #298:

  1. `foundry.translation.list` reads the current revision of a draft, with
     `content.draft`, the same scope as `foundry.workspace.get`. An agent
     writes the draft and a person approves and publishes it, so the agent's
     list of work is the draft, and it empties as the agent writes. Rejected:
     reading the published site with `site.read`, because then the list
     empties only after a publish.
  2. `foundry.blog.create` in a language that is not the default follows
     decision 13. The default-language fields hold the given text, because
     there is no other text. `languages` is that one language, so the post is
     not shown in the default language. Each text is also stored as a
     translation with the same value and `basis`, so it is neither missing
     nor out of date. When the owner writes the default-language text later,
     those translations are out of date, so the translator is told to check
     them. The result's `notice` says the post is shown in that language
     only and how to show it in the default language. A create that gives
     any other `languages` is refused with `post_shared_field_in_language`,
     because the default-language fields would then show text in the wrong
     language. Rejected: refusing a create in another language, because then
     a post cannot start in French.
  3. `foundry.blog.update` in a language that is not the default refuses the
     whole write, with `post_shared_field_in_language`, when it changes
     anything every language shares: the image addresses, the post's
     `languages`, or any other field that is not translatable text, such as
     the visibility and the dates. Nothing is written. The translatable post
     fields are the ones spec #291 section 2.2 names: the slug, title,
     summary, body, SEO texts and the share image description
     (`seo.shareImage.alt`). A translated slug must be unique among posts in
     its language (section 2.3), and a slug with no translation is not a
     missing translation. The main image description was not yet a field
     then, so a change to it in another language was refused the same way
     until #374 (see the update below). Rejected: ignoring the shared field
     without telling the agent.
  4. The MCP count for a page is the page editor's count, from one function,
     `editorPageFieldPaths`: the page's own texts, the texts of the whole
     site, and the texts of every post shown in the language. Rejected for
     now: leaving post texts out of a page's count, because that changes the
     editor in an MCP ticket. #300 owns the page counts and decides it.

     Update for #300: a post's texts leave a page's count. A page counts its
     own texts and the texts of the whole site (the site name, the
     navigation, the footer), because those show on every page. A post
     counts its own texts. Before, one missing post title counted on every
     row of the Pages list. The page editor, the Pages list and MCP read one
     count, `translationCounts`, built on `editorPageFieldPaths`. The Pages
     editor does not show the post fields (its field groups have no Blog
     group), so "Next missing text" walks the page's count only. Before
     #300 it could stop on a post field that was not on screen. The post
     composer gets its language marks in #302.

     Also for #300: a translation edit in a save may carry `basis`, the
     default-language text the owner checked the translation against. The
     server stores it as given. Without it, the server stores the text the
     save leaves in the field, as before. The editor sends it only when the
     two differ: the default-language text changed after the check, for
     example in another tab. A save is applied to the revision the editor
     read, so the text it leaves is the text the editor had. The server
     checks a `basis` as it checks the field's own text, with the same
     limits. A default-language edit may not carry `basis`. No MCP tool
     takes it. Every browser recovery record of a written translation
     carries its `basis`, because a record may be applied after another tab
     saved different default-language text. So an unsaved "Still correct",
     and a text changed after it, keep their mark through a reload. A record
     written before #300 has no `basis` and is read as before.
  5. `foundry://site` keeps `locale` for older clients as the default
     language. The installation's locale stays when its language is the
     default language; otherwise `locale` is the default language tag.
     Rejected: always the installation's locale, because a site whose default
     is French would then report an English locale.

  Update for #374: a post's main image description,
  `<postId>.mainImage.alt`, is an editable and translatable field, owned by
  its post (spec #291 section 6: image descriptions are translations). No
  stored path changes (ADR-0017); this adds a path. The field exists only
  while the post has a main image, because a description with no picture
  describes nothing. A write to the description of a post with no main
  image is refused with a sentence that says so. A stored translation of it
  on a post with no main image still loads: the validator accepts it as
  text. A refusal there would refuse a read. Only a default-language save of
  its own post (`editBlogPostDefinition`) takes it out, through
  `prunePostTranslations`. That save prunes the stored post before it
  applies the edit. It prunes the new post after the edit. So an old
  translation cannot come back with a later, different picture. And a save
  that takes the main image out also takes out its translations. Every other
  write keeps it: `pruneTranslations` over the whole definition leaves it in
  place. So a write to another post or to a page changes no post it does not
  write, and no post's content hash changes without a new revision of that
  post. The main image address stays shared, so
  `foundry.blog.update` in another language may change the description and
  is still refused for a change to the picture. The share image description
  keeps its field when the share image is removed, so its translation is
  kept; #384 tracks that difference.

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
