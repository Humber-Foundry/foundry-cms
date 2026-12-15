# ADR-0064: The exact preview serves each language at `<lang>/<slug>`, and the page language sits on the element around the drawn site

- **Status:** Accepted
- **Amended:** 2026-12-14 by
  [ADR-0065](ADR-0065-each-language-has-its-own-blog-at-its-blog-word.md)
  (the public site now serves each language's blog at its blog word; the
  preview keeps the blog routes below, and `LanguageAddresses.blog` and
  `LanguageAddresses.post` take the page language)
- **Date:** 2026-12-14
- **Issue:** [#301](https://github.com/Humber-Foundry/foundry-cms/issues/301)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
  (section 5.1, decision 6)
- **Amends:** [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md)
  (section 3, the preview)
- **Related:** [ADR-0029](ADR-0029-page-scoped-revision-preview.md),
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md),
  [ADR-0063](ADR-0063-settings-change-the-language-settings-in-the-draft.md)

## Context

ADR-0061 serves each page of a `prefixed` site at `/<lang>/` and
`/<lang>/<slug>`. Spec #291 section 5.1 gives the exact preview the same
addresses below the revision:
`/__foundry/preview/<workspaceId>/<revision>/<lang>/<slug>`.

ADR-0053 section 3 said that #301 moves the preview root layout down to the
`<lang>` segment, and that this layout reads the language settings of the
revision it shows. That cannot work:

- A Next.js layout gets no query string. The preview capability, the
  bookmark and the MCP preview id are in the query string. So a layout cannot
  run `loadRevisionPreview`. It cannot check the capability, and it cannot
  load an MCP draft at all.
- The segment alone does not tell the language. On a `single` site,
  `/<revision>/<x>` is a page slug. On a `prefixed` site it is a language.
  Slugs such as `about` or `faq` have the form of a language tag, so a check
  of the form is not enough.
- The language settings of the published site are not enough either. A draft
  can change them (ADR-0063).

The project orchestrator chose option A (section 3) on 2026-12-14.

## Decision

### 1. The addresses

On a revision with `prefixed` addresses:

| Preview address | Route | Draws |
|---|---|---|
| `<previewPath>` | `[revision]/page.tsx` | the language chooser |
| `<previewPath>/<lang>` | `[revision]/[slug]/page.tsx` | the home page in the language view of `<lang>` |
| `<previewPath>/<lang>/<slug>` | `[revision]/[slug]/[page]/page.tsx` | the page in the language view of `<lang>`, by its web address in that language |

`<previewPath>` is `/__foundry/preview/<workspaceId>/<revision>`. Every
route checks the capability first, with `loadRevisionPreview` (ADR-0029). It
then looks for the page only inside that revision, with the language
settings of that revision. A page that is not shown in `<lang>`, and a page
slug without a language, are not found, as on the public site.

A revision with `single` addresses keeps its preview addresses and its
HTML. Its routes take the same code path as before.

### 2. Links stay inside the preview

`buildRevisionPreviewLinks` takes the language of the page. It also gives
`languageAddresses`, the preview form of each language address. The routes
pass them to `publicLanguageContext` (`LanguageAddresses`), so these links
open the same revision's preview, with the same query:

- the language switch, at the same page in another language;
- a `page:` link, in the page language;
- a `page:` link to a page not shown in the page language, at that page in
  the default language, with `hreflang` (ADR-0061 section 3);
- the chooser's link to each language.

The blog has no language addresses yet. The Blog link opens the list on the
default-language home page of the preview, and a post card opens the post
preview at `<previewPath>/blog/<slug>`. A post is in the default language,
so on a `prefixed` revision the post preview is drawn on the default-language
view. A navigation item to a page not shown in that language is left out,
and every page link goes to the default-language page of the preview. The
post carries the default language (section 3). Issue #302, or a later
ticket, adds the language blog routes. It then adds the post preview per
language, with `<previewPath>/<lang>/<blog word>/<slug>`, through the same
`LanguageAddresses.post`.

### 3. The page language sits on the element around the drawn site (option A)

The `<html lang>` of every preview stays the default language of the
published site, from `app/%5F%5Ffoundry/layout.tsx`, as before.

Each preview page of a `prefixed` revision puts the drawn site inside
`<div class="lh-preview-language" lang="<page language>">`
(`PreviewLanguage`). The chooser and a post get the revision's default
language. The element has `display: contents`, so it adds no box and the
page keeps its layout. A screen reader reads the page in its language. A
default-language text inside it keeps its own `lang` mark (ADR-0061
section 4).

The preview's own panel (`PreviewProvenance`) stays outside the element.
On a `prefixed` revision it carries `lang="<dashboard language>"` itself
(`dashboardLanguage` in `src/dashboard-language.ts`, which the dashboard
layout also uses). Without it, a site whose default language is French would
give the English panel `<html lang="fr">`. A `single` revision's panel does
not change. This is a known limit. `<html lang>` comes from the published
site, so a one-language French site still gives its panel
`<html lang="fr">`. A one-language site keeps its preview markup (#301),
so this decision leaves that case as it is.

The Draft review screen and the page editor's Publish panel need no mark.
They are inside the dashboard, whose `<html lang>` is the dashboard language
on every site (ADR-0053).

**Known difference.** In the preview, the page language is on the element
around the drawn site. In the public file it is on `<html>`. The text and
the marks inside the drawn site are the same.

### 4. The review summary and the warning before publish

- `createContentChangeSummary` compares the stored translations of each
  language other than the default. A translation that was written, changed or
  taken out gives a line with the language:
  `About us (French) — Hero: Hero title`. A change to the default-language
  text alone gives no line in the other language.
- `translationNeeds` gives, for each page and each such language, the texts to
  write and the texts to check (`contentTranslationNeeds`). It uses
  `translationCounts`, so the counts are those of the page list and the page
  editor. It is absent when no page needs a text, so the summary of a
  one-language site does not change.
- `TranslationWarning` shows one short line per language ("French: 2 pages
  need updating"), then the pages in a closed disclosure (ADR-0046 section
  2). Each page opens in the page editor in that language. The Draft review
  screen shows it above the answer. The page editor's Publish panel shows it
  too: the owner's own publish is the most common publish. It never stops
  Approve or Publish (decision 6).

## Consequences

- A reviewer moves between the pages and the languages of one revision
  without leaving the preview.
- `<html lang>` of a French preview page is the default language. Tools that
  read only `<html lang>` see the default language there. A test checks that
  the text of a French preview page matches `:lang(fr)` in a browser, and that
  the panel matches the dashboard language and not `:lang(fr)`, also when the
  default language is French.
- `display: contents` takes the element out of the box tree. A rule in
  `public.css` that matches a direct child of `body` would no longer match
  the drawn site in the preview. No such rule exists. A browser test checks
  that the main parts of a page have the same boxes with and without the
  element.
- The post preview has no language segment yet (section 2).
- On the Draft review screen, a page in the warning opens the person's own
  draft in the page editor, not the app's draft under review. The person
  fixes a text there, or asks the app for changes.

## Alternatives considered

- **B: a proxy that copies the query string into a request header**, so the
  layout can run the same capability check as the page. Rejected. It adds new
  proxy infrastructure in front of every preview request, and OpenNext
  Cloudflare may not run a Next.js 16 Node proxy.
- **C: the layout reads the revision with the identity only**, without the
  capability check, only to choose `lang`. Rejected. It reads a revision
  without the capability check, and it cannot load an MCP draft, which needs
  the preview id from the query string.
- **Choose `lang` from the form of the segment.** Rejected. Many page slugs
  have the form of a language tag.
