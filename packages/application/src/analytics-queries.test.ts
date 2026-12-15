import { beforeEach, describe, expect, it } from "vitest";

import { createSiteId } from "@humber-foundry/site-definition";

import {
  analyticsSchemaVersion,
  type AnalyticsSourceState,
} from "./analytics-model";
import type { StoredAnalyticsFact } from "./analytics-projection";
import {
  AnalyticsRangeError,
  createAnalyticsQueryApplication,
  createAnalyticsQueryCache,
  resolveReportingRange,
  type AnalyticsReadStore,
} from "./analytics-queries";

const siteId = createSiteId("site_reference");
const actor = { email: "owner@example.com" };
const timeZone = "America/Vancouver";

let facts: StoredAnalyticsFact[];
let sourceStates: AnalyticsSourceState[];
let authorized: string[];

function fact(
  overrides: Partial<StoredAnalyticsFact> & Pick<StoredAnalyticsFact, "metricKey">,
): StoredAnalyticsFact {
  return {
    siteId,
    schemaVersion: analyticsSchemaVersion,
    bucketStartUtc: "2026-07-01T07:00:00.000Z",
    bucketEndUtc: "2026-07-02T07:00:00.000Z",
    granularity: "day",
    subjectType: "site",
    subjectId: "site_reference",
    dimensionKey: "",
    dimensionValue: "",
    source: "cloudflare_web",
    sourceName: "cloudflare",
    sourceMetric: "pageViews",
    definitionVersion: 1,
    unit: "count",
    quality: "estimated",
    sampleInterval: 1,
    availability: "available",
    value: 100,
    unavailableReason: null,
    observedAt: "2026-07-02T08:00:00.000Z",
    completeThrough: "2026-07-02T07:00:00.000Z",
    revision: 1,
    ...overrides,
  } as StoredAnalyticsFact;
}

function sourceState(
  overrides: Partial<AnalyticsSourceState> = {},
): AnalyticsSourceState {
  return {
    source: "cloudflare_web",
    sourceName: "cloudflare",
    status: "healthy",
    lastAttemptAt: "2026-07-02T08:00:00.000Z",
    lastSuccessAt: "2026-07-02T08:00:00.000Z",
    completeThrough: "2026-07-02T07:00:00.000Z",
    nextRetryAt: null,
    errorCode: null,
    definitionVersion: 1,
    ...overrides,
  };
}

const store: AnalyticsReadStore = {
  async listFacts(query) {
    return facts.filter(
      (candidate) =>
        query.metricKeys.includes(candidate.metricKey) &&
        candidate.granularity === query.granularity &&
        Date.parse(candidate.bucketStartUtc) >= Date.parse(query.startUtc) &&
        Date.parse(candidate.bucketStartUtc) < Date.parse(query.endUtc),
    );
  },
  async listSourceStates() {
    return sourceStates;
  },
  async earliestFactInstant() {
    return "2024-07-01T00:00:00.000Z";
  },
};

function application(
  now = "2026-07-03T00:00:00.000Z",
  trafficSource?: "analytics_engine" | "cloudflare_web",
  siteLanguageCount?: number,
) {
  return createAnalyticsQueryApplication({
    siteId,
    store,
    reportingTimeZone: timeZone,
    trafficSource,
    siteLanguageCount,
    now: () => now,
    authorize: async (_actor, capability) => {
      authorized.push(capability);
    },
  });
}

const july = { fromLocalDate: "2026-07-01", toLocalDate: "2026-07-01" };

beforeEach(() => {
  facts = [];
  sourceStates = [sourceState()];
  authorized = [];
});

