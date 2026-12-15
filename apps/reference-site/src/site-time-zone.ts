import { getCloudflareContext } from "@opennextjs/cloudflare";

import { siteTimeZoneFrom } from "./site-time-zone-setting";

/**
 * The site time zone of this installation, for the dashboard.
 *
 * Local development has no Worker environment, so it reads the process
 * environment, as the other local runtimes do.
 *
 * No "server-only" marker: the scheduled Worker can reach modules that read
 * this, and that marker stops the Worker from starting. The module holds no
 * secret; it reads one named setting.
 */
export async function loadSiteTimeZone(): Promise<string> {
  if (process.env.NODE_ENV === "development") {
    return siteTimeZoneFrom({
      FOUNDRY_SITE_TIME_ZONE: process.env.FOUNDRY_SITE_TIME_ZONE,
    });
  }
  const { env } = await getCloudflareContext({ async: true });
  return siteTimeZoneFrom(
    env as Readonly<{ FOUNDRY_SITE_TIME_ZONE?: string }>,
  );
}
