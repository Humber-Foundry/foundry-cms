// @ts-expect-error The OpenNext worker is generated before Wrangler bundles this entry.
import openNextWorker from "./.open-next/worker.js";

import {
  reconcileHumanAccessEligibility,
  stableRejectionReason,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "./foundry/site-definition";

import {
  createAccessEligibilitySynchronizer,
  HumanAccessConfigurationError,
  type HumanAccessEnvironment,
} from "./src/human-access-configuration";
import {
  createDashboardIdentityBoundary,
} from "./src/dashboard-identity-availability";
import { createD1HumanAccessStore } from "./src/d1-human-access-store";
import {
  deliverPublicFormNotificationsIfDue,
  type PublicFormNotificationEnvironment,
} from "./src/public-form-notification-runtime";
import {
  deliverNewsletterConfirmationsIfDue,
  type NewsletterConfirmationEnvironment,
} from "./src/newsletter-confirmation-runtime";
import {
  runPublicFormBackupMaintenanceIfDue,
  runPublicFormRetentionMaintenanceIfDue,
  type PublicFormPrivacyEnvironment,
} from "./src/public-form-privacy-runtime";
import {
  createProductionMcpRuntime,
  isMcpProductionRequest,
  type McpProductionEnvironment,
} from "./src/mcp-production-runtime";
import {
  runScheduledBlogPostPublications,
} from "./src/blog-post-operations-runtime";
import {
  runScheduledCampaignBulkDeliveries,
} from "./src/campaign-bulk-scheduler-runtime";
import {
  runScheduledAnalyticsProjection,
  type AnalyticsProjectionEnvironment,
} from "./src/analytics-projection-runtime";
import {
  isPageViewBeaconRequest,
  receivePageViewBeacon,
  type WebTrafficEnvironment,
} from "./src/web-traffic-collector";
import {
  servePublicWorkerRoute,
  type PublicWorkerRouteEnvironment,
} from "./src/public-worker-routes";
import {
  isWorkerRoute,
  staticNotFoundResponse,
  type StaticAssets,
} from "./src/static-public-output";

type WorkerEnvironment = McpProductionEnvironment &
  WebTrafficEnvironment &
  PublicWorkerRouteEnvironment &
  Readonly<{ ASSETS: StaticAssets }>;

type ExecutionContext = Readonly<{
  waitUntil(promise: Promise<unknown>): void;
}>;

async function reconcileHumanAccessEligibilityIfDue(
  environment: HumanAccessEnvironment,
) {
  if (environment.FOUNDRY_DB === undefined) {
    throw new HumanAccessConfigurationError();
  }
  const store = createD1HumanAccessStore(environment.FOUNDRY_DB);
  const now = new Date().toISOString();
  await reconcileHumanAccessEligibility({
    siteId: installedSiteDefinition.site.id,
    store,
    eligibilitySynchronizer:
      createAccessEligibilitySynchronizer(environment),
    now,
    mode: "scheduled",
  });
}

async function runScheduledWork(
  environment: HumanAccessEnvironment &
    PublicFormNotificationEnvironment &
    PublicFormPrivacyEnvironment &
    NewsletterConfirmationEnvironment &
    AnalyticsProjectionEnvironment,
) {
  await Promise.all([
    deliverNewsletterConfirmationsIfDue(environment).catch(() => {
      // Never log the request or the address. A failed run leaves the pending
      // requests in place, and the next run picks them up.
      console.error("scheduled_newsletter_confirmation_failed");
    }),
    reconcileHumanAccessEligibilityIfDue(environment),
    runScheduledBlogPostPublications(environment).catch(() => {
      console.error("scheduled_blog_publication_failed");
    }),
    runScheduledCampaignBulkDeliveries(environment).catch((error: unknown) => {
      // The reason is logged, not swallowed. A worker that stops because the
      // installation has not set its sender details is not a fault to chase;
      // an operator needs to read which of the two it was. Only the stable
      // reason code is logged, and it never carries a setting value.
      console.error(
        "scheduled_campaign_delivery_failed",
        JSON.stringify({
          reason: stableRejectionReason(
            error,
            "scheduled_campaign_delivery_failed",
          ),
        }),
      );
    }),
    runScheduledAnalyticsProjection(environment).catch(() => {
      // Analytics is never authoritative for an operation, so a failed
      // projection degrades reporting and nothing else.
      console.error("scheduled_analytics_projection_failed");
    }),
    (async () => {
      try {
        await runPublicFormRetentionMaintenanceIfDue(environment);
      } catch {
        console.error("public_form_privacy_maintenance_failed");
        return;
      }
      await Promise.all([
        deliverPublicFormNotificationsIfDue(environment),
        runPublicFormBackupMaintenanceIfDue(environment).catch(() => {
          console.error("public_form_backup_maintenance_failed");
        }),
      ]);
    })(),
  ]);
}

const dashboardFetch = createDashboardIdentityBoundary<
  HumanAccessEnvironment,
  ExecutionContext
>({
  next: (request, environment, context) =>
    openNextWorker.fetch(request, environment, context),
});

async function fetch(
  request: Request,
  environment: WorkerEnvironment,
  context: ExecutionContext,
) {
  if (isMcpProductionRequest(request)) {
    try {
      return await createProductionMcpRuntime(environment, context).fetch(
        request,
      );
    } catch {
      return new Response(
        JSON.stringify({ error: "mcp_service_unavailable" }),
        {
          status: 503,
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json; charset=utf-8",
            "retry-after": "30",
          },
        },
      );
    }
  }
  // A public page view is counted from the page's own beacon, before Next.js
  // loads. One anonymous point: the page, the referring host and an arrival
  // marker. No cookie is set and no address is read. See ADR-0055.
  if (isPageViewBeaconRequest(request)) {
    return receivePageViewBeacon({
      request,
      dataset: environment.FOUNDRY_INTERACTIONS,
      trafficSource: environment.FOUNDRY_WEB_TRAFFIC_SOURCE,
    });
  }
  // The public form and newsletter routes are answered here, without loading
  // Next.js (#285). Any other method or path falls through.
  const publicRouteResponse = servePublicWorkerRoute(request, environment);
  if (publicRouteResponse !== null) {
    return publicRouteResponse;
  }
  // Public pages and posts are static files that Cloudflare serves without
  // the Worker (ADR-0051). Any other path that is not a Worker route has no
  // page, so it gets the static not-found page before Next.js loads. A build
  // with no static not-found page has no static pages, so OpenNext serves it.
  if (!isWorkerRoute(new URL(request.url).pathname)) {
    const notFound = await staticNotFoundResponse(request, environment.ASSETS);
    if (notFound !== null) {
      return notFound;
    }
  }
  return dashboardFetch(request, environment, context);
}

export default {
  fetch,
  scheduled(
    _event: unknown,
    environment: HumanAccessEnvironment &
      PublicFormNotificationEnvironment &
      PublicFormPrivacyEnvironment &
      NewsletterConfirmationEnvironment &
      AnalyticsProjectionEnvironment,
    context: ExecutionContext,
  ) {
    context.waitUntil(runScheduledWork(environment));
  },
};
