# ADR-0058: Publication dates feed the static sitemap

- **Status:** Accepted
- **Amended:** 2026-12-13 by
  [ADR-0062](ADR-0062-language-pages-have-their-own-head-and-sitemap-entries.md)
  (a `prefixed` site lists each page once per language, with alternates)
- **Date:** 2026-12-13
- **Issue:** [#279](https://github.com/Humber-Foundry/foundry-cms/issues/279)
- **Related:** [ADR-0004](ADR-0004-draft-preview-publish-pipeline.md),
  [ADR-0018](ADR-0018-public-page-routes.md),
  [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md)

## Context

The published Site Definition has no last-change date for a page. A blog post
has a revision number but no date. The dates live in D1 revision records.
The static build cannot query D1 to discover them. The product owner chose a
separate publication artifact on 2026-12-13 so the Site Definition schema
stays at 1.7.0.

## Decision

New publications use artifact serialization v4 and write
`foundry/published-dates.json` in the same signed Git commit as
`foundry/published-site.json`. The dates file is part of the publication
artifact hash. A retained v3 approval keeps its original artifact set so an
in-flight publication or retry can finish. The dates file has this format:

```json
{"pages":{"page_home":"2026-12-13"},"posts":{"00000000-0000-4000-8000-000000000001":"2026-12-12"},"version":1}
```

The keys are stable page and post IDs. Values are UTC calendar dates in
`YYYY-MM-DD` format. A key is omitted when its true date is unknown; the file
never uses `null` or a stand-in date. It lists no unpublished or archived post.
A changed page gets the `createdAt`
date of the last D1 content revision that changed that page, up to the
approved revision. A changed post gets the selected blog post revision's
`created_at` date in D1. An unchanged item keeps its date from
the previous published dates file. When the base commit has no dates file,
the first publication starts page dates from the last D1 revision that changed
each page, and post dates from their selected D1 revisions. Workspace revision
0 is a copy of published content, so its `createdAt` is never used as a page's
last-change date. When no true date is available, that item has no key until
a later change supplies one.

The existing static copy step reads the dates file and writes `sitemap.xml`
and `robots.txt` into `.open-next/assets`. The sitemap contains the canonical
URL of every published page and public post. Each entry with a known date has
`<lastmod>`; an entry with an unknown date omits it. It uses the fixed `/blog`
address while the product
has no custom blog address setting. It does not add language entries before
the language schema and static routes exist. ADR-0062 adds them: a
`prefixed` site lists each page once per language, with alternates.
`robots.txt` disallows `/dash`, `/api` and `/__foundry` and points to the
sitemap.

An older installation can build without the dates file. The build logs one
plain warning and omits `<lastmod>` from every entry. A malformed present
file, or an invalid date that is present, fails the build. When the
canonical origin is empty, the sitemap has no URLs, matching the existing
canonical metadata rule; `robots.txt` still points to `/sitemap.xml`.

## Consequences

Every publication rebuild updates both files as static assets. Requests for
them run no Worker code. The Site Definition schema does not change.
