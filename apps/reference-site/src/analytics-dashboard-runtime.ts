import "server-only";

import {
  createAnalyticsQueryApplication,
  createAnalyticsQueryCache,
  type AnalyticsQueryCache,
  type AnalyticsAudienceView,
  type AnalyticsCampaignsView,
  type AnalyticsContentView,
  type AnalyticsFormsView,
  type AnalyticsHealthView,
  type AnalyticsOverviewView,
  type AnalyticsRangeRequest,
  type AnalyticsTrafficView,
  type ExternalHumanIdentity,
} from "@humber-foundry/application";
import {
  pageDisplayTitle,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";

import {
  reportingPeriodDays,
  type ReportingPeriodDays,
} from "./analytics-reporting-period";
import { sampleAnalyticsDashboard } from "./analytics-sample-data";
import { createD1AnalyticsStore } from "./d1-analytics-store";
import { loadHumanAccessEnvironment } from "./human-access-environment";
import type { HumanAccessRequestContext } from "./human-access-runtime";
import { loadSiteTimeZone } from "./site-time-zone";
import { defaultSiteTimeZone } from "./site-time-zone-setting";
import { languagesDefaultFirst, siteLanguages } from "./site-languages";
import { publishedContentRoutes } from "./web-traffic-collector";
import { selectedWebTrafficSource } from "./web-traffic-source";

/**
 * `/dash` reads the aggregate projection through the application layer only.
 * No Cloudflare or provider credential reaches a rendered page, and no view
 * queries a source API directly.
 */

/**
 * The zone a reading falls back to when none is given. A dashboard read uses
 * the site's time zone (`FOUNDRY_SITE_TIME_ZONE`), which has this default.
 */
export const defaultReportingTimeZone = defaultSiteTimeZone;

export type AnalyticsDashboardErrorCode =
  | "analytics_not_authorized"
  | "analytics_not_configured";

export class AnalyticsDashboardError extends Error {
  readonly code: AnalyticsDashboardErrorCode;

  constructor(code: AnalyticsDashboardErrorCode) {
    super(`The analytics dashboard was refused: ${code}.`);
    this.name = "AnalyticsDashboardError";
    this.code = code;
  }
}

/**
 * These errors mean one of our own guards refused a payload. They must reach
 * the Next.js error boundary. Only a site that has no analytics tables yet
 * gets the empty panel. Rendering a privacy or vocabulary breach as "no data"
 * would hide the breach the guard exists to catch.
 */
const contractErrorNames: ReadonlySet<string> = new Set([
  "AnalyticsPrivacyViolationError",
  "AnalyticsVocabularyError",
  "AnalyticsComparabilityError",
  "AnalyticsProjectionError",
]);

function isContractFailure(error: unknown): boolean {
  return error instanceof Error && contractErrorNames.has(error.name);
}

function localDate(instantMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instantMs));
}

/** The reporting range that ends today and covers `days` local days. */
export function defaultReportingRange(
  now: string,
  timeZone: string = defaultReportingTimeZone,
  days: ReportingPeriodDays = reportingPeriodDays[0],
): AnalyticsRangeRequest {
  const nowMs = Date.parse(now);
  return {
    fromLocalDate: localDate(nowMs - (days - 1) * 86_400_000, timeZone),
    toLocalDate: localDate(nowMs, timeZone),
  };
}

/**
 * The query cache belongs to this module, and therefore to the Worker isolate.
 *
 * `/dash` is dynamic and builds a fresh query application on every request, so
 * a cache owned by the application would be discarded before it was read.
 * Holding it here keeps an answer for as long as ADR-0003 allows.
 *
 * One cache is enough. This app serves one site definition, and every cache
 * key already includes the site ID.
 */
const queryCache: AnalyticsQueryCache = createAnalyticsQueryCache();

