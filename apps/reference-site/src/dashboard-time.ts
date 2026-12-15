/**
 * How the dashboard writes a time.
 *
 * Every owner-facing time is written in the site's time zone, the same
 * setting the schedules use (`FOUNDRY_SITE_TIME_ZONE`, read by
 * `site-time-zone.ts`). Analytics ranges and the times next to a message use
 * it too, so two parts of the CMS never label the same instant with two
 * different days.
 *
 * The server writes each time once and hands the text to the page. The
 * server and the browser each carry their own copy of the time zone database,
 * and the copies can disagree about a zone's rules (#390). The server's answer
 * wins, because the server runs the schedules. So a client component shows the
 * text it was given and does not work the same instant out again.
 *
 * This module is browser-safe: it holds no binding, secret or adapter.
 */
export const defaultSiteTimeZone = "America/Vancouver";

const momentFormats = new Map<string, Intl.DateTimeFormat>();

function momentFormat(timeZone: string): Intl.DateTimeFormat {
  let format = momentFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    momentFormats.set(timeZone, format);
  }
  return format;
}

/**
 * A stored instant, written the way a person reads it, in the given zone. An
 * unparseable value is returned unchanged rather than shown as "Invalid Date".
 */
export function formatDashboardMoment(value: string, timeZone: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return value;
  }
  // Intl separates the time from "am" or "pm" with a narrow no-break
  // space. Plain spaces are what the rest of the dashboard copy uses.
  return momentFormat(timeZone)
    .format(new Date(parsed))
    .replace(/ /gu, " ");
}