describe("reporting range", () => {
  it("converts one configured time zone's local days to a UTC interval", () => {
    expect(
      resolveReportingRange({
        fromLocalDate: "2026-07-01",
        toLocalDate: "2026-07-01",
        timeZone,
      }),
    ).toMatchObject({
      startUtc: "2026-07-01T07:00:00.000Z",
      endUtc: "2026-07-02T07:00:00.000Z",
    });
  });

  /**
   * The local date and clock time a UTC instant reads as in the reporting
   * zone. The tests below compare against this rather than against a
   * hard-coded UTC instant, because the offset for a given date comes from the
   * runtime's IANA database. Asserting a fixed offset would test that database
   * instead of this code.
   */
  function readBackInZone(instant: string) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(Date.parse(instant)));
    const part = (type: string) =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    return {
      localDate: `${part("year")}-${part("month")}-${part("day")}`,
      localTime: `${part("hour")}:${part("minute")}:${part("second")}`,
    };
  }

  /** The local dates in a year that are not 24 hours long in this zone. */
  function transitionDates(year: number): ReadonlyArray<string> {
    const dates: string[] = [];
    for (
      let instant = Date.UTC(year, 0, 2);
      instant < Date.UTC(year + 1, 0, 1);
      instant += 86_400_000
    ) {
      const localDate = new Date(instant).toISOString().slice(0, 10);
      const range = resolveReportingRange({
        fromLocalDate: localDate,
        toLocalDate: localDate,
        timeZone,
      });
      const hours =
        (Date.parse(range.endUtc) - Date.parse(range.startUtc)) / 3_600_000;
      if (hours !== 24) dates.push(localDate);
    }
    return dates;
  }

  it("starts and ends a local day at local midnight", () => {
    for (const localDate of ["2026-03-08", "2026-07-01", "2026-11-01"]) {
      const range = resolveReportingRange({
        fromLocalDate: localDate,
        toLocalDate: localDate,
        timeZone,
      });

      expect(readBackInZone(range.startUtc)).toEqual({
        localDate,
        localTime: "00:00:00",
      });
      expect(readBackInZone(range.endUtc).localTime).toBe("00:00:00");
    }
  });

  it("gives a daylight-saving day its true length of 23 or 25 hours", () => {
    const transitions = transitionDates(2026);

    // The zone has to change offset at some point in the year, or there is
    // nothing here to test.
    expect(transitions.length).toBeGreaterThan(0);
    for (const localDate of transitions) {
      const range = resolveReportingRange({
        fromLocalDate: localDate,
        toLocalDate: localDate,
        timeZone,
      });
      const hours =
        (Date.parse(range.endUtc) - Date.parse(range.startUtc)) / 3_600_000;

      expect([23, 25]).toContain(hours);
      expect(readBackInZone(range.startUtc)).toEqual({
        localDate,
        localTime: "00:00:00",
      });
    }
  });

  it("gives every other day exactly 24 hours", () => {
    const transitions = new Set(transitionDates(2026));

    for (const localDate of ["2026-01-15", "2026-07-01", "2026-09-30"]) {
      expect(transitions.has(localDate)).toBe(false);
      const range = resolveReportingRange({
        fromLocalDate: localDate,
        toLocalDate: localDate,
        timeZone,
      });

      expect(
        (Date.parse(range.endUtc) - Date.parse(range.startUtc)) / 3_600_000,
      ).toBe(24);
    }
  });

  it("refuses a range that ends before it starts", () => {
    expect(() =>
      resolveReportingRange({
        fromLocalDate: "2026-07-02",
        toLocalDate: "2026-07-01",
        timeZone,
      }),
    ).toThrow(AnalyticsRangeError);
  });

  it("refuses a malformed local date", () => {
    expect(() =>
      resolveReportingRange({
        fromLocalDate: "01-07-2026",
        toLocalDate: "2026-07-01",
        timeZone,
      }),
    ).toThrow(AnalyticsRangeError);
  });

  it("reads whole-day ranges from one stored granularity", () => {
    expect(
      resolveReportingRange({ ...july, timeZone, now: "2026-07-03T00:00:00.000Z" })
        .granularity,
    ).toBe("day");
    expect(
      resolveReportingRange({
        fromLocalDate: "2026-06-01",
        toLocalDate: "2026-07-01",
        timeZone,
        now: "2026-07-03T00:00:00.000Z",
      }).granularity,
    ).toBe("day");
  });

  it("reads an explicit intraday request from the hourly facts", () => {
    expect(
      resolveReportingRange({
        ...july,
        timeZone,
        granularity: "hour",
        now: "2026-07-03T00:00:00.000Z",
      }).granularity,
    ).toBe("hour");
  });

  it("refuses an hourly read once the hourly facts have compacted", () => {
    expect(() =>
      resolveReportingRange({
        ...july,
        timeZone,
        granularity: "hour",
        now: "2027-01-01T00:00:00.000Z",
      }),
    ).toThrow(AnalyticsRangeError);
  });
});

describe("authorization", () => {
  it("requires the analytics capability before reading", async () => {
    await application().queries.overview({ actor, range: july });

    expect(authorized).toContain("analytics.read");
  });
});

describe("every reading carries its interpretation", () => {
  it("returns source, definition, quality, observation and completeness", async () => {
    facts = [fact({ metricKey: "web.page_views" })];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });
    const reading = overview.metrics.find(
      (entry) => entry.metricKey === "web.page_views",
    );

    expect(reading).toMatchObject({
      source: "cloudflare_web",
      sourceName: "cloudflare",
      sourceMetric: "pageViews",
      definitionVersion: 1,
      quality: "estimated",
      unit: "count",
      observedAt: "2026-07-02T08:00:00.000Z",
      completeThrough: "2026-07-02T07:00:00.000Z",
      value: { state: "available", value: 100 },
    });
    // The definition explains the number in plain words, and never names the
    // system that measured it: two sources may measure one metric.
    expect(reading?.definition).toMatch(/Pages opened on the site/u);
    expect(reading?.freshness).toBe("fresh");
  });

  it("echoes the reporting zone and the exact UTC interval it read", async () => {
    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(overview.range).toMatchObject({
      timeZone,
      fromLocalDate: "2026-07-01",
      toLocalDate: "2026-07-01",
      startUtc: "2026-07-01T07:00:00.000Z",
      endUtc: "2026-07-02T07:00:00.000Z",
    });
  });

  it("marks a range whose last bucket is still accumulating", async () => {
    facts = [
      fact({
        metricKey: "web.page_views",
        completeThrough: "2026-07-01T12:00:00.000Z",
      }),
    ];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(overview.range.containsIncompleteBucket).toBe(true);
    expect(
      overview.metrics.find((entry) => entry.metricKey === "web.page_views")
        ?.freshness,
    ).toBe("in_progress");
  });
});

