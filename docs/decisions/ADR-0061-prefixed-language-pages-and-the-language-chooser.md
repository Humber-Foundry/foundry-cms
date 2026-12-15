# ADR-0061: A `prefixed` site serves each page at `/<lang>/<slug>` from its language view, and `/` is a language chooser

- **Status:** Accepted
- **Amended:** 2026-12-13 by
  [ADR-0062](ADR-0062-language-pages-have-their-own-head-and-sitemap-entries.md)
  (the head of a language page and the sitemap per language; closes the
  known gap below)
- **Amended:** 2026-12-14 by
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)
  (each language has its own blog; replaces "The Blog link and the post
  cards" in section 3, and section 5)
- **Date:** 2026-12-13
- **Issue:** [#296](https://github.com/Humber-Foundry/foundry-cms/issues/296)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 3, section 5.2, decisions 3, 4 and 8)
- **Amends:** [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md)
  (the temporary language home page of section 2),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md) (the table
  of static files),
  [ADR-0059](ADR-0059-registered-text-gets-field-paths-from-the-component-registry.md)
  (section 3: the language view now takes the registry)
- **Related:** [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md),
  [ADR-0055](ADR-0055-page-views-counted-by-a-same-origin-beacon.md),
  [ADR-0056](ADR-0056-schema-1-8-0-stores-languages-and-translations.md),
  [ADR-0060](ADR-0060-product-strings-are-a-catalogue-an-installation-can-override.md)

## Context

ADR-0053 gave each language a temporary home page at `/<lang>/`.
That page showed the stored default-language text, `/` still showed the home
page, and no other page had an address on a `prefixed` site.

Spec #291 section 3 and decision 3 say what a `prefixed` site serves. Some
choices were not in the spec or the earlier records:

- The chooser at `/` shows "one owner-written line per language" and "an
  optional shared photo". Schema 1.8.0 has no field for either.
- A registered component draws its own markup. The public renderer cannot
  mark one of its texts with a language by itself.
- The ticket lists `/<lang>/<blog word>/<slug>`, but schema 1.8.0 has no
  blog word setting (decision 5).

The project orchestrator decided these for the product owner on 2026-12-13
(sections 2, 4, 5 and 7).

## Decision

### 1. The addresses of a `prefixed` site

| Address | Route | Drawn from | Static file |
|---|---|---|---|
| `/` | `app/(home)/page.tsx` | the language chooser (section 2) | `index.html` |
| `/<lang>/` | `app/[slug]/page.tsx` | the home page in the language view of `<lang>` | `<lang>/index.html` |
| `/<lang>/<slug>` | `app/[slug]/[page]/page.tsx` | the page in the language view of `<lang>` | `<lang>/<slug>.html` |

- `<slug>` is the page's web address in that language: its translation,
  else its stored web address (decision 4).
- A page that is not shown in a language has no address in it.
  `findPublicPage` takes the language and searches the language view, so it
  does not find that page.
- `app/[slug]/[page]` lists every address for prerendering and sets
  `dynamicParams = false`, so each page is a static file and no other address
  runs the page code. It lists the language segment too: Next.js gives a
  nested `generateStaticParams` the params of the parent layout, not those of
  `app/[slug]/page.tsx`, and the `[slug]` layout lists none.
- A `single` site keeps its addresses and its HTML. Each new route and prop
  is used only on a `prefixed` site. On a `single` site the renderer sets no
  new prop, not even one with no value, because Next.js writes every prop of
  a server-drawn element into the page data inside the HTML.

### 2. The chooser at `/` shows the site name and description of each language

For each site language, in site order, the chooser shows the site name and
the site description in that language, linked to `/<lang>/`. Both are
translatable site fields already. A missing translation shows the
default-language text and carries `lang="<default>"`. A language whose
description is empty shows the name only: no blank line, and no text from
another language. The chooser has no photo. A separate ticket adds a shared
photo field. The page does not send a visitor to a language by the browser's
language (decision 3).

The page is in the default language (`<html lang>`). Each item carries the
`lang` of its own language, and the heading asks for a language in every
site language. Each part of the heading carries the language its text is
in (`productStringLanguage`). For a language that the product does
not ship and the installation does not override, that is the English text,
so the part says `en`. The heading shows each text once.

### 3. Links between languages

- **The language switch.** The header of a page with a language in its
  address lists every site language. Each link opens the same page id in
  that language, at its address there. If the page is not shown in that
  language, the link opens that language's home page. The current language
  has `aria-current="page"`.
- **A `page:` link.** It resolves inside the page language. If the target
  page is not shown in the page language, the link goes to the target page in
  the default language, or in the first site language that shows it when the
  default language does not. The link has `hreflang` and shows the name of
  that language after its label, in that language: "Équipe (English)"
  (decision 8). A navigation item to such a page is not shown (ADR-0052).
- **The Blog link and the post cards.** Replaced by ADR-0065 section 4. The
  text below records the rule before #302. The blog has no language addresses
  yet. On a page in a language other than the default, the header Blog link
  goes to the default-language blog at `/blog`, and it is marked in the same
  way. So is the link of each post card in the home page's post list, to
  `/blog/<slug>`. That link uses the slug that is stored for the post, not
  a translated slug. Only `/blog/<stored slug>` is served until #302 adds the
  language blog routes, so a translated slug would give a broken link.
  `PublicLanguageContext.postLink` makes the link from the post id.

The language name comes from `Intl.DisplayNames` in that language, with a
capital first letter ("English", "Français"). It is not a product string,
because it names the language in that language on every page.

### 4. Default-language text carries the default language's `lang`

On a page in a language other than the default, a missing translation
shows the default-language text (decision 6). The element that holds it
carries `lang="<default>"` (spec #291 section 5.2), so a screen reader reads
it with the right voice. A translated text never carries it.

- **Built-in sections, the site name and navigation labels.** The renderers
  mark each such text. A plain text gets a `<span lang>`. Rich text gets the
  `lang` on its existing container.
- **The post cards on the home page.** A post title, excerpt and share image
  description that have no translation are marked in the same way. A main
  image description is not a translatable field, so on a page in another
  language it is always marked with the default language.
- **The language view takes the component registry.** The public routes give
  `languageView` the installation's registry, so the text props of a
  registered section are translated and reported like built-in text. This
  amends ADR-0059 section 3 for the language view and the translatable field
  list. The validator takes the registry too
  (`isSiteDefinitionWithPageComponents` calls
  `assertRegisteredTranslationsValid`), so a stored registered translation is
  accepted when it is valid text for a registered text prop (#299).
- **A registered component that marks its own text.** It sets
  `marksDefaultText: true` on its installed registration. For each text
  prop, it calls `propText(context, propPath, value)` or puts
  `propLanguage(context, propPath)` on the element that holds the text.
  `foundry/README.md` explains this to an installation. The reference
  installation's attention story, contact form and newsletter signup do
  this. The two forms must, because they also show French product strings
  that a section-wide mark would label wrongly.
- **A registered component that does not mark its own text.** When every
  text it shows is default-language text, the section is wrapped in
  `<div class="lh-default-language-text" lang="<default>">`, which has
  `display: contents`. When none of its text is default-language text, it has
  no wrapper.
- **A mixed section in a component that does not mark its own text.** Some
  of its text is translated and some is not. The section is not wrapped,
  because the wrapper would put the default language on the translated text.
  Its missing translations then carry the page language. This is the one
  case where a missing translation is not marked. The owner sees those
  fields in the editor's list of missing translations (#299). The editor
  builds the list with `editorLanguageView`, which uses
  `listTranslatableSiteFields` with the registry, so it lists every
  registered text field (tested in `registered-translations.test.ts`).
- **Image descriptions.** An `alt` is an attribute, so it cannot hold a
  `<span>`. A component marks it with `lang` on the `<img>`. `SitePhoto`
  takes a `lang` prop for this.
- **Product strings.** A page in a language that the product does not ship
  (for example `/de/`) shows the English product strings (ADR-0060). On a
  page with a language in its address, each product string that is not in
  the page language is marked with its language. `productStringMarks` finds
  these strings. It follows the order of `resolveProductStrings`, so a
  string that an installation overrides in the page language is not marked.
  This covers the skip link, the navigation label, the Blog link, the
  language switch label, the post list headings, the proof section label,
  and the labels and notes of the two forms. The blog footer and the
  not-found page are not on a language page, so they do not change. A page
  with no language in its address marks no product string, so a `single`
  site does not change.
- **Accessible names.** An `aria-label` cannot carry `lang`. When a name has
  a part in another language, the element gets `aria-labelledby` instead. It
  points at one hidden element for each part, and each one carries its own
  `lang` (`languageMarkedName`). The wordmark link uses this when the site
  name has no translation: its name is the site name, marked with the
  default language, and the rest of the "home" label, in the language of
  that label. A name with no part in another language stays an
  `aria-label`.

### 5. No language blog routes yet

Replaced by ADR-0065: each language of a `prefixed` site now has its own
blog at `/<lang>/<blog word>`, and a `prefixed` site no longer serves
`/blog`.

`/blog` and `/blog/<slug>` stay in the default language on a `prefixed` site.
Issue #302 adds the language blog routes and the per-language blog word.

### 6. The build fails if a published language page has no file

`verify-prerendered-public-pages.mjs` lists `<lang>/<slug>.html` for each
page shown in each language, with its web address in that language. The
static copy step and `npm run build` fail if one is missing. Node runs the
script without the TypeScript loader, so it holds its own copy of the slug
rule. A test checks that it lists the same pages the app prerenders.

`scripts/language-pages-static-routing.test.mjs` proves that each file in
that list is served at its address with no Worker run. It lays out
the files that `publicHtmlFiles` lists for a two-language fixture, runs
Wrangler with the `assets` settings of `wrangler.jsonc` and a stub Worker
that marks each response it makes, and fails if a language page comes back
with the mark. It also fails if `run_worker_first` is set.

This adds a row to the table in ADR-0051 section 1:

| Public path | Built file | Static file |
|---|---|---|
| `/<lang>/<slug>` (prefixed mode) | `<lang>/<slug>.html` | `<lang>/<slug>.html` |

### 7. Page views count against the page id

The page-view beacon (ADR-0055) maps an address to a page id with
`publishedContentRoutes`. On a `prefixed` site it maps `/<lang>` and
`/<lang>/<slug>` of every language to the one page id, so every language of a
page counts against that page (spec #291 section 5.10). The Visitors screen
names a page by its default-language address. `/` is the chooser. It is not
a page, so it maps to no page and sends no page view: a beacon request would
run the Worker and count nothing. Issue #305 adds the language label.

## Consequences

- A `prefixed` site serves every page in every language that shows it, as
  static files with no Worker run.
- A `single` site renders the same HTML, page data included.
  `scripts/compare-single-site-html.mjs` checks this. It builds two commits
  with `src/test-support/single-language-site-with-posts.json` as the
  published site, and compares every prerendered HTML file after it replaces
  the build id and the hashed `/_next/static/` paths. It makes two full
  builds, so it runs by hand, not in CI:
  `node apps/reference-site/scripts/compare-single-site-html.mjs <main commit> HEAD`.
  The stylesheet has new rules, so its file name (a hash of its content)
  changes, and so does the build id. That is why the script replaces them.
- Not done here: the head of each language page (`hreflang` alternates,
  canonical, Open Graph locale) and the sitemap per language are #297.
  ADR-0062 adds them.
- A known gap until #297 merges (closed by ADR-0062): the meta tags of a
  language page come from the language view, but the SEO fallback does not
  yet run inside the language. When a page name, page summary or site
  description has no translation, the title, description, Open Graph and
  Twitter tags of that page show the default-language text. A meta tag
  cannot carry `lang`, so this text is not marked. Spec #291 decision 16
  says a translated meta tag must never show default-language text. Issue
  #297 owns this rule and has these cases as acceptance checks.
- An installation that changed `foundry/page-components.tsx` or
  `foundry/site-shell.tsx` keeps its own copy on a foundation sync. Its
  header then has no language switch, and its registered sections get only
  the wrapper rule of section 4.

## Alternatives considered

- **A chooser line and photo as new site fields** — rejected for now. They
  need a schema step. The site description is the owner's own line already,
  and it is translatable. A separate ticket adds the shared photo.
- **Send a visitor to a language by the browser's language** — rejected by
  decision 3.
- **Mark every text of a registered section with the page language and say
  nothing** — rejected. A missing translation would be read with the wrong
  voice.
- **Wrap a mixed registered section in the default language** — rejected. The
  translated text inside it would carry the wrong language.
- **The language name as a product string** — rejected. A language is named
  in that language on every page, so one string per language is enough, and
  `Intl.DisplayNames` gives it for every tag.
