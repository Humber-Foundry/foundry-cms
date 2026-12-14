# ADR-0052: A multi-language site shares one layout, and only its text is translated

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** [#292](https://github.com/Humber-Foundry/foundry-cms/issues/292)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Related:** [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md),
  [ADR-0016](ADR-0016-site-definition-page-collection.md),
  [ADR-0017](ADR-0017-page-scoped-editable-field-paths.md),
  [ADR-0022](ADR-0022-navigation-links-to-pages.md),
  [ADR-0032](ADR-0032-page-composition-slot-per-page.md),
  [ADR-0033](ADR-0033-page-lifecycle-operations.md),
  [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md),
  [ADR-0054](ADR-0054-design-projection-covers-site-languages.md)

## Context

A site owner must feel that they manage one site, not two. They open a page,
change the language with a switch, and keep working on the same page.

Spec #291 compared designs. The product owner approved Option D on
2026-12-12, with every recommended answer in the spec's section 9 and one
change to decision 14.

Two parts of the code make the plain version of Option D unsafe:

- Text inside an installation-registered section has no field path.
  `editableFieldBindings` skips every section with `type: "registered"`. An
  array inside registered props has no item id, so a key built from the array
  position would attach a translation to the wrong item after a reorder.
- A blog post approval binds to the post artifact fingerprint. Its
  `contentHash` reads the post object alone. A translation stored in one
  site-level map would not change that hash or the post revision id. Two
  different French texts could then share one post revision id, and a
  schedule could publish French text that no approval covered (ADR-0004).

## Decision

**A page has one layout, shared by every site language. Only human-readable
text has a value per language. The default language keeps its text in the
existing fields. Each other language stores its text in a `translations` map
on the thing that owns the text, keyed by the existing field path.**

### 1. What is shared and what is translated

- Shared by every language: sections, their order, photos, design tokens,
  section styles, forms, links (`SiteHref`), the canonical origin, and
  registered `image`, `url`, `siteHref` and `select` props.
- Translated: site name, site description, footer, navigation labels, page
  name, web address, the text and rich-text fields of every built-in
  section, every `text`, `textarea` and `richText` prop of a registered
  section, SEO fields and image descriptions, and the slug, title, summary, body, SEO
  fields and main image description of a post.
- A rich-text field is translated as one whole document. There is no
  paragraph-level sync (decision 17).

### 2. Registered text gets field paths and stable item ids (change 1)

Registered text gets the field path `<page prefix><sectionId>.props.<key>`.
Inside an array it gets `<page prefix><sectionId>.props.<key>.<itemId>.<field>`.
Every item of an array in registered props gets a stable `id`, the same rule
the built-in sections use (ADR-0033 section 4). Issue #294 builds this.
[ADR-0059](ADR-0059-registered-text-gets-field-paths-from-the-component-registry.md)
records how: the paths come from the installation's component registry.

### 3. Each translation is stored on its owner (change 2)

The maps are `site.translations`, `page.translations` and
`post.translations`. Each map is keyed by language, then by full field path,
exactly as `listEditableSiteFields` builds it. No new path rule exists.

So a post's `contentHash` and revision id cover its French text with no new
rule. A page delete removes its translations. A page duplicate copies them.

### 4. A translation stores a copy of the default-language text (decision 14)

Each translation entry is `{ value, basis }`:

- `value` is the translated text: a string, or a rich-text document.
- `basis` is a **copy of the default-language value** when the translation
  was written or last confirmed. It is the same type as the field value. It
  is not a hash.

A translation is out of date when `canonicalJson(basis)` differs from
`canonicalJson(<current default-language value>)`. When the translator checks
the field, the editor shows the old default-language text (from `basis`) and
the new default-language text side by side.

This was decided by the product owner on 2026-12-12. It replaces the
recommended answer, which stored a hash. The cost: each translation holds two
texts, so a fully translated language adds about two times the size of the
default-language text to the Site Definition. Issue #293 checks this against
the D1 row size limit and the Worker bundle size limit.

### 5. The language view

`languageView(definition, lang)` returns a plain one-language Site
Definition. Each translatable field holds its translation, else the
default-language text. Sections and pages hidden in that language are taken
out. Each page's slug is its slug in that language. The function also
returns the field paths that show default-language text, so the public site
can mark them with `lang`. It is read-time only and never stored. The public
renderers, the SEO code and the blog render model then work unchanged.

### 6. The other decided answers

The spec's decisions 2 to 17 stand as written in #291. In short:

- Address modes in v1 are `single` and `prefixed` (ADR-0053).
- A site can publish with missing translations. The review screen warns.
- One approval covers every language of a page. One approval and one schedule
  cover every language of a post.
- A missing translated SEO title or description is blank, so the SEO fallback
  runs inside the language. A translated meta tag never shows
  default-language text.
- Schema 1.8.0 gives an upgraded site the default language `en`. The default
  language cannot change after translations exist in v1.
- The dashboard is English only in v1.

## Consequences

- One page id serves every language. Links, analytics, preview and the
  review summary keep working per page id.
- A section added once exists in every language, so the layout cannot drift.
- A page with a very different structure in each language must be two pages,
  each shown in one language.
- The editor must split a save in a non-default language into a layout part
  and a text part. This needs change 1.
- The Site Definition grows by about two times the default-language text for
  each fully translated language (section 4).
- Schema 1.8.0 adds the stored shape (#293). The design projection changes
  once (ADR-0054).

## Alternatives considered

- **Option C: one page per language, linked by a translation group** —
  rejected. Links, the language switch, hreflang, the page list and the
  editor would each need a group lookup, and the layouts of the two pages
  could drift.
- **One site-level translation map** — rejected. It is outside the post
  `contentHash`, so French text could pass under an approval that did not
  cover it (context above).
- **`basis` as a hash of the default-language text** — rejected by the
  product owner (decision 14). A hash can say that the text changed, but it
  cannot show the translator what changed.
- **Keys built from array positions in registered props** — rejected. A
  reorder would attach a translation to the wrong item.