describe("missing measurements report an unavailable state", () => {
  it("reports an unmeasured metric as unavailable", async () => {
    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(
      overview.metrics.find((entry) => entry.metricKey === "web.page_views")
        ?.value,
    ).toEqual({ state: "unavailable", reason: "not_measured" });
  });

  it("attributes the gap to the unavailable source", async () => {
    sourceStates = [
      sourceState({ status: "unavailable", errorCode: "token_revoked" }),
    ];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(
      overview.metrics.find((entry) => entry.metricKey === "web.page_views")
        ?.value,
    ).toEqual({ state: "unavailable", reason: "source_unavailable" });
  });

  it("reports a range older than retention as outside retention", async () => {
    const overview = await application().queries.overview({
      actor,
      range: { fromLocalDate: "2023-01-01", toLocalDate: "2023-01-02" },
    });

    expect(overview.range.clampedToRetention).toBe(true);
    expect(
      overview.metrics.every(
        (entry) =>
          entry.value.state === "unavailable" &&
          entry.value.reason === "outside_retention",
      ),
    ).toBe(true);
  });

  it("keeps a provider-omitted metric unavailable in the campaign view", async () => {
    facts = [
      fact({
        metricKey: "campaign.unique_clicks_reported",
        subjectType: "campaign",
        subjectId: "campaign_1",
        granularity: "campaign",
        source: "provider",
        sourceName: "brevo",
        sourceMetric: "uniqueClicks",
        quality: "directional",
        availability: "unavailable",
        value: null,
        unavailableReason: "provider_omitted",
      }),
    ];

    const campaigns = await application().queries.campaigns({
      actor,
      range: july,
    });

    expect(
      campaigns.items[0]?.readings.find(
        (entry) => entry.metricKey === "campaign.unique_clicks_reported",
      )?.value,
    ).toEqual({ state: "unavailable", reason: "provider_omitted" });
  });
});

describe("small-cell suppression", () => {
  it("reports a subject's own small total exactly", async () => {
    facts = [
      fact({
        metricKey: "form.submissions_accepted",
        subjectType: "form",
        subjectId: "form_contact",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "accepted_submissions",
        quality: "exact",
        value: 2,
      }),
    ];

    const forms = await application().queries.forms({ actor, range: july });

    expect(forms.items[0]?.accepted.value).toEqual({
      state: "available",
      value: 2,
    });
  });

  it("suppresses a small secondary referrer row", async () => {
    facts = [
      fact({ metricKey: "web.page_views", value: 40 }),
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        value: 3,
      }),
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "news.example.org",
        value: 12,
      }),
    ];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(
      overview.referrers.map((row) => ({
        dimensionKey: row.dimensionKey,
        dimensionValue: row.dimensionValue,
        value: row.value,
      })),
    ).toEqual([
      {
        dimensionKey: "referrer_host",
        dimensionValue: "news.example.org",
        value: { state: "available", value: 12 },
      },
      {
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        value: { state: "suppressed", label: "fewer than 5" },
      },
    ]);
  });

  it("keeps the undimensioned total out of the referrer breakdown", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(overview.referrers).toEqual([]);
    expect(
      overview.metrics.find((entry) => entry.metricKey === "web.page_views")
        ?.value,
    ).toEqual({ state: "available", value: 40 });
  });
});

describe("forms", () => {
  function formFacts() {
    return [
      fact({
        metricKey: "form.submissions_accepted",
        subjectType: "form",
        subjectId: "form_contact",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "accepted_submissions",
        quality: "exact",
        value: 20,
      }),
      fact({
        metricKey: "interaction.form_impressions",
        subjectType: "form",
        subjectId: "form_contact",
        source: "analytics_engine",
        sourceName: "cloudflare",
        sourceMetric: "form_impression",
        quality: "best_effort",
        value: 200,
      }),
    ];
  }

  it("shows the exact numerator beside an estimated conversion rate", async () => {
    facts = formFacts();

    const forms = await application().queries.forms({ actor, range: july });

    expect(forms.items[0]).toMatchObject({
      subjectId: "form_contact",
      accepted: { quality: "exact", value: { state: "available", value: 20 } },
      conversionRate: {
        quality: "estimated",
        unit: "ratio",
        value: { state: "available", value: 0.1 },
      },
    });
  });

  it("names both operands of the estimated rate", async () => {
    facts = formFacts();

    const forms = await application().queries.forms({ actor, range: july });

    expect(forms.items[0]?.conversionRate).toMatchObject({
      numeratorMetricKey: "form.submissions_accepted",
      denominatorMetricKey: "interaction.form_impressions",
      denominatorQuality: "best_effort",
    });
  });

  it("leaves the rate unavailable when the denominator is missing", async () => {
    facts = [formFacts()[0]];

    const forms = await application().queries.forms({ actor, range: july });

    expect(forms.items[0]?.conversionRate.value).toEqual({
      state: "unavailable",
      reason: "not_measured",
    });
    expect(forms.items[0]?.accepted.value).toEqual({
      state: "available",
      value: 20,
    });
  });
});

