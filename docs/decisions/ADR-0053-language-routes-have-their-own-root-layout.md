# ADR-0053: Each top-level route has its own root layout, so the address language sets `<html lang>`

- **Status:** Accepted
- **Amended:** 2026-12-13 by
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)
  (the language pages replace the temporary language home page of section 2);
  2026-12-14 by
  [ADR-0064](ADR-0064-the-preview-marks-the-page-language-on-the-drawn-site.md)
  (section 3: the preview keeps its root layout, and the page language sits
  on the element around the drawn site)
- **Date:** 2026-12-12
- **Issue:** [#292](https://github.com/Humber-Foundry/foundry-cms/issues/292)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291)
- **Amends:** [ADR-0018](ADR-0018-public-page-routes.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md)
- **Related:** [ADR-0052](ADR-0052-multi-language-sites-share-one-layout-and-translate-text.md)

## Context

A multi-language site (ADR-0052) must send each page with the `<html lang>`
of its language. A screen reader and a search engine read the language from
that attribute.

Before this decision, `app/layout.tsx` was the one root layout. It held
`<html lang="en">` for every route. A layout cannot read the segments of the
routes below it, so one shared root layout cannot know the language of an
address.

The public pages are static files (ADR-0051). A page that reads the request
(for example a header or a cookie) is not static. So the language must come
from the route segment, at build time.

Spec #291 chose two address modes for v1:

- `single` — today's addresses, with no language in them.
- `prefixed` — `/<lang>/`, `/<lang>/<slug>`, `/<lang>/<blog word>/<slug>`.
  `/` is a language chooser.

Next.js does not allow two different dynamic segments at one level. So
`app/[slug]` (a page) and `app/[lang]` (a language) cannot both exist.

## Decision

**There is no single root layout. Each top-level route has its own root
layout. The `app/[slug]` root layout reads its own segment and sets
`<html lang>` to the language of the address.**

### 1. The route tree

| Route | Root layout | `<html lang>` |
|---|---|---|
| `/` | `app/(home)/layout.tsx` | default language |
| `/<segment>` | `app/[slug]/layout.tsx` | the segment when it is a site language in `prefixed` mode, else the default language |
| `/blog`, `/blog/<slug>` | `app/blog/layout.tsx` | default language |
| `/dash/…` | `app/dash/layout.tsx` | `en` (the dashboard is English only in v1, decision 10) |
| `/__foundry/…` | `app/%5F%5Ffoundry/layout.tsx` | default language (section 3, ADR-0064) |
| no route matches | `app/global-not-found.tsx` | default language |

- `components/root-document.tsx` draws `<html lang>` and `<body>` once.
  Every root layout uses it. It also imports `globals.css`.
- The home page moved to the route group `app/(home)`, because a root layout
  for `/` must be in a group when `app/layout.tsx` does not exist.
- `src/site-languages.ts` holds the language settings and the rule that
  turns an address segment into a language.

### 2. One dynamic segment serves a page or a language

`app/[slug]` keeps its name. In `single` mode the segment is a page slug, as
in ADR-0018. In `prefixed` mode the segment is a language, and the route
serves that language's home page. In `prefixed` mode a page has no address
without a language.

The route `app/[slug]/[page]` for `/<lang>/<slug>` comes with issue #296.
The language blog routes come with #302. Each sits below `app/[slug]`, so it
gets the language from the same root layout.

Until #296, a language home page showed the stored default-language text of
the home page under the address language, and `/` still showed the home page.
This was a temporary page. ADR-0061 (#296) replaced it: the page shows the
language view, default-language text is marked with its own `lang`
(decision 6), and `/` is the language chooser (decision 3).

Language tags become reserved first segments, beside `__foundry`, `api`,
`blog`, `dash` and `newsletter`. Schema 1.8.0 (#293) enforces it.

### 3. The preview

**Amended by ADR-0064.** The plan below cannot work: a layout gets no query
string, so it cannot check the preview capability or load the revision.
The preview keeps its root layout and the default language of the published
site. Each preview page of a `prefixed` revision puts its language on the
element around the drawn site instead. The text below is the original
decision.

A preview must draw the same bytes as the public page (ADR-0029), so a French
preview needs `<html lang="fr">`. Spec #291 section 5.1 gives the preview the
address `/__foundry/preview/<workspaceId>/<revision>/<lang>/<slug>`.

The same rule applies: the root layout sits at the segment that holds the
language. Issue #301 moves the preview root layout from
`app/%5F%5Ffoundry/layout.tsx` down to the `<lang>` segment below
`[revision]`. That layout reads the language settings of the revision it
shows, not of the published site, because a draft can change them. The
preview is dynamic, so it reads them at request time. Until #301 the preview
has no language segment, and it uses the default language of the published
site.

### 4. The not-found page

With several root layouts, no single layout can draw the page for an address
that no route matches. Next.js 16 draws it from `app/global-not-found.tsx`.
This needs `experimental.globalNotFound` in `next.config.ts`. Each root
layout also has a `not-found.tsx` for a `notFound()` call inside it. All of
them show `components/site-not-found.tsx`, the page `app/not-found.tsx` held
before. The static copy step still writes it as `404.html` (ADR-0051).

### 5. The static files of a language home page

This amends the table in ADR-0051 section 1. Next.js writes `/<lang>` as
`<lang>.html`. The static copy step copies it to `<lang>/index.html`. So a
visitor reads `/<lang>/`, and Cloudflare redirects `/<lang>` to `/<lang>/`
(307) with no Worker run.

| Public path | Built file | Static file |
|---|---|---|
| `/<lang>/` (prefixed mode) | `<lang>.html` | `<lang>/index.html` |

The build check (ADR-0051 section 2) checks the language home pages too. It
fails the build when a language has no HTML file.

### 6. Language settings before schema 1.8.0

The Site Definition has no language settings before schema 1.8.0 (#293).
Until then every site has `{ default: "en", available: ["en"],
addressMode: "single" }`, from `singleLanguageSite` in
`src/site-languages.ts`. The build scripts hold the same value, because Node
runs them without the TypeScript loader. A test checks that the two agree.
#293 makes both read `site.languages`.

## Evidence (spike, 2026-12-12)

Built with `opennextjs-cloudflare build` and the static copy step, Next.js
16.2.12, `@opennextjs/cloudflare` 1.20.2.

- **Two languages, one build.** For this build only, the language settings
  were `{ default: "en", available: ["en", "fr"], addressMode: "prefixed" }`.
  The static copy step wrote `index.html`, `blog.html`, `en/index.html`,
  `fr/index.html` and `404.html`. `fr/index.html` holds `<html lang="fr">`.
  The others hold `<html lang="en">`.
- **No Worker run.** On a throwaway Worker with its own `workers.dev`
  address, `wrangler tail` recorded 3 events for 3 control requests (two
  unknown paths and `/de/`, all 404). It recorded none for 9 static
  requests: `GET /en/` and `GET /fr/` twice each, `GET /`, `GET /blog`,
  `GET /en` and `GET /fr` (307 to `/en/` and `/fr/`) and `HEAD /fr/`.
  `/fr/` answered 200 `text/html` with `<html lang="fr">`.
- **A one-language site is unchanged.** The HTML of `/`, `/blog` and the
  not-found page was compared with a build of the base commit. With scripts
  removed, the only differences are React's generated element ids (the
  layout tree is one level deeper) and one empty Suspense marker in the
  not-found page. No visible text, attribute, stylesheet or `lang` changed.

## Consequences

- The language of an address sets `<html lang>` on a static file.
- A one-language site renders the same visible HTML.
- A move between two root layouts is a full page load in Next.js. The
  public site uses plain links already, so a visitor sees no change.
- The app depends on an experimental Next.js flag
  (`experimental.globalNotFound`). A Next.js update can change it. The
  static copy step fails the build if the not-found page has no HTML file
  (ADR-0051 section 2), so a break is found at build time.
- A new top-level route must have its own root layout, because no layout is
  above it.
- An installation sync removes `app/layout.tsx`, `app/page.tsx` and
  `app/not-found.tsx`, and adds the new layouts. Every path is under `app/`
  or `components/`, so `isTemplatePath` already covers them. If an
  installation changed one of these files, the sync reports it as removed
  upstream but changed locally and keeps it. A kept `app/layout.tsx` would
  put one `<html>` inside another, so the installation must delete it by
  hand.

## Alternatives considered

- **Keep `app/layout.tsx` and read the language from the request** —
  rejected. Reading a header or a cookie makes the page dynamic, so it
  would not be a static file (ADR-0051).
- **Rewrite `<html lang>` in the static copy step** — rejected. The file
  would differ from what Next.js rendered, the preview would not match it,
  and the Worker fallback (ADR-0051 section 4) would serve the wrong
  language.
- **A separate `app/[lang]` route** — rejected. Next.js refuses two dynamic
  segments with different names at one level, and `app/[slug]` must stay
  for `single` mode.
- **Move every route into one route group** — rejected. It moves the whole
  dashboard and gains nothing over one root layout per top-level route.
- **Serve `/<lang>` from `<lang>.html`** — rejected. Spec #291 writes the
  address as `/<lang>/`, and `<lang>/index.html` serves that address.
