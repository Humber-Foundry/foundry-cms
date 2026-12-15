import {
  createAnalyticsQueryApplication,
  createAnalyticsQueryCache,
  type AnalyticsQueryCache,
  type McpAnalyticsRuntime,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";

import { createD1AnalyticsStore } from "./d1-analytics-store";
import {
  HumanAccessConfigurationError,
  type HumanAccessEnvironment,
} from "./human-access-configuration";
import { selectedWebTrafficSource } from "./web-traffic-source";

/**
 * The MCP analytics view is the same bounded aggregate projection `/dash`
 * reads. The scope was already checked at the tool boundary, so the query
 * application authorizes every read here without a second capability lookup,
 * exactly as the dashboard context wires its own authorization.
 */
type McpAnalyticsActor = Readonly<{ kind: "mcp" }>;

const mcpAnalyticsActor: McpAnalyticsActor = Object.freeze({ kind: "mcp" });

/**
 * Held at module scope so answers persist between MCP requests in this isolate,
 * the same reason the dashboard holds its cache outside the per-request
 * application. Every cache key already includes the site id.
 */
const queryCache: AnalyticsQueryCache = createAnalyticsQueryCache();

export function createMcpAnalyticsRuntime({
  environment,
  reportingTimeZone,
  cache = queryCache,
  siteLanguageCount = installedSiteDefinition.site.languages.available.length,
}: {
  environment: HumanAccessEnvironment;
  reportingTimeZone: string;
  cache?: AnalyticsQueryCache;
  /**
   * How many languages the site has, the same number the Visitors screen
   * gives its query (ADR-0068). A test can set another number.
   */
  siteLanguageCount?: number;
}): McpAnalyticsRuntime {
  return {
    async read({ view, range, limit }) {
      const database = environment.FOUNDRY_DB;
      if (database === undefined) {
        throw new HumanAccessConfigurationError();
      }
      const siteId = installedSiteDefinition.site.id;
      const application = createAnalyticsQueryApplication<McpAnalyticsActor>({
        siteId,
        store: createD1AnalyticsStore(
          database,
          siteId,
          selectedWebTrafficSource(environment.FOUNDRY_WEB_TRAFFIC_SOURCE),
        ),
        reportingTimeZone,
        trafficSource: selectedWebTrafficSource(environment.FOUNDRY_WEB_TRAFFIC_SOURCE),
        cache,
        siteLanguageCount,
        authorize: async () => {},
      });
      const actor = mcpAnalyticsActor;
      const pageLimit = limit ?? undefined;
      switch (view) {
        case "overview":
          return application.queries.overview({ actor, range });
        case "content":
          return application.queries.content({ actor, range, limit: pageLimit });
        case "forms":
          return application.queries.forms({ actor, range });
        case "audience":
          return application.queries.audience({ actor, range });
        case "campaigns":
          return application.queries.campaigns({
            actor,
            range,
            limit: pageLimit,
          });
        case "health":
          return application.queries.health({ actor, range });
        default: {
          // The view is a fixed enum validated at the tool boundary. A new
          // view must add a case here rather than fall through to undefined.
          const unreachable: never = view;
          throw new Error(`unsupported_analytics_view:${String(unreachable)}`);
        }
      }
    },
  };
}