describe("audience", () => {
  it("reports the latest active snapshot and adds no daily snapshots", async () => {
    facts = [
      fact({
        metricKey: "subscriber.active",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "active_subscribers",
        quality: "exact",
        value: 310,
      }),
      fact({
        metricKey: "subscriber.active",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "active_subscribers",
        quality: "exact",
        bucketStartUtc: "2026-07-02T07:00:00.000Z",
        bucketEndUtc: "2026-07-03T07:00:00.000Z",
        value: 314,
      }),
    ];

    const audience = await application().queries.audience({
      actor,
      range: { fromLocalDate: "2026-07-01", toLocalDate: "2026-07-02" },
    });

    expect(
      audience.metrics.find(
        (entry) => entry.metricKey === "subscriber.active",
      ),
    ).toMatchObject({
      aggregation: "latest",
      value: { state: "available", value: 314 },
    });
  });

  it("adds the transition counts across daily buckets", async () => {
    facts = [
      fact({
        metricKey: "subscriber.confirmed",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "confirmed_transitions",
        quality: "exact",
        value: 6,
      }),
      fact({
        metricKey: "subscriber.confirmed",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "confirmed_transitions",
        quality: "exact",
        bucketStartUtc: "2026-07-02T07:00:00.000Z",
        bucketEndUtc: "2026-07-03T07:00:00.000Z",
        value: 4,
      }),
    ];

    const audience = await application().queries.audience({
      actor,
      range: { fromLocalDate: "2026-07-01", toLocalDate: "2026-07-02" },
    });

    expect(
      audience.metrics.find(
        (entry) => entry.metricKey === "subscriber.confirmed",
      )?.value,
    ).toEqual({ state: "available", value: 10 });
  });
});

describe("campaigns", () => {
  function campaignFact(overrides: Partial<StoredAnalyticsFact>) {
    return fact({
      metricKey: "campaign.delivered",
      subjectType: "campaign",
      subjectId: "campaign_1",
      granularity: "campaign",
      source: "provider",
      sourceName: "brevo",
      sourceMetric: "delivered",
      quality: "provider_reported",
      value: 480,
      ...overrides,
    });
  }

  it("collapses reported opens below the operational outcomes", async () => {
    facts = [
      campaignFact({}),
      campaignFact({
        metricKey: "campaign.unique_opens_reported",
        sourceMetric: "uniqueOpens",
        quality: "unreliable",
        value: 210,
      }),
    ];

    const campaigns = await application().queries.campaigns({
      actor,
      range: july,
    });

    expect(
      campaigns.items[0]?.readings.map((entry) => entry.metricKey),
    ).toEqual(["campaign.delivered"]);
    expect(
      campaigns.items[0]?.collapsedEngagement.map((entry) => entry.metricKey),
    ).toEqual(["campaign.unique_opens_reported"]);
    expect(campaigns.items[0]?.collapsedEngagement[0]).toMatchObject({
      quality: "unreliable",
      prominence: "collapsed",
    });
  });

  it("keeps two providers' counts as separate marked series", async () => {
    facts = [
      campaignFact({}),
      campaignFact({
        sourceName: "postmark",
        sourceMetric: "delivered_total",
        value: 12,
      }),
    ];

    const campaigns = await application().queries.campaigns({
      actor,
      range: july,
    });
    const delivered = campaigns.items[0]?.readings.filter(
      (entry) => entry.metricKey === "campaign.delivered",
    );

    expect(delivered).toHaveLength(2);
    expect(delivered?.map((entry) => entry.value)).toEqual([
      { state: "available", value: 480 },
      { state: "available", value: 12 },
    ]);
    expect(campaigns.items[0]?.providerChanged).toBe(true);
  });
});