export async function createAnalyticsDashboardContext(
  humanContext: HumanAccessRequestContext,
  now: () => string = () => new Date().toISOString(),
  timeZone: string = defaultReportingTimeZone,
) {
  if (humanContext.state !== "authorized") {
    throw new AnalyticsDashboardError("analytics_not_authorized");
  }
  const environment = await loadHumanAccessEnvironment();
  const database = environment.FOUNDRY_DB;
  if (database === undefined) {
    throw new AnalyticsDashboardError("analytics_not_configured");
  }
  const siteId = installedSiteDefinition.site.id;
  return createAnalyticsQueryApplication<ExternalHumanIdentity>({
    siteId,
    store: createD1AnalyticsStore(
      database,
      siteId,
      selectedWebTrafficSource(environment.FOUNDRY_WEB_TRAFFIC_SOURCE),
    ),
    reportingTimeZone: timeZone,
    trafficSource: selectedWebTrafficSource(environment.FOUNDRY_WEB_TRAFFIC_SOURCE),
    now,
    cache: queryCache,
    siteLanguageCount: installedSiteDefinition.site.languages.available.length,
    authorize: (actor, capability) =>
      humanContext.application.queries.requireCapability({
        actor,
        capability,
      }),
  });
}

export type AnalyticsDashboardData = Readonly<{
  /** How many days this reading covers. */
  periodDays: ReportingPeriodDays;
  /**
   * True only for the made-up figures a developer sees on their own machine.
   * The screen says so on every sample number. It is never true in a
   * deployed site.
   */
  sample: boolean;
  overview: AnalyticsOverviewView;
  traffic: AnalyticsTrafficView;
  content: AnalyticsContentView;
  /**
   * The page or blog post title an owner reads for one content subject id.
   * The Content section shows this in place of the internal id. A subject
   * with no known title (a removed page, a tombstoned post) is left out, and
   * the id is shown as a last resort.
   */
  contentTitles: Readonly<Record<string, string>>;
  /** The web address of each content subject, for the top pages list. */
  contentPaths: Readonly<Record<string, string>>;
  /**
   * The site languages, the default language first. The top pages list
   * shows the split by language only when there is more than one.
   */
  siteLanguages: ReadonlyArray<string>;
  forms: AnalyticsFormsView;
  audience: AnalyticsAudienceView;
  campaigns: AnalyticsCampaignsView;
  health: AnalyticsHealthView;
}>;

/** The page and blog post title for every content id the site currently has. */
function contentTitlesFor(
  definition: SiteDefinition,
): Readonly<Record<string, string>> {
  const titles: Record<string, string> = {};
  for (const page of definition.pages) {
    titles[page.id] = pageDisplayTitle(page);
  }
  for (const post of definition.blog.posts) {
    titles[post.id] = post.title;
  }
  return titles;
}

/**
 * The web address of every page and post the site currently has. It is the
 * same map the Worker counts against, read the other way round, so the screen
 * and the counter can never disagree about which address a page has. A page
 * with an address in each language is named by its first one, the
 * default-language address.
 */
function contentPathsFor(
  definition: SiteDefinition,
): Readonly<Record<string, string>> {
  const paths: Record<string, string> = {};
  for (const [path, { contentId }] of publishedContentRoutes(definition)) {
    paths[contentId] ??= path;
  }
  return paths;
}

/** The site languages, the default language first. */
function siteLanguagesFor(definition: SiteDefinition): ReadonlyArray<string> {
  return languagesDefaultFirst(siteLanguages(definition));
}

/**
 * Sample figures are for local development only.
 *
 * `next dev` has no D1 binding, so the read model cannot answer and the screen
 * would be empty on a developer's machine. A built site always reports its
 * own measurements or says a source is unavailable; it never shows these.
 */
function localDevelopmentSampleAllowed(): boolean {
  return process.env.NODE_ENV === "development";
}

/** How a caller asks for a reading of the aggregate read model. */
type AnalyticsReadOptions = Readonly<{
  now?: () => string;
  createContext?: typeof createAnalyticsDashboardContext;
  periodDays?: ReportingPeriodDays;
}>;

/**
 * Reads the aggregate read model and applies the same three rules to every
 * screen that reads it:
 *
 * - a caller who is not an authorized member gets nothing;
 * - a breach of one of our own guards is thrown on, so the error boundary
 *   shows it rather than hiding it as "no data";
 * - a read that cannot be answered gives `null` in a deployed site, and the
 *   made-up sample figures only on a developer's own machine.
 *
 * `read` runs the queries the screen needs. `fromSample` takes the same
 * shape out of the sample dashboard, so a developer sees the same screen.
 */
