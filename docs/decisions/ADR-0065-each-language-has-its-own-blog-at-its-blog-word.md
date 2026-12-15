# ADR-0065: Each language of a `prefixed` site has its own blog at `/<lang>/<blog word>`, and `site.languages.blogWords` is added in place at 1.8.0

- **Status:** Accepted
- **Date:** 2026-12-14
- **Issue:** [#302](https://github.com/Humber-Foundry/foundry-cms/issues/302)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 5.5, decision 5)
- **Amends:** [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md)
  (`site.languages` gets an optional fourth key, in place at 1.8.0),
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)
  (section 3, the Blog link and the post cards, and section 5, no language
  blog routes),
  [ADR-0063](ADR-0063-settings-change-the-language-settings-in-the-draft.md)
  (section 3, the addresses that move with the address mode, and the
  language settings now hold the blog words),
  [ADR-0062](ADR-0062-language-pages-have-their-own-head-and-sitemap-entries.md)
  (section 4: each post in the sitemap per language),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md) (the table
  of static files),
  [ADR-0064](ADR-0064-the-preview-marks-the-page-language-on-the-drawn-site.md)
  (section 2: the public blog now has language addresses; the preview keeps
  its own blog routes)
- **Related:** [ADR-0054](ADR-0054-design-projection-covers-site-languages.md),
  [ADR-0060](ADR-0060-product-strings-are-a-catalogue-an-installation-can-override.md)

## Context

Before #302, a `prefixed` site served its blog only at `/blog` and
`/blog/<slug>`, in the default language (ADR-0061 section 5). A post had
French text, but no address showed it.

The spec gives each language its own blog at `/<lang>/<blog word>/<slug>`
(decision 5). Schema 1.8.0 had no place to store the blog word.

## Decision

### 1. `site.languages.blogWords`, in place at 1.8.0

`site.languages` gets an optional fourth key, `blogWords`. It maps a site
language to the word of that language's blog address, for example
`{ "fr": "blogue" }`. A language with no entry uses `blog`.

The key is added to schema 1.8.0 in place, with no version bump. This
changes ADR-0056 in one way only: `site.languages` may hold `blogWords`. The
reasons:

- The key is optional. Every file stored before #302 has none, and stays
  valid with the same meaning.
- No projection step is needed, because nothing old is reshaped.
- A version bump would make every open approval stale (ADR-0054), for no
  change in any stored content.

ADR-0056 section 5 still holds: absent is the only way to say "none". An
empty map is refused (`minProperties: 1`). Settings stores the word `blog`
as no entry.

### 2. The rules for a word

These rules run on every site, `single` or `prefixed`. So a saved word stays
valid when the owner turns on language addresses later.

- A word has the web-address pattern and the length limit of a page web
  address.
- A word is not a reserved word (ADR-0056 section 3). The word `blog` is
  allowed.
- A word is not a site language tag, compared without case, because a tag
  is the first segment of a language address.
- A word is not the web address of a page shown in the same language,
  because both would be `/<lang>/<word>`. A page in another language may use
  it.
- Each key is a site language. The default language may have an entry.
- Two languages may share a word: `{ "en": "news", "fr": "news" }` is valid.

JSON Schema checks the first two rules. `assertBlogWordsValid` in
`blog-words.ts` checks the others.

### 3. The addresses

On a `prefixed` site, every language, the default language included, has:

- its blog index at `/<lang>/<word>`;
- each public post shown in that language at `/<lang>/<word>/<slug>`, where
  `<slug>` is the post's web address in that language.

These addresses follow the trailing-slash rule of prefixed pages: no
trailing slash, except on the language home page `/<lang>/`. A `prefixed`
site no longer serves `/blog` or `/blog/<slug>`.

A `single` site always serves `/blog` and `/blog/<slug>`. It does not read
`blogWords`, even when it has an entry. Its public HTML stays the same, byte
for byte.

`blogIndexPath` and `blogPostPath` in `blog-words.ts` make these addresses.
The route `app/[slug]/[page]` serves the blog index when `<page>` is the
blog word of the language. The new route `app/[slug]/[page]/[post]` serves
the posts. Both list every address for prerendering, so each one is a
static file (ADR-0051).

### 4. What a language blog draws

- The blog index and the post page draw the language view. So the index
  lists only the posts shown in that language.
