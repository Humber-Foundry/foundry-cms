# ADR-0068: Page views carry the language of the published address

- **Status:** Accepted
- **Date:** 2026-12-15
- **Amends:** [ADR-0055](ADR-0055-page-views-counted-by-a-same-origin-beacon.md)
  section 3
- **Issue:** [#305](https://github.com/Humber-Foundry/foundry-cms/issues/305)
- **Spec:** [#291](https://github.com/Humber-Foundry/foundry-cms/issues/291),
  section 5.10
- **Related:** [ADR-0026](ADR-0026-analytics-and-media-occurrences-per-page.md),
  [ADR-0061](ADR-0061-prefixed-language-pages-and-the-language-chooser.md)

## Context

A page of a multi-language site has one page id in every language
(ADR-0052). `publishedContentRoutes` already maps each language address of a
page, such as `/en/about` and `/fr/a-propos`, to that one id (#296). So a
French view and an English view of a page count under one page id.

The owner also wants to see how many views each language had. The page-view
point of ADR-0055 has four labels, and none of them is the language.

## Decision

**The page-view point gets a fifth label: the site language of the published
address. The Visitors screen shows one row per page, with the split by
language under it.**

### 1. Where the language comes from

The language comes from the Worker's own table of published addresses. Each
address in `publishedContentRoutes` now gives the page or post id and the
language of the address. `/fr/a-propos` gives `fr`. On a site without
language prefixes, every address is in the default language.

The beacon script and its body do not change. The browser sends no new
value. The route does not read the `Accept-Language` header or any other
header. So the label names the language of the page, not the language of the
reader.

### 2. The stored point

The point now has five labels and two numbers:

- blob1: the event kind, `page_view`;
- blob2: the published page or post id, or an empty label;
- blob3 and blob4: the referrer, as in ADR-0055;
- blob5: the site language of the address, or an empty label for a path the
  site does not own;
- double1: 1, the page view;
- double2: the arrival marker.

The point still has no index, no identifier, no cookie value and no network
address.

### 3. The facts

The rollup groups by blob5 as well. The projector writes, for each page and
bucket, the page total as before (a `content.page_views` fact with no
dimension), and one `content.page_views` fact for each language with the new
`language` dimension. Migration 0042 adds `language` to
`analytics_dimension_keys`. The read model accepts a `language` value only in
the shape of a language tag. The projector writes a language fact only for a
language the installed Site Definition lists.

A point with an empty blob5 adds to the page total and to no language fact.
This is true for a point written before this change: Analytics Engine reads a
blob the point never had as an empty label. The site total and the referrer
rows do not get a language split.

### 4. Small-cell suppression on the split

Each language cell below five shows "fewer than 5", as for the other
breakdown rows. The page total stays exact.

The split adds up to the page total. So when exactly one cell is hidden, a
reader could take the shown cells from the total and get the hidden cell
back. `presentSplitCells` therefore also hides the smallest other cell. With
two languages, one small cell hides both. With three or more, one more cell
is hidden. When two or more cells are already hidden, nothing more is hidden.
The query applies this, so the Visitors screen and the MCP analytics view
show the same cells. The rows come in language tag order, not by size, so
their order says nothing about a hidden cell.

### 5. Views with no language

When the language rows of a page add up to less than its total, the query
sets `languageNotRecorded`. The screen then says "Language not recorded for
some views." The note has no number, because the difference can itself be a
small count.

### 6. The screen

The top pages list keeps one row per page and per measurement series. Under
the page name it lists each language by its English name, the default
language first, with its value. The split shows only on a site with more than
one language.

## Consequences

- A site with two languages sees how many views each language of a page had.
- A page with few views in one language shows no split for that page, because
  both cells are hidden.
- Each day bucket and each hour bucket can now have one more fact for each
  language of each page. A site with two languages stores at most two more
  facts for each page and bucket.
- A range that starts before this change shows the note for pages with older
  views. The note goes away once the range holds only new points.
- The Cloudflare Web Analytics source has no language label, so its rows show
  no split.
- The referrer rows can still be worked out from the site total in the same
  way. That is a separate issue and is not changed here.

## Alternatives considered

- **Send the language in the beacon body.** Rejected: the Worker already
  knows the language from the address. A value from the browser could be
  forged and would need its own check.
- **Read the browser's language.** Rejected: it describes the reader, not the
  page, and ADR-0055 reads no header other than the two it names.
- **Hide only the small cells, as for referrers.** Rejected: with two
  languages, the hidden cell is the total minus the shown cell.
- **Show the views with no language as a row with a number.** Rejected: the
  number can be small, and it is the total minus the other rows.
