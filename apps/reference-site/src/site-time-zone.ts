import { getCloudflareContext } from "@opennextjs/cloudflare";

import { defaultSiteTimeZone } from "./dashboard-time";

/**
 * The site's time zone: the one zone every owner-facing time is written in.
 *
 * It is the same setting the schedules use, `FOUNDRY_SITE_TIME_ZONE`, with the
 * same default (see `mcp-production-runtime.ts`). The dashboard reads it here
 * so a time on a dashboard screen and a time an app reads through MCP name
 * the same clock.
 *
 * No "server-only" marker: the scheduled Worker can reach the analytics
 * runtime, which reads this, and that marker stops the Worker from starting.
 * The module holds no secret; it reads one named setting.
 */
export function siteTimeZoneFrom(
  environment: Readonly<{ FOUNDRY_SITE_TIME_ZONE?: unknown }>,
): string {
  const value = environment.FOUNDRY_SITE_TIME_ZONE;
  return typeof value === "string" && value !== "" ? value : defaultSiteTimeZone;
}

/**
 * The site time zone of this installation. Local development has no Worker
 * environment, so it reads the process environment, as the other local
 * runtimes do.
 */
export async function loadSiteTimeZone(): Promise<string> {
  if (process.env.NODE_ENV === "development") {
    return siteTimeZoneFrom({
      FOUNDRY_SITE_TIME_ZONE: process.env.FOUNDRY_SITE_TIME_ZONE,
    });
  }
  const { env } = await getCloudflareContext({ async: true });
  return siteTimeZoneFrom(env as Readonly<{ FOUNDRY_SITE_TIME_ZONE?: unknown }>);
}