- A text with no translation shows the default-language text, marked with
  `lang` (ADR-0061 section 4). The main image description works the same
  way (#374).
- The blog index strings ("Blog", the empty state) move to the product
  string catalogue, in the `blogIndex` group (ADR-0060). So a French-only
  `single` site now shows its blog index strings in French, as it already
  did for the site header and footer.
- The header Blog link and each post card link go to the blog of the page
  language. A post not shown in the page language links to the post in the
  default language, or in the first site language that shows it, marked
  with `hreflang`. This replaces ADR-0061 section 3, "The Blog link and the
  post cards".

### 5. The head and the sitemap

The blog index and each post have the head of ADR-0062: the canonical
address in the language, the `hreflang` links of every language that shows
it, plus `x-default` (the language chooser at `/`), and `og:locale`. A post
head has `og:type` `article`.

The sitemap of a `prefixed` site lists each post once per language that
shows it, with the same alternates. It does not list the blog index, the
same as on a `single` site.

### 6. The fingerprint

The post render model is built per language. On a one-language site, the
post fingerprint hashes the one default-language model, as before. On a
`single` site the model is the same, so no fingerprint or approval changes.
On a one-language `prefixed` site the model's route moves from
`/blog/<slug>` to `/<lang>/<blog word>/<slug>`, so its post fingerprints
change once and its open post approvals go stale. On a site with more languages, it
hashes the list of every language's model. So a French-only edit makes an
approval stale, and one approval and one schedule publish every language.

### 7. Settings

Settings > Languages shows a "Blog address word" field for each language,
only when language addresses are on. The change `set_blog_word` checks the
rules of section 2 and names the reason in a sentence the owner reads.

- Removing a language takes out its word.
- A one-language site that changes its one language keeps its word, under
  the new language.
- `sameLanguageSettings` compares the words, so only the Owner can change
  them, also through restore or publish (ADR-0063).
- The address mode confirm lists the blog addresses that move. It no longer
  says that blog addresses do not change.

No MCP tool writes `site.languages`. Issue #399 adds one.

### 8. The static files

The prerender check and the static copy step list
`<lang>/<word>.html` and `<lang>/<word>/<slug>.html` for each language of a
`prefixed` site, and no `blog.html`. A post whose web address in a language
is `index` stops the build, because Cloudflare redirects
`/<lang>/<word>/index` to `/<lang>/<word>/`.

## Known limits

- **(a)** A one-language site cannot rename `/blog` yet. For example, a
  French-only site serves its blog at `/blog`, because a `single` site does
  not read `blogWords`.
- **(b)** Changing the word on a live site breaks old links, in either mode.
- **(c)** The analytics projection's route history (`currentRouteHistory`)
  lists only `/blog/<slug>` for a post and `pagePath` for a page. It does not
  list language addresses. That gap came with the language pages of #296.
  The page-view beacon counts language posts through
  `publishedContentRoutes`.
  There are no redirects in v1 (spec #291 section 8). Redirects for a
  changed word belong to #377.

## Out of scope

- The post composer in each language: the language switch, the
  out-of-date marks, the "This post in:" control and the French main image
  description field. Issue #398 owns them. #398 built them: the composer
  uses the page editor's switch, marks and language setting, one save
  writes the post and its translations in one revision, and a `languages`
  list that names every site language is stored as no list, as for a page.
- Post preview in each language. The preview keeps its own blog routes
  (ADR-0064): the Blog link opens the list on the default-language home page
  of the preview, and a post opens at `<previewPath>/blog/<stored slug>`, in
  the default language. A link inside the preview never opens a public
  address. `LanguageAddresses.blog` and `LanguageAddresses.post` take the page
  language, so the public site gives the language blog addresses and the
  preview gives its own. A post preview in each language is for a later
  ticket.

## Consequences

- A `prefixed` site has one blog per language. A visitor reads a post in
  the language of the page they came from.
- A link to `/blog` or `/blog/<slug>` on a site that turns on language
  addresses gives "page not found". The address mode confirm names each
  one.
- `verify-prerendered-public-pages.mjs` holds its own copies of the blog
  word rule and the post web address rule, because Node runs it without the
  TypeScript loader. Its tests check that the copies agree with the app.

## Alternatives considered

- **A new schema version, 1.9.0.** Rejected: see section 1.
- **A blog word only for the languages other than the default.** Rejected:
  the default language would then keep `/blog`, unlike its pages, which are
  at `/<default>/<slug>`.
- **Keep `/blog` for the default language on a `prefixed` site.** Rejected
  for the same reason. Every language matches its pages.
- **Read `blogWords` on a `single` site too.** Rejected for #302: a `single`
  site must stay byte for byte the same. Known limit (a) records the gap.
