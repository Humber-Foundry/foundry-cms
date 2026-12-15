# ADR-0051: Public visitors are served static files; the Worker serves only the dashboard, preview, forms, MCP, the beacon and cron

- **Status:** Accepted
- **Date:** 2026-12-12
- **Amended:** 2026-12-12 by [ADR-0053](ADR-0053-language-routes-have-their-own-root-layout.md)
  (a language home page is served from `<lang>/index.html`), and 2026-12-12 by
  [ADR-0057](ADR-0057-responsive-photo-copies-are-made-at-build-time.md) (responsive photo copies are long-cached static files), and 2026-12-13 by
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)
  (a language page is served from `<lang>/<slug>.html`), and 2026-12-14 by
  [ADR-0064](ADR-0064-each-language-has-its-own-blog-at-its-blog-word.md)
  (a `prefixed` site serves each language's blog from `<lang>/<blog word>.html`
  and `<lang>/<blog word>/<slug>.html`, and has no `blog.html`)
- **Issue:** [#283](https://github.com/Humber-Foundry/foundry-cms/issues/283)
- **Spec:** [#280](https://github.com/Humber-Foundry/foundry-cms/issues/280)
- **Related:** [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md),
  [ADR-0015](ADR-0015-foundation-framework-sync-seam.md),
  [ADR-0018](ADR-0018-public-page-routes.md),
  [ADR-0047](ADR-0047-web-traffic-counted-in-the-worker.md)

## Context

Before this decision, every request to the site ran the Worker. That included
every public page view. Spec #280 measured the cost on a real Worker. A public
page used 6–12 ms of CPU (median) on a warm Worker, and 109–179 ms on the first
request to a new Worker instance. The Workers Free plan allows 10 ms of CPU for
each request.

Published content changes only through a Git commit and a full rebuild
(ADR-0004). ADR-0018 section 4 makes Next.js prerender HTML for every published
page and public post at build time. OpenNext still runs the Worker for those
pages: it does not serve prerendered HTML as a static file.

Cloudflare serves a request that matches a static asset without running the
Worker. A static asset request is free and does not count toward the daily
request limit.

## Decision

**Public visitors are served static files. The Worker serves only the
dashboard, preview, forms, MCP, the page-view beacon and cron.**

The page-view beacon is the route `/api/analytics/page-view` (ADR-0055). It is
below `/api/`, so this decision sends it to the Worker.

### 1. The static copy step

`scripts/copy-static-public-pages.mjs` runs right after
`opennextjs-cloudflare build` in every script that builds the Worker
(`cloudflare:build`, `preview`, `deploy`, `provision:deployment-baseline`, and
the installation `build:worker`). It copies each prerendered HTML file from
`.next/server/app/` into `.open-next/assets/` at its public path:

| Public path | Static file |
|---|---|
| `/` | `index.html` |
| `/<slug>` | `<slug>.html` |
| `/blog` | `blog.html` |
| `/blog/<slug>` | `blog/<slug>.html` |

On a `prefixed` site, `/blog` and `/blog/<slug>` are replaced by
`/<lang>/<blog word>` and `/<lang>/<blog word>/<slug>` (ADR-0064).

It also copies the site's not-found page (`_not-found.html`) to `404.html`.

Spec #280 calls this step "the static publish step". This record calls it the
static copy step, because a **Publication** in `CONTEXT.md` is the Git commit
and verified deployment, not this file copy.

The default `html_handling` (`auto-trailing-slash`) serves `/about` from
`about.html` and redirects `/about/` to `/about`. No setting changes in
`wrangler.jsonc`.

### 2. The build fails if a published path has no file

The step checks every file before it writes any. The build fails if a
published page, a public post or the not-found page has no HTML file. This
protects against a Next.js update that moves `.next/server/app/*.html`.

### 3. Slugs that cannot be static files

We tested Cloudflare's static file handling (Wrangler 4.114.0, default
`html_handling`):

- When `index.html` exists, `GET /index` returns a 307 redirect to `/`. So a
  page with the slug `index` cannot be reached at `/index`.
- When `404.html` exists, `GET /404` serves that file with status 200. So a
  page with the slug `404` would collide with the not-found page.
- In the same way, `GET /blog/index` returns a 307 redirect to `/blog/`. So a
  post with the slug `index` cannot be reached at `/blog/index`.
- `GET /404.html` returns a 307 redirect to `/404`. So the Worker reads the
  not-found page as `/404`.

The Site Definition schema allows these slugs today. The static copy step
fails the build with a message that names the page or post and the reason.
Reserving these slugs in the schema is a separate decision for the product
owner, tracked in issue #314.

### 4. The Worker answers unknown paths with the static not-found page

`not_found_handling: "404-page"` does not stop a Worker run when a Worker
exists (spec #280, section 4.1). So every path with no file still reaches the
Worker.

`custom-worker.ts` answers each path that is not a Worker route with the static
`404.html`, read through the `ASSETS` binding, with status 404. This happens
before OpenNext loads Next.js. The Worker routes are listed in
`src/static-public-output.ts`:

- `/dash` and every path below it;
- every path below `/api/`, `/__foundry/`, `/.well-known/` and
  `/newsletter/`.

If `404.html` is not in the static assets, the static copy step did not run.
For example, an installation's own deploy script ran `opennextjs-cloudflare
build` without it. Then the Worker sends the request to OpenNext, as it did
before this decision, so public pages still load.

MCP and its OAuth metadata are below `/api/` and `/.well-known/`. The release
marker `/.well-known/foundry-release.json` stays a Worker route, so the
publication's "Live" check (ADR-0004) still reads it.

### 5. No `run_worker_first` for public paths

With `run_worker_first`, asset requests count toward the daily request limit
and get a 429 answer after it. Public paths must never set it.

## Consequences

- A public page view runs no Worker code and uses no CPU. It does not count
  toward the 100,000 requests a day on the Free plan.
- A request for an unknown path still runs the Worker, but it does not load
  Next.js.
- A build that skips the static copy step serves public pages through the
  Worker again (section 4). `scripts/verify-worker-runtime.mjs` fails in that
  case, because `/404` is not a static file.
- The Worker no longer sees public page views. So the page-view count of
  ADR-0047 stops counting them. ADR-0055 replaces it with a same-origin
  beacon.
- The static pages are the HTML of the build. A page that changes without a
  rebuild cannot be static. Preview pages stay on the Worker.
- A site with a page or a public post that uses one of the slugs in section 3
  cannot build until that slug changes.
- Static files are sent with `cache-control: public, max-age=0,
  must-revalidate` (measured in spec #280). A publish is visible at once.
  The one exception is a responsive photo copy below `/media/copies/`. Its
  address holds the hash of the copy's own bytes, so `public/_headers` lets
  browsers keep it for a year (ADR-0057).

## Alternatives considered

- **`not_found_handling: "404-page"`** — rejected. Cloudflare still runs the
  Worker for a path with no file when a Worker exists (tested in spec #280).
- **`run_worker_first` with an allow list** — rejected. It makes public asset
  requests count toward the daily limit (section 5).
- **An OpenNext incremental cache** — rejected. The Worker still runs and loads
  Next.js for every page.
- **Serve `/index` from `index/index.html`** — rejected. Cloudflare redirects
  `/index` to `/` before it looks for that file.