async function readAnalytics<Result>({
  humanContext,
  options: {
    now = () => new Date().toISOString(),
    createContext = createAnalyticsDashboardContext,
    periodDays = reportingPeriodDays[0],
  },
  failureName,
  read,
  fromSample,
}: {
  humanContext: HumanAccessRequestContext;
  options: AnalyticsReadOptions;
  /** What the server log calls this failure. */
  failureName: string;
  /** Runs the queries the screen needs. */
  read: (
    application: Awaited<ReturnType<typeof createAnalyticsDashboardContext>>,
    context: Readonly<{
      actor: ExternalHumanIdentity;
      range: AnalyticsRangeRequest;
      periodDays: ReportingPeriodDays;
    }>,
  ) => Promise<Result>;
  /** Takes the same shape out of the local development sample figures. */
  fromSample: (sample: AnalyticsDashboardData) => Result;
}): Promise<Result | null> {
  if (humanContext.state !== "authorized") return null;
  const actor = humanContext.identity;
  const observedNow = now();
  // Days are counted and figures read in the site's time zone, the same
  // zone every other owner-facing time on the dashboard is written in.
  const timeZone = await loadSiteTimeZone();
  const range = defaultReportingRange(observedNow, timeZone, periodDays);
  try {
    const application = await createContext(humanContext, now, timeZone);
    return await read(application, { actor, range, periodDays });
  } catch (error) {
    if (isContractFailure(error)) throw error;
    if (localDevelopmentSampleAllowed()) {
      return fromSample(
        sampleAnalyticsDashboard({
          now: observedNow,
          periodDays,
          timeZone,
          siteId: installedSiteDefinition.site.id,
          contentTitles: contentTitlesFor(installedSiteDefinition),
          contentPaths: contentPathsFor(installedSiteDefinition),
          siteLanguages: siteLanguagesFor(installedSiteDefinition),
        }),
      );
    }
    // A site that has no analytics tables yet still renders the rest of the
    // dashboard. The screen that asked states that the numbers cannot be
    // read, and shows no numbers.
    console.error(failureName, {
      failure: error instanceof Error ? error.name : "unknown",
    });
    return null;
  }
}

/** The headline part of the Visitors read model, on its own. */
export type AnalyticsOverviewSummary = Readonly<{
  periodDays: ReportingPeriodDays;
  /** True only for the made-up figures a developer sees on their own machine. */
  sample: boolean;
  overview: AnalyticsOverviewView;
}>;

/**
 * The headline readings only, for Overview's key numbers.
 *
 * Overview shows one figure, so it reads one view. `loadAnalyticsDashboard`
 * below runs seven queries because the Visitors screen draws all seven; doing
 * that work for a single number would slow every Overview load.
 *
 * `null` means the read model could not answer. The caller then says so and
 * shows no figure, the same rule the Visitors screen follows.
 */
export async function loadAnalyticsOverview(
  humanContext: HumanAccessRequestContext,
  options: AnalyticsReadOptions = {},
): Promise<AnalyticsOverviewSummary | null> {
  return readAnalytics<AnalyticsOverviewSummary>({
    humanContext,
    options,
    failureName: "analytics_overview_unavailable",
    read: async (application, { actor, range, periodDays }) => ({
      periodDays,
      sample: false,
      overview: await application.queries.overview({
        actor,
        range,
        comparison: "previous_period",
      }),
    }),
    fromSample: (sample) => ({
      periodDays: sample.periodDays,
      sample: true,
      overview: sample.overview,
    }),
  });
}

export async function loadAnalyticsDashboard(
  humanContext: HumanAccessRequestContext,
  options: AnalyticsReadOptions = {},
): Promise<AnalyticsDashboardData | null> {
  return readAnalytics<AnalyticsDashboardData>({
    humanContext,
    options,
    failureName: "analytics_dashboard_unavailable",
    read: async (application, { actor, range, periodDays }) => {
      const [overview, traffic, content, forms, audience, campaigns, health] =
        await Promise.all([
          application.queries.overview({
            actor,
            range,
            comparison: "previous_period",
          }),
          application.queries.traffic({ actor, range }),
          application.queries.content({ actor, range, limit: 10 }),
          application.queries.forms({ actor, range }),
          application.queries.audience({ actor, range }),
          application.queries.campaigns({ actor, range, limit: 10 }),
          application.queries.health({ actor, range }),
        ]);
      return {
        periodDays,
        sample: false,
        overview,
        traffic,
        content,
        contentTitles: contentTitlesFor(installedSiteDefinition),
        contentPaths: contentPathsFor(installedSiteDefinition),
        siteLanguages: siteLanguagesFor(installedSiteDefinition),
        forms,
        audience,
        campaigns,
        health,
      };
    },
    fromSample: (sample) => sample,
  });
}
