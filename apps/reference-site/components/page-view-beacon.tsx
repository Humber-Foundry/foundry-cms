import { pageViewBeaconScript } from "@/src/page-view-beacon";
import {
  selectedWebTrafficSource,
  validatedWebAnalyticsBeaconToken,
} from "@/src/web-traffic-source";

/**
 * The inline page-view beacon script for one public page. See ADR-0055.
 *
 * Only the public page routes render it. Preview, the dashboard and the
 * not-found page do not, so they are never counted.
 */
export function PageViewBeacon() {
  if (selectedWebTrafficSource(process.env.FOUNDRY_WEB_TRAFFIC_SOURCE) === "cloudflare_web") {
    const token = validatedWebAnalyticsBeaconToken(
      process.env.FOUNDRY_CLOUDFLARE_WEB_ANALYTICS_BEACON_TOKEN,
    );
    return (
      <script
        type="module"
        src="https://static.cloudflareinsights.com/beacon.min.js"
        data-cf-beacon={JSON.stringify({ token })}
      />
    );
  }
  return <script dangerouslySetInnerHTML={{ __html: pageViewBeaconScript }} />;
}
