import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageViewBeaconScript } from "@/src/page-view-beacon";

import { PageViewBeacon } from "./page-view-beacon";

describe("PageViewBeacon", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("writes the beacon script into the page once, unchanged", () => {
    vi.stubEnv("FOUNDRY_WEB_TRAFFIC_SOURCE", "");
    const html = renderToStaticMarkup(<PageViewBeacon />);

    expect(html).toBe(`<script>${pageViewBeaconScript}</script>`);
  });

  it("loads only Web Analytics when that source is selected", () => {
    vi.stubEnv("FOUNDRY_WEB_TRAFFIC_SOURCE", "cloudflare_web");
    vi.stubEnv(
      "FOUNDRY_CLOUDFLARE_WEB_ANALYTICS_BEACON_TOKEN",
      "a".repeat(32),
    );

    const html = renderToStaticMarkup(<PageViewBeacon />);

    expect(html).toContain("https://static.cloudflareinsights.com/beacon.min.js");
    expect(html).toContain('data-cf-beacon=');
    expect(html).not.toContain(pageViewBeaconScript);
    expect(html).not.toContain("/api/analytics/page-view");
  });

  it("refuses a Web Analytics build without its beacon token", () => {
    vi.stubEnv("FOUNDRY_WEB_TRAFFIC_SOURCE", "cloudflare_web");
    vi.stubEnv("FOUNDRY_CLOUDFLARE_WEB_ANALYTICS_BEACON_TOKEN", "");

    expect(() => renderToStaticMarkup(<PageViewBeacon />)).toThrow(
      "web_analytics_beacon_token_invalid",
    );
  });
});
