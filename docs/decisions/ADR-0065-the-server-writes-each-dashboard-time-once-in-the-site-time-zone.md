# ADR-0065: The server writes each dashboard time once, in the site time zone

- **Status:** Accepted
- **Date:** 2026-12-14
- **Issue:** [#390](https://github.com/Humber-Foundry/foundry-cms/issues/390)
- **Amends:** [ADR-0010](ADR-0010-messages-inbox-and-owner-notification-demotion.md)
  (section "One reporting time zone for the dashboard")
- **Related:** [ADR-0003](ADR-0003-unified-privacy-first-analytics.md),
  [ADR-0038](ADR-0038-blog-schedule-request-visibility-and-decline.md),
  [ADR-0039](ADR-0039-mcp-campaign-lifecycle-tools.md)

## Context

ADR-0010 gave the dashboard one reporting time zone. `src/dashboard-time.ts`
held it as a fixed value, `"America/Vancouver"`, and every dashboard time was
formatted in it.

The campaign list then failed to hydrate (#390). The server wrote a draft's
"last changed" time as 5:23 pm, and the browser wrote the same instant as
4:23 pm. Both used the same zone name. The difference was the time zone
database:

- Node 26 ships tzdata 2026e. In that data, America/Vancouver is UTC-7 all
  year from late 2026.
- The test browser carries older data, which still gives UTC-8 in December.

Every runtime carries its own copy of the time zone database, and an owner's
browser can carry any version. So a fixed zone name cannot make the server
and the browser write the same text. Any zone whose rules change has the same
fault.

More faults were found in the same check:

- The schedules read the site time zone from `FOUNDRY_SITE_TIME_ZONE`
  (`mcp-production-runtime.ts`), but the dashboard ignored that setting.
- The campaign screen wrote a send attempt's time as raw UTC digits. The
  publication history wrote its times as raw ISO values.
- The agent connection list wrote "5 minutes ago" during the server render
  and again during hydration, each against its own clock. Across a minute
  boundary the two texts differ.

The project orchestrator decided the rule on 2026-12-14.

## Decision

### 1. One zone: the site time zone

Every owner-facing dashboard time is written in the site time zone. That is
the setting the schedules already use, `FOUNDRY_SITE_TIME_ZONE`, with the
same default, `America/Vancouver`. There is no new setting and no schema
change.

- `src/site-time-zone-setting.ts` holds the default and the one rule that
  reads the setting. It imports nothing. The MCP runtime and the dashboard
  both use it, so they cannot read the setting in two ways.
- `src/site-time-zone.ts` loads the setting for a dashboard request.
- Dashboard analytics counts days and reads figures in the same zone, as MCP
  analytics already does.

Neither module imports `"server-only"`. The scheduled Worker must start, and
that marker stops it.

### 2. The server writes each time once, and its answer wins

When the server and the browser disagree on a zone's rules, the server's
answer wins, because the server runs the schedules.

- A server component formats a time with `formatDashboardMoment(value,
  siteTimeZone)`.
- A client component gets the text, not the instant, and shows that text. It
  does not format a time that the server already wrote. This holds both for
  the first draw and for a later read: the campaign list read and the
  campaign report in `/api/foundry-cms/campaigns`, and the history read in
  `/api/foundry-cms/publications`, carry the server's text next to the
  fields they already had (`updatedAtText`, `sendOperationUpdatedAtText`,
  `requestedAtText`, `occurredAtText`).
- A relative time, such as "created 5 minutes ago", is written by the server
  against the server's clock (`mcpConnectionRows`), for the same reason.
- A client component may format a time that it makes itself after load.

The preview provenance panel (`preview-provenance.tsx`) keeps showing the
exact stored value of a revision's creation time. It is technical detail
next to the content hash and the schema version, not an owner-facing time.

### 3. Schedule times keep their zone label

A schedule time is civil time in a named zone, shown with that zone's name.
`formatLocalScheduleTime` and the campaign screen's schedule line format the
civil digits only, so they do not depend on the time zone database. They stay
as they are. Other dashboard times have no label.

## Consequences

- No dashboard time can break hydration because of a time zone database
  difference.
- A browser test that needs the server's text for a time gets it from the
  `serverDashboardMoment` browser command. That command runs the server
  formatter in the Node process, so the expected value comes from the
  server's runtime and not from the browser's.
- A new client component that shows a stored time must get server-made text.
  A component that formats a stored instant in the browser breaks this ADR.
- #321 is a different fault. It labels UTC day buckets in a zone west of UTC,
  and that is wrong in every runtime.