describe("data health", () => {
  it("reports each source's status, freshness and retry state", async () => {
    sourceStates = [
      sourceState(),
      sourceState({
        source: "provider",
        sourceName: "brevo",
        status: "delayed",
        errorCode: "provider_quota_exceeded",
        nextRetryAt: "2026-07-03T01:00:00.000Z",
        lastSuccessAt: "2026-07-01T08:00:00.000Z",
        completeThrough: "2026-07-01T07:00:00.000Z",
      }),
    ];

    const health = await application().queries.health({ actor });

    expect(health.sources).toHaveLength(2);
    expect(health.sources[1]).toMatchObject({
      source: "provider",
      sourceName: "brevo",
      status: "delayed",
      errorCode: "provider_quota_exceeded",
      nextRetryAt: "2026-07-03T01:00:00.000Z",
    });
  });

  it("returns the analytics retention windows", async () => {
    const health = await application().queries.health({ actor });

    expect(health.retention).toMatchObject({
      aggregateFactMonths: 25,
      hourlyFactDays: 90,
      cloudflareWebAnalyticsMonths: 6,
      analyticsEngineMonths: 3,
    });
  });

  it("does not give two sources one shared freshness label", async () => {
    sourceStates = [
      sourceState(),
      sourceState({
        source: "d1",
        sourceName: "foundry",
        completeThrough: "2026-07-02T23:00:00.000Z",
        lastSuccessAt: "2026-07-02T23:05:00.000Z",
      }),
    ];

    const health = await application().queries.health({ actor });

    expect(
      new Set(health.sources.map((entry) => entry.completeThrough)).size,
    ).toBe(2);
  });

  it("surfaces a disagreement between two sources of one outcome", async () => {
    facts = [
      fact({
        metricKey: "subscriber.unsubscribed",
        source: "d1",
        sourceName: "foundry",
        sourceMetric: "suppression_unsubscribed",
        quality: "exact",
        value: 9,
      }),
      fact({
        metricKey: "campaign.unsubscribed",
        subjectType: "campaign",
        subjectId: "campaign_1",
        granularity: "campaign",
        source: "provider",
        sourceName: "brevo",
        sourceMetric: "unsubscriptions",
        quality: "provider_reported",
        value: 4,
      }),
    ];

    const health = await application().queries.health({
      actor,
      range: july,
    });

    expect(health.disagreements).toEqual([
      {
        outcome: "unsubscribed",
        readings: [
          {
            metricKey: "subscriber.unsubscribed",
            source: "d1",
            sourceName: "foundry",
            quality: "exact",
            value: { state: "available", value: 9 },
          },
          {
            metricKey: "campaign.unsubscribed",
            source: "provider",
            sourceName: "brevo",
            quality: "provider_reported",
            value: { state: "available", value: 4 },
          },
        ],
      },
    ]);
  });
});

