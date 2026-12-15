/**
 * The site time zone setting: the one zone every owner-facing time is written
 * in, and the zone the schedules run in.
 *
 * The setting is `FOUNDRY_SITE_TIME_ZONE`. When it is not set, the zone is
 * America/Vancouver. The dashboard (`site-time-zone.ts`) and the MCP runtime
 * (`mcp-production-runtime.ts`) both read it here, so they cannot read it in
 * two different ways (ADR-0066).
 *
 * This module is pure and browser-safe. It imports nothing, so any runtime,
 * the scheduled Worker too, can use it.
 */
export const defaultSiteTimeZone = "America/Vancouver";

export function siteTimeZoneFrom(
  environment: Readonly<{ FOUNDRY_SITE_TIME_ZONE?: string }>,
): string {
  return environment.FOUNDRY_SITE_TIME_ZONE ?? defaultSiteTimeZone;
}
