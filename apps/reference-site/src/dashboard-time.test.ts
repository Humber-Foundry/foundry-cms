import { describe, expect, it } from "vitest";

import { defaultSiteTimeZone, formatDashboardMoment } from "./dashboard-time";

describe("dashboard moment format", () => {
  it("reads as a date and time in the time zone it is given", () => {
    expect(
      formatDashboardMoment("2026-07-21T20:00:00.000Z", "America/Vancouver"),
    ).toBe("21 Jul 2026, 1:00 pm");
    expect(
      formatDashboardMoment("2026-07-21T20:00:00.000Z", "Europe/London"),
    ).toBe("21 Jul 2026, 9:00 pm");
  });

  it("defaults to the same site time zone the schedules use", () => {
    expect(defaultSiteTimeZone).toBe("America/Vancouver");
  });

  it("shows an unreadable timestamp as it was stored", () => {
    expect(formatDashboardMoment("not-a-time", "America/Vancouver")).toBe(
      "not-a-time",
    );
  });
});