describe("content", () => {
  it("ranks published content and caps the requested page size", async () => {
    facts = [
      fact({
        metricKey: "content.page_views",
        subjectType: "content",
        subjectId: "content_home",
        value: 90,
      }),
      fact({
        metricKey: "content.page_views",
        subjectType: "content",
        subjectId: "content_about",
        value: 140,
      }),
    ];

    const content = await application().queries.content({
      actor,
      range: july,
      limit: 1_000,
    });

    expect(content.limit).toBe(100);
    expect(content.items.map((entry) => entry.subjectId)).toEqual([
      "content_about",
      "content_home",
    ]);
  });

  function pageViews(
    subjectId: string,
    value: number,
    language = "",
    source: "analytics_engine" | "cloudflare_web" = "analytics_engine",
  ): StoredAnalyticsFact {
    return fact({
      metricKey: "content.page_views",
      subjectType: "content",
      subjectId,
      source,
      sourceName: "cloudflare",
      sourceMetric: source === "analytics_engine" ? "page_view" : "pageViews",
      dimensionKey: language === "" ? "" : "language",
      dimensionValue: language,
      value,
    });
  }

  async function languagesOf(
    subjectId: string,
    trafficSource: "analytics_engine" | "cloudflare_web" = "analytics_engine",
    siteLanguageCount = 2,
  ) {
    const content = await application(
      undefined,
      trafficSource,
      siteLanguageCount,
    ).queries.content({ actor, range: july, limit: 10 });
    const item = content.items.find((entry) => entry.subjectId === subjectId);
    return {
      readings: item?.readings.map((entry) => entry.value),
      languages: item?.languages.map((row) => ({
        language: row.language,
        value: row.value,
      })),
      // A flag is given only when it is true. A missing flag stays missing.
      ...(item !== undefined && "languageSplitHidden" in item
        ? { languageSplitHidden: item.languageSplitHidden }
        : {}),
      ...(item !== undefined && "languageNotRecorded" in item
        ? { languageNotRecorded: item.languageNotRecorded }
        : {}),
    };
  }

  /** Page views of one page: the total, then each language. */
  function page(
    total: number,
    languages: Readonly<Record<string, number>>,
  ): StoredAnalyticsFact[] {
    return [
      pageViews("content_about", total),
      ...Object.entries(languages).map(([language, value]) =>
        pageViews("content_about", value, language),
      ),
    ];
  }

  it("counts every language of a page under its one page id, with the split by language (#305)", async () => {
    facts = page(50, { en: 30, fr: 20 });

    expect(await languagesOf("content_about")).toStrictEqual({
      readings: [{ state: "available", value: 50 }],
      languages: [
        { language: "en", value: { state: "available", value: 30 } },
        { language: "fr", value: { state: "available", value: 20 } },
      ],
    });
  });

  it.each([
    ["40, 1 and 1", page(42, { en: 40, es: 1, fr: 1 })],
    ["40, 4 and 4", page(48, { en: 40, es: 4, fr: 4 })],
    ["5, 5 and 4", page(14, { en: 5, es: 5, fr: 4 })],
    ["30 and 20, with 1 view not recorded", page(51, { en: 30, fr: 20 })],
  ])(
    "hides the whole split of a page with a small cell (%s), and keeps the total exact (#305)",
    async (_name, pageFacts) => {
      facts = pageFacts;
      const total = pageFacts[0].value;

      expect(await languagesOf("content_about")).toStrictEqual({
        readings: [{ state: "available", value: total }],
        languages: [],
        languageSplitHidden: true,
      });
    },
  );

  it.each([
    ["30, 20 and 0", page(50, { en: 30, es: 0, fr: 20 })],
    ["10 and 5", page(15, { en: 10, fr: 5 })],
  ])(
    "shows the split when every cell is 0 or 5 and over (%s) (#305)",
    async (_name, pageFacts) => {
      facts = pageFacts;

      const split = await languagesOf("content_about");
      expect("languageSplitHidden" in split).toBe(false);
      expect("languageNotRecorded" in split).toBe(false);
      expect(split.languages).toEqual(
        pageFacts.slice(1).map((entry) => ({
          language: entry.dimensionValue,
          value: { state: "available", value: entry.value },
        })),
      );
    },
  );

  it("says, with no number, when some views of a page have no language (#305)", async () => {
    // Points written before #305 add to the page total and to no language.
    facts = page(60, { en: 30, fr: 20 });

    const split = await languagesOf("content_about");
    expect(split.languageNotRecorded).toBe(true);
    expect("languageSplitHidden" in split).toBe(false);
    expect(split.languages).toEqual([
      { language: "en", value: { state: "available", value: 30 } },
      { language: "fr", value: { state: "available", value: 20 } },
    ]);
  });

  it("hides the split of a page with 1 view and no language, with no note (#305)", async () => {
    facts = page(1, {});

    expect(await languagesOf("content_about")).toStrictEqual({
      readings: [{ state: "available", value: 1 }],
      languages: [],
      languageSplitHidden: true,
    });
  });

  it("hides the split of a page with 4 views and no language (#305)", async () => {
    facts = page(4, {});

    expect(await languagesOf("content_about")).toStrictEqual({
      readings: [{ state: "available", value: 4 }],
      languages: [],
      languageSplitHidden: true,
    });
  });

  it("shows the split of en 30, fr 20 and 5 views with no language, with the note (#305)", async () => {
    facts = page(55, { en: 30, fr: 20 });

    expect(await languagesOf("content_about")).toStrictEqual({
      readings: [{ state: "available", value: 55 }],
      languages: [
        { language: "en", value: { state: "available", value: 30 } },
        { language: "fr", value: { state: "available", value: 20 } },
      ],
      languageNotRecorded: true,
    });
  });

  it("gives no split and no flag on a site with one language (#305)", async () => {
    facts = page(60, { en: 40 });

    expect(
      await languagesOf("content_about", "analytics_engine", 1),
    ).toStrictEqual({
      readings: [{ state: "available", value: 60 }],
      languages: [],
    });
  });

  it("gives no split and no flag when the site languages are not given (#305)", async () => {
    facts = page(60, { en: 40 });

    const content = await application(
      undefined,
      "analytics_engine",
    ).queries.content({ actor, range: july, limit: 10 });
    const item = content.items[0];
    expect(item?.languages).toEqual([]);
    expect("languageSplitHidden" in (item ?? {})).toBe(false);
    expect("languageNotRecorded" in (item ?? {})).toBe(false);
  });

  it("does not say views have no language when the page has no views (#305)", async () => {
    facts = page(0, {});

    expect(await languagesOf("content_about")).toStrictEqual({
      readings: [{ state: "available", value: 0 }],
      languages: [],
    });
  });

  it("gives a page counted by Cloudflare Web Analytics no split and no note (#305)", async () => {
    // That source never records a language.
    facts = [pageViews("content_about", 60, "", "cloudflare_web")];

    expect(await languagesOf("content_about", "cloudflare_web")).toStrictEqual({
      readings: [{ state: "available", value: 60 }],
      languages: [],
    });
  });

  it("never sums an estimate into an exact count", async () => {
    facts = [
      fact({
        metricKey: "content.page_views",
        subjectType: "content",
        subjectId: "content_home",
        value: 90,
      }),
      fact({
        metricKey: "content.page_views",
        subjectType: "content",
        subjectId: "content_home",
        sourceName: "other-cloudflare",
        sourceMetric: "pageViewsLegacy",
        value: 5,
      }),
    ];

    const content = await application().queries.content({
      actor,
      range: july,
      limit: 10,
    });

    expect(content.items[0]?.readings).toHaveLength(2);
    expect(content.items[0]?.readings.map((entry) => entry.value)).toEqual([
      { state: "available", value: 90 },
      { state: "available", value: 5 },
    ]);
  });
});

