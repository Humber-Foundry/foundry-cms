# ADR-0062: Each language page has its own head and its own sitemap entry, and a meta tag never shows default-language text

- **Status:** Accepted
- **Amended:** 2026-12-14 by
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)
  (each post is listed once per language, with its alternates; replaces
  item 3 of section 4)
- **Date:** 2026-12-13
- **Issue:** [#297](https://github.com/Humber-Foundry/foundry-cms/issues/297)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 5.2, section 5.4, decision 16)
- **Amends:** [ADR-0058](ADR-0058-publication-dates-feed-the-static-sitemap.md)
  (language entries in the sitemap),
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)
  (closes the known gap of the head of a language page)
- **Related:** [ADR-0008](ADR-0008-seo-metadata-shared-field-set.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md),
  [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md)

## Context

ADR-0061 serves each page of a `prefixed` site at `/<lang>/` and
`/<lang>/<slug>`. Before this decision, the head of such a page came from
the language view with the ADR-0008 rules:

- The canonical address was the `single` address (`/<slug>`), which is not
  served on a `prefixed` site.
- A page name or a site description with no translation fell back to the
  default-language text. So the French About page of the two-language
  fixture had the title "About — Référence Foundry". A meta tag cannot carry
  `lang`, so the English text was not marked.
- The page had no `hreflang` links and no Open Graph locale.
- The sitemap listed the `single` addresses, which a `prefixed` site does not
  serve.

Spec #291 decision 16 says a translated meta tag never shows
default-language text. The spec left open what to show when the language has
no text at all for a tag. The project orchestrator decided this on
2026-12-13 (section 2).

## Decision

### 1. The SEO fallback runs inside the language

`languageSeoView(definition, language)` in `@humber-foundry/site-definition`
is the language view with one change: each plain-text field that has no
translation in that language is blank. The ADR-0008 fallback
(`resolvePageSeo`, `resolveBlogPostSeo`) runs on it unchanged, so it finds
only text in that language:

- Title of a page below the home page: the SEO title in the language, then
  the page name in the language with the site name in the language, then
  the site name in the language.
- Title of the home page: the SEO title in the language, then the site name
  in the language (the ADR-0008 rule for the home page). Section 2 adds the
  home page name.
- Description: the SEO description in the language, then the post summary in
  the language (for a post), then the site description in the language.
- Keywords and the share image description: the translation, else none.

In the default language, `languageSeoView` is the language view itself.

### 2. A tag with no text in the language is left out, except the titles

On a page with a language in its address (`languagePageMetadata`):

- The description, the Open Graph and Twitter description,
  `og:site_name`, the keywords, `og:image:alt` and the Twitter image
  description are left out when the language has no text for them.
- The description is set to `null`, not left unset. The root layout has an
  English description, and `null` stops it from showing.
- A page always has a `<title>`: an HTML document needs one, and WCAG 2.4.2
  asks for one. On a home page, when the SEO title and the site name have
  no text in the language, the title is the home page name in the language.
  `resolvePageSeo` does not try it, because ADR-0008 gives the home page
  the site name alone, and a `single` site must not change. When the
  language has no text for the title at all, the title is the name of the
  language in that language, such as "Français". This is the same name the
  language switch and the chooser show. It is not default-language text,
  so decision 16 holds.
- `og:title` and `twitter:title` are always the same text as the title.
  Next.js 16.2.12 copies the page title into them when they are unset
  (`inheritFromMetadata` and `postProcessMetadata` in
  `next/dist/lib/metadata/resolve-metadata.js`), and page metadata cannot
  stop this. So `languagePageMetadata` sets them to the title itself. With
  no text in the language at all, all three are the language name. The
  project orchestrator accepted this on 2026-12-13: it is not
  default-language text.

### 3. Addresses and locales

- The canonical address of a page is its own address in its language:
  `/<lang>/` or `/<lang>/<slug>`.
- The `hreflang` links list every language that shows the page, in site
  order, each at the page's address in that language, plus `x-default` at
  the chooser `/`. A page hidden in a language has no link in it.
- These addresses need the site address (ADR-0008). With no site address,
  the page has no canonical, no `hreflang` links and no `og:url`.
- `og:locale` is the language tag with `_` in place of `-` (`fr-CA` is
  `fr_CA`, `fr` stays `fr`). `og:locale:alternate` lists the other
  languages of the page. Both are there with or without a site address.
- The chooser at `/` keeps the default-language site name and description,
  because its `<html lang>` is the default language. It is canonical to `/`
  and has `hreflang` links to the home page of each language, plus
  `x-default` at `/`.

### 4. The sitemap of a `prefixed` site

The static copy step (ADR-0058) writes, in this order:

1. `/`, the chooser, with the alternates and the date of the home page.
2. For each site language in site order, each page shown in it, at its
   address in that language. Each entry has the date of its page and one
   `<xhtml:link rel="alternate">` for each language that shows the page,
   plus `x-default` at `/`.
3. Each public post at `/blog/<stored slug>`, with no alternates. The blog
   has no language addresses until #302, so this is the one address that is
   served. (Replaced by ADR-0065 section 5: each post is now listed at its
   address in each language that shows it, with its alternates.)

Every address in the sitemap is a file that the static copy step writes.
`copy-static-public-pages.test.mjs` checks this on the two-language fixture.
The page list comes from `languagePages` in
`verify-prerendered-public-pages.mjs`, the same list the prerender check
uses.

### 5. A `single` site does not change

A `single` site has no language in its addresses. Its routes keep
`pageRouteMetadata`, so its head is the same. Its sitemap has the same
bytes: no `xhtml` namespace and no alternates.

## Consequences

- A French meta tag shows French text or nothing. A French page with no
  French name and no French site name has the title "Français".
- A search engine finds each language of a page through the sitemap and the
  `hreflang` links, and the chooser is the page for a visitor with no match.
- A post has no alternates until #302 adds the language blog routes. Issue
  #302 must then list each post once per language, in the same way.
- Node runs the static copy step without the TypeScript loader, so the
  sitemap does not call `languageView` or `languageAlternatePaths`. It uses
  `languagePages` and `languagePagePath` in
  `verify-prerendered-public-pages.mjs`, which hold their own copy of the
  web address rule. Two tests check that the copies agree:
  `verify-prerendered-public-pages.test.mjs` for the pages the app
  prerenders (ADR-0061 section 6), and `copy-static-public-pages.test.mjs`
  for the sitemap alternates and the `hreflang` links of each page.

## Alternatives considered

- **Leave the title out when the language has no text** — rejected. A page
  with no `<title>` is not valid HTML and fails WCAG 2.4.2.
- **Show the default-language text and accept it** — rejected by decision 16.
- **Relative `hreflang` addresses with no site address** — rejected. A search
  engine needs absolute addresses, and ADR-0008 gives no address rather than
  a wrong one.
- **A second sitemap for languages** — rejected. Issue #297 extends the one
  sitemap that ADR-0058 writes.
