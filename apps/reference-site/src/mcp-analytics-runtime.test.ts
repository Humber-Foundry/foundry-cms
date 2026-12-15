import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createAnalyticsProjection,
  createAnalyticsQueryCache,
  type AnalyticsFactMeasurement,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";

import { createD1AnalyticsStore } from "./d1-analytics-store";
import type { D1DatabaseBinding } from "./d1-human-access-store";
import { createMcpAnalyticsRuntime } from "./mcp-analytics-runtime";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

const { database } = useMigratedTestDatabase([
  "0025_analytics_projection.sql",
  "0038_analytics_web_traffic.sql",
  "0042_analytics_language_dimension.sql",
]);

const siteId = installedSiteDefinition.site.id;

/** A whole UTC day some days before today, so it is closed and kept. */
function closedDay(): Readonly<{ localDate: string; start: string; end: string }> {
  const start = new Date(Date.now() - 3 * 86_400_000);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + 86_400_000);
  return {
    localDate: start.toISOString().slice(0, 10),
    start: start.toISOString(),
    end: end.toISOString(),
  };
}

/** Page views of one page on one day: the total, then each language. */
async function projectPage(
  subjectId: string,
  total: number,
  languages: Readonly<Record<string, number>>,
) {
  const day = closedDay();
  const measurement = (
    value: number,
    language: string,
  ): AnalyticsFactMeasurement => ({
    metricKey: "content.page_views",
    bucketStartUtc: day.start,
    bucketEndUtc: day.end,
    granularity: "day",
    subjectType: "content",
    subjectId,
    dimension:
      language === "" ? { key: "", value: "" } : { key: "language", value: language },
    unit: "count",
    quality: "estimated",
    sampleInterval: 1,
    value,
    unavailableReason: null,
  });
  const observedAt = new Date().toISOString();
  await createAnalyticsProjection({
    siteId,
    store: createD1AnalyticsStore(
      database as unknown as D1DatabaseBinding,
      siteId,
    ),
    now: () => observedAt,
  }).project({
    source: "analytics_engine",
    sourceName: "cloudflare",
    sourceMetric: "worker_points",
    definitionVersion: 1,
    revision: 1,
    observedAt,
    completeThrough: day.end,
    facts: [
      measurement(total, ""),
      ...Object.entries(languages).map(([language, value]) =>
        measurement(value, language),
      ),
    ],
  });
}

async function readContent() {
  const day = closedDay();
  const runtime = createMcpAnalyticsRuntime({
    environment: {
      FOUNDRY_DB: database,
      FOUNDRY_WEB_TRAFFIC_SOURCE: "analytics_engine",
    } as unknown as Parameters<
      typeof createMcpAnalyticsRuntime
    >[0]["environment"],
    reportingTimeZone: "UTC",
    cache: createAnalyticsQueryCache(),
  });
  return (await runtime.read({
    principal: {
      connectionId: "connection_test",
      actorId: "actor_test",
      clientId: "client_test",
      siteId,
      scopes: ["analytics.read"],
    },
    view: "content",
    range: { fromLocalDate: day.localDate, toLocalDate: day.localDate },
    limit: 10,
  })) as {
    items: ReadonlyArray<{
      subjectId: string;
      readings: ReadonlyArray<{ value: unknown }>;
      languages: ReadonlyArray<{ language: string; value: unknown }>;
      languageSplitHidden: boolean;
      languageNotRecorded: boolean;
    }>;
  };
}

describe("the MCP analytics content view (#305)", () => {
  it("gives the split by language of a page when every cell is 0 or 5 and over", async () => {
    await projectPage("page_about", 15, { en: 10, fr: 5 });

    const item = (await readContent()).items.find(
      (entry) => entry.subjectId === "page_about",
    );
    expect(item?.readings.map((reading) => reading.value)).toEqual([
      { state: "available", value: 15 },
    ]);
    expect(item?.languages.map(({ language, value }) => ({ language, value }))).toEqual([
      { language: "en", value: { state: "available", value: 10 } },
      { language: "fr", value: { state: "available", value: 5 } },
    ]);
    expect(item?.languageSplitHidden).toBe(false);
  });

  it("gives no language rows, and says the split is hidden, for a page with a small cell", async () => {
    await projectPage("page_about", 14, { en: 5, es: 5, fr: 4 });

    const item = (await readContent()).items.find(
      (entry) => entry.subjectId === "page_about",
    );
    expect(item?.readings.map((reading) => reading.value)).toEqual([
      { state: "available", value: 14 },
    ]);
    expect(item?.languages).toEqual([]);
    expect(item?.languageSplitHidden).toBe(true);
    expect(JSON.stringify(item)).not.toContain('"es"');
  });
});