describe("unlike referrer series", () => {
  it("keeps two web sources' rows for one referrer apart", async () => {
    facts = [
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        value: 12,
      }),
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        sourceName: "other_web",
        value: 30,
      }),
    ];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(overview.referrers).toHaveLength(2);
    expect(
      new Set(overview.referrers.map((row) => row.comparabilitySignature)).size,
    ).toBe(2);
    expect(
      overview.referrers.map((row) => row.value),
    ).toEqual(
      expect.arrayContaining([
        { state: "available", value: 12 },
        { state: "available", value: 30 },
      ]),
    );
  });

  it("adds a referrer's own buckets within one measurement definition", async () => {
    facts = [
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        bucketStartUtc: "2026-07-01T07:00:00.000Z",
        value: 8,
      }),
      fact({
        metricKey: "web.page_views",
        dimensionKey: "referrer_host",
        dimensionValue: "example.com",
        bucketStartUtc: "2026-07-01T08:00:00.000Z",
        value: 5,
      }),
    ];

    const overview = await application().queries.overview({
      actor,
      range: july,
    });

    expect(overview.referrers).toHaveLength(1);
    expect(overview.referrers[0].value).toEqual({
      state: "available",
      value: 13,
    });
  });
});

describe("query caching", () => {
  it("answers a repeated question without reading the store again", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];
    let reads = 0;
    const countingStore: AnalyticsReadStore = {
      ...store,
      async listFacts(query) {
        reads += 1;
        return store.listFacts(query);
      },
    };
    const cached = createAnalyticsQueryApplication({
      siteId,
      store: countingStore,
      reportingTimeZone: timeZone,
      now: () => "2026-07-03T00:00:00.000Z",
      authorize: async (_actor, capability) => {
        authorized.push(capability);
      },
    });

    await cached.queries.overview({ actor, range: july });
    const readsAfterFirst = reads;
    await cached.queries.overview({ actor, range: july });

    expect(readsAfterFirst).toBeGreaterThan(0);
    expect(reads).toBe(readsAfterFirst);
  });

  it("keeps an answer across the applications a request handler builds", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];
    let reads = 0;
    const countingStore: AnalyticsReadStore = {
      ...store,
      async listFacts(query) {
        reads += 1;
        return store.listFacts(query);
      },
    };
    // `/dash` is dynamic, so it builds a fresh application per request. The
    // cache belongs to the process, so it has to outlive them.
    const shared = createAnalyticsQueryCache();
    const perRequest = () =>
      createAnalyticsQueryApplication({
        siteId,
        store: countingStore,
        reportingTimeZone: timeZone,
        now: () => "2026-07-03T00:00:00.000Z",
        cache: shared,
        authorize: async (_actor, capability) => {
          authorized.push(capability);
        },
      });

    await perRequest().queries.overview({ actor, range: july });
    const readsAfterFirstRequest = reads;
    await perRequest().queries.overview({ actor, range: july });

    expect(readsAfterFirstRequest).toBeGreaterThan(0);
    expect(reads).toBe(readsAfterFirstRequest);
  });

  it("gives an application its own cache when none is passed in", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];
    let reads = 0;
    const countingStore: AnalyticsReadStore = {
      ...store,
      async listFacts(query) {
        reads += 1;
        return store.listFacts(query);
      },
    };
    const perRequest = () =>
      createAnalyticsQueryApplication({
        siteId,
        store: countingStore,
        reportingTimeZone: timeZone,
        now: () => "2026-07-03T00:00:00.000Z",
        authorize: async () => undefined,
      });

    await perRequest().queries.overview({ actor, range: july });
    const readsAfterFirstRequest = reads;
    await perRequest().queries.overview({ actor, range: july });

    expect(reads).toBeGreaterThan(readsAfterFirstRequest);
  });

  it("checks the capability on every call, cached or not", async () => {
    const application_ = application();

    await application_.queries.overview({ actor, range: july });
    await application_.queries.overview({ actor, range: july });

    expect(authorized.filter((entry) => entry === "analytics.read")).toHaveLength(
      2,
    );
  });

  it("refuses a caller without the capability before reading the cache", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];
    let allow = true;
    const guarded = createAnalyticsQueryApplication({
      siteId,
      store,
      reportingTimeZone: timeZone,
      now: () => "2026-07-03T00:00:00.000Z",
      authorize: async () => {
        if (!allow) throw new Error("not_permitted");
      },
    });

    await guarded.queries.overview({ actor, range: july });
    allow = false;

    await expect(
      guarded.queries.overview({ actor, range: july }),
    ).rejects.toThrow("not_permitted");
  });

  it("does not serve one range's answer for another", async () => {
    facts = [fact({ metricKey: "web.page_views", value: 40 })];
    const application_ = application();

    const first = await application_.queries.overview({ actor, range: july });
    const second = await application_.queries.overview({
      actor,
      range: { fromLocalDate: "2026-06-01", toLocalDate: "2026-06-01" },
    });

    expect(first.range.startUtc).not.toBe(second.range.startUtc);
  });
});

