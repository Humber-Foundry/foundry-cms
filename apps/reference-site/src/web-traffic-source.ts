/** The installation's one source for public page-view traffic. */
export type WebTrafficSource = "analytics_engine" | "cloudflare_web";

/** An unset setting preserves the same-origin beacon default. */
export function selectedWebTrafficSource(
  setting: string | undefined,
): WebTrafficSource {
  if (setting === undefined || setting === "" || setting === "analytics_engine") {
    return "analytics_engine";
  }
  if (setting === "cloudflare_web") return "cloudflare_web";
  throw new TypeError("web_traffic_source_invalid");
}

/** The public beacon token is installation-specific and must be set at build time. */
export function validatedWebAnalyticsBeaconToken(
  token: string | undefined,
): string {
  if (token === undefined || !/^[a-f0-9]{32}$/iu.test(token)) {
    throw new TypeError("web_analytics_beacon_token_invalid");
  }
  return token;
}
