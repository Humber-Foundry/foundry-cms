import { afterEach, describe, expect, it, vi } from "vitest";

const cloudflare = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: cloudflare.env }),
}));

import { loadSiteTimeZone } from "./site-time-zone";
import {
  defaultSiteTimeZone,
  siteTimeZoneFrom,
} from "./site-time-zone-setting";

describe("the site time zone", () => {
  afterEach(() => {
    cloudflare.env = {};
    vi.unstubAllEnvs();
  });

  it("is the zone FOUNDRY_SITE_TIME_ZONE names, as the schedules read it", () => {
    expect(siteTimeZoneFrom({ FOUNDRY_SITE_TIME_ZONE: "Europe/London" })).toBe(
      "Europe/London",
    );
  });

  it("is America/Vancouver when the setting is not set", () => {
    expect(defaultSiteTimeZone).toBe("America/Vancouver");
    expect(siteTimeZoneFrom({})).toBe("America/Vancouver");
  });

  it("is read from the installation's environment", async () => {
    vi.stubEnv("NODE_ENV", "production");
    cloudflare.env = { FOUNDRY_SITE_TIME_ZONE: "Asia/Tokyo" };
    await expect(loadSiteTimeZone()).resolves.toBe("Asia/Tokyo");
  });

  it("is read from the process in local development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("FOUNDRY_SITE_TIME_ZONE", "Europe/Paris");
    await expect(loadSiteTimeZone()).resolves.toBe("Europe/Paris");
  });
});