describe("the daily traffic series behind the chart", () => {
  const week = { fromLocalDate: "2026-06-29", toLocalDate: "2026-07-01" };

  it("returns one entry for every stored day the range covers", async () => {
    const traffic = await application().queries.traffic({
      actor,
      range: week,
    });

    // Facts are stored in UTC day buckets, so a three-day local range gives
    // the three UTC days that start inside it.
    expect(traffic.days.map((day) => day.bucketStartUtc)).toEqual([
      "2026-06-30T00:00:00.000Z",
      "2026-07-01T00:00:00.000Z",
      "2026-07-02T00:00:00.000Z",
    ]);
  });

  it("reports the page views and arrivals measured for a day", async () => {
    facts = [
      fact({
        metricKey: "web.page_views",
        bucketStartUtc: "2026-07-01T00:00:00.000Z",
        bucketEndUtc: "2026-07-02T00:00:00.000Z",
        source: "analytics_engine",
        sourceMetric: "worker_points",
        value: 42,
      }),
      fact({
        metricKey: "web.visits",
        bucketStartUtc: "2026-07-01T00:00:00.000Z",
        bucketEndUtc: "2026-07-02T00:00:00.000Z",
        source: "analytics_engine",
        sourceMetric: "worker_points",
        value: 30,
      }),
    ];

    const traffic = await application().queries.traffic({
      actor,
      range: week,
    });
    const day = traffic.days.find(
      (entry) => entry.bucketStartUtc === "2026-07-01T00:00:00.000Z",
    );

    expect(day?.pageViews).toEqual({ state: "available", value: 42 });
    expect(day?.visits).toEqual({ state: "available", value: 30 });
  });

  it("reports an uncounted day as unavailable, never as a zero", async () => {
    const traffic = await application().queries.traffic({
      actor,
      range: week,
    });

    expect(traffic.days[0].pageViews).toEqual({
      state: "unavailable",
      reason: "not_measured",
    });
  });

  it("names a source that is not reporting, for an uncounted day", async () => {
    sourceStates = [
      sourceState({ source: "analytics_engine", status: "unavailable" }),
    ];

    const traffic = await application().queries.traffic({
      actor,
      range: week,
    });

    expect(traffic.days[0].pageViews).toEqual({
      state: "unavailable",
      reason: "source_unavailable",
    });
  });

  it("attributes a missing traffic reading to the selected source", async () => {
    sourceStates = [
      sourceState({ source: "cloudflare_web", status: "healthy" }),
      sourceState({ source: "analytics_engine", status: "unavailable" }),
    ];

    const web = await application(undefined, "cloudflare_web").queries.overview({
      actor,
      range: week,
    });
    const engine = await application(undefined, "analytics_engine").queries.overview({
      actor,
      range: week,
    });
    const pageViews = (view: typeof web) =>
      view.metrics.find((metric) => metric.metricKey === "web.page_views");

    expect(pageViews(web)).toMatchObject({
      source: "cloudflare_web",
      value: { state: "unavailable", reason: "not_measured" },
    });
    expect(pageViews(engine)).toMatchObject({
      source: "analytics_engine",
      value: { state: "unavailable", reason: "source_unavailable" },
    });
  });

  it("names the selected traffic source before any source has projected", async () => {
    sourceStates = [];

    const overview = await application(undefined, "analytics_engine").queries.overview({
      actor,
      range: week,
    });

    expect(
      overview.metrics.find((metric) => metric.metricKey === "web.page_views"),
    ).toMatchObject({
      source: "analytics_engine",
      value: { state: "unavailable", reason: "not_measured" },
    });
  });

  it("leaves out a day that has not begun", async () => {
    const traffic = await application("2026-07-01T12:00:00.000Z").queries
      .traffic({ actor, range: week });

    expect(
      traffic.days.every(
        (day) => Date.parse(day.bucketStartUtc) <= Date.parse("2026-07-01T12:00:00.000Z"),
      ),
    ).toBe(true);
  });

  it("refuses to add two unlike measurements of one day", async () => {
    facts = [
      fact({
        metricKey: "web.page_views",
        bucketStartUtc: "2026-07-01T00:00:00.000Z",
        bucketEndUtc: "2026-07-02T00:00:00.000Z",
        source: "analytics_engine",
        sourceMetric: "worker_points",
        value: 42,
      }),
      fact({
        metricKey: "web.page_views",
        bucketStartUtc: "2026-07-01T00:00:00.000Z",
        bucketEndUtc: "2026-07-02T00:00:00.000Z",
        source: "cloudflare_web",
        sourceMetric: "pageViews",
        value: 50,
      }),
    ];

    const traffic = await application().queries.traffic({
      actor,
      range: week,
    });
    const day = traffic.days.find(
      (entry) => entry.bucketStartUtc === "2026-07-01T00:00:00.000Z",
    );

    expect(day?.pageViews.state).toBe("unavailable");
  });
});
