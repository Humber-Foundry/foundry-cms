# ADR-0055: Page views are counted by a same-origin beacon

- **Status:** Accepted, amended 2026-12-15
- **Date:** 2026-12-12
- **Replaces:** [ADR-0047](ADR-0047-web-traffic-counted-in-the-worker.md)
- **Amends:** [ADR-0003](ADR-0003-unified-privacy-first-analytics.md)
- **Issue:** [#286](https://github.com/Humber-Foundry/foundry-cms/issues/286)
- **Spec:** [#280](https://github.com/Humber-Foundry/foundry-cms/issues/280),
  section 4.3, option A
- **Related:** [ADR-0051](ADR-0051-public-visitors-are-served-static-files.md)

## Context

ADR-0047 counted a page view in the Worker request path. The Worker wrote one
Workers Analytics Engine point for each public HTML page it served.

ADR-0051 makes public pages static files. Cloudflare serves a static file
without running the Worker. So the Worker no longer sees a public page view,
and the ADR-0047 count stays at zero.

Spec #280 section 4.3 compared three ways to count page views again:

- **A.** A first-party beacon. A small script on each page sends
  `navigator.sendBeacon` to a same-origin route. The Worker answers it before
  OpenNext and writes the same point as ADR-0047.
- **B.** The Cloudflare Web Analytics beacon. This is a third-party script.
- **C.** Zone HTTP analytics by path. This needs a custom domain on a
  Cloudflare zone.

The product owner approved option A as the default and option B as a setting.

## Decision

**A public page view is counted by a same-origin beacon. The stored point is
the same as in ADR-0047.**

### 1. The script

Each public page carries one small inline script
(`src/page-view-beacon.ts`, rendered by `components/page-view-beacon.tsx`).
Only the four public page routes render it: the home page, a page, the post
list and a post. Preview, the dashboard and the not-found page do not, so they
are never counted.

The script runs once when the page loads. It sends one `navigator.sendBeacon`
request to `/api/analytics/page-view`. The body holds two values:

- `path`: the page path, from `location.pathname`;
- `referrerHost`: the host of `document.referrer`, or an empty string.

The referring path and query string never leave the browser. The script reads
no cookie, sets no cookie and stores nothing in the browser.

The script is inline. It needs no extra request and no file outside
`/_next/`. Every failure is caught. A browser with no beacon, a blocked beacon
or a failed route does not change the page.

### 2. The route

`custom-worker.ts` answers `/api/analytics/page-view` before it loads
Next.js, in the same way as MCP. `receivePageViewBeacon` in
`src/web-traffic-collector.ts` does the work:

- A method other than POST gets 405.
- Every other request gets 204 with no body and `cache-control: no-store`. A
  refused beacon gets the same answer as a counted one.
- A beacon from another site is not counted. The browser says so with
  `Sec-Fetch-Site` other than `same-origin`, or with an `Origin` that is not
  this site.
- A body longer than 512 characters is not read to its end and not counted.
- A body that is not `{ path, referrerHost }` with two strings is not counted.
- A dashboard path, an API path and a path with a part that starts with `_`
  are not counted (`isPublicPagePath`, unchanged from ADR-0047).

### 3. The stored point

> **Amended 2026-12-15 by
> [ADR-0068](ADR-0068-page-views-carry-the-language-of-the-published-address.md)
> (#305).** The point has a fifth label, blob5: the site language of the
> published address. The Worker takes it from its own table of addresses, not
> from the beacon. The beacon body does not change.

The point has the same fields as in ADR-0047: four labels and two numbers.

- blob1: the event kind, `page_view`;
- blob2: the published page or post id, or an empty label for a path the site
  does not own;
- blob3 and blob4: the referrer, reduced to a bare host or to a channel word
  by `normalizeReferrer`;
- double1: 1, the page view;
- double2: the arrival marker, 1 when the referring host is not this site.

The rollup, the projector, the metric registry and the Visitors screen do not
change.

The route reads only the beacon body and the two headers above. The reader's
network address, the browser name, the cookies and every other header are
never read, and never reach any store. No identifier is created.

### 4. Arrivals

ADR-0047 decided an arrival from two signals: the referring host, and the
browser's `Sec-Fetch-Site` header on the page request. A static page has no
Worker run, so only the first signal is left. The beacon request's own
`Sec-Fetch-Site` is always `same-origin`, so it says nothing about how the
reader reached the page.

A view is an arrival when the referring host is not the host the beacon was
sent to. A browser that sends no referrer is counted as an arrival, as in
ADR-0047.

## Consequences

- An installation can select Cloudflare Web Analytics instead. Its public
  pages then load the Cloudflare beacon script, and the same-origin script is
  absent. The Worker refuses any same-origin page-view beacons that still
  arrive, and its projector does not read their traffic points. Dashboard and
  MCP traffic reads select only Web Analytics facts, even if older same-origin
  facts remain in D1. The default stays the same-origin beacon.
- Web Analytics is a third-party script. A visitor who blocks that host,
  scripts, or JavaScript is missed. Cloudflare bot filtering can also exclude
  views. Its recent data is unsampled for seven days, then sampled. The
  same-origin source can miss a blocked beacon, a visitor without JavaScript,
  and a page restored from the browser's back-forward cache. Both sources
  give estimates, not a count of people.

- Page views from static pages are counted again, and the Visitors screen
  shows them.
- A reader who blocks scripts, blocks the beacon or has no JavaScript is not
  counted. A machine that reads pages without running scripts is not counted
  either. Reports can show fewer views than ADR-0047 did. The readings stay
  labelled as an estimate.
- A page the browser restores from its back-forward cache does not run the
  script again, so it is not counted. ADR-0047 did not count it either.
- Each page view is one Worker request. It counts toward the 100,000 requests
  a day on the Workers Free plan, and toward the 100,000 Analytics Engine
  points a day. If the daily request limit is reached, only the beacon fails.
  The static page still loads.
- The route does not load Next.js, so it stays cheap on a new Worker
  instance. Issue #286 measured it on a test Worker with `wrangler tail`: the
  first beacon after each of three new deploys used 0, 2 and 1 ms of CPU, and
  24 beacons used at most 2 ms. The Workers Free plan allows 10 ms.
- Analytics Engine samples points and stores a weight with each one. The
  projector sums the weights, so a total is right but a split by page can be
  off by one or two at small counts. The readings stay labelled as an
  estimate.
- Anyone can send a beacon by hand. A forged beacon can raise a count, as a
  request by hand could raise the ADR-0047 count. It cannot add a new label
  value: blob2 is a published id or empty, and the referrer passes the read
  model's own rules.
- In `next dev`, the Worker entry does not run, so the beacon gets 404. The
  page is not affected.
- `withWebTrafficCounting` and `recordWebTraffic` are removed. Page responses
  are no longer counted.

## Alternatives considered

- **Keep ADR-0047.** Rejected: the Worker no longer sees public page views
  (ADR-0051).
- **Cloudflare Web Analytics (option B) as the default.** Rejected as the
  default: it is a third-party script that is blocked more often, its data is
  sampled after seven days, and Free-plan access to its data is not confirmed.
  It stays available as a setting (ADR-0003, issue #288).
- **Zone HTTP analytics by path (option C).** Rejected: it needs a custom
  domain on a Cloudflare zone, and per-path data on a Free zone is not
  confirmed.
- **A script file such as `/page-view.js`.** Rejected: it adds a request on
  every page, and the public bundle check reads every page script from
  `/_next/`.
- **Send the full referring address and reduce it in the Worker.** Rejected:
  the Worker needs only the host. Sending less keeps the path and query string
  of the referring page in the browser.
- **A cookie or a hashed visitor identifier.** Rejected, as in ADR-0047: it
  would make the facts describe a person, which ADR-0003 forbids.
