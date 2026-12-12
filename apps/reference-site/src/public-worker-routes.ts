import type { HumanAccessEnvironment } from "./human-access-configuration";
import {
  newsletterConfirmAction,
  newsletterConfirmPage,
} from "./newsletter-confirm-page";
import {
  newsletterSignupResponse,
  newsletterSignupStatusResponse,
  type NewsletterSignupEndpointDependencies,
} from "./newsletter-signup-endpoint";
import {
  newsletterSignupApplicationFromBindings,
  type NewsletterSignupRuntimeEnvironment,
} from "./newsletter-signup-runtime";
import {
  newsletterUnsubscribeAction,
  newsletterUnsubscribePage,
  type NewsletterUnsubscribePageDependencies,
} from "./newsletter-unsubscribe-page";
import {
  publicFormStatusResponse,
  publicFormSubmissionResponse,
  type PublicFormEndpointDependencies,
} from "./public-form-endpoint";
import {
  acceptPublicFormSubmissionFromBindings,
  publicFormStatusFromBindings,
  type PublicFormEnvironment,
} from "./public-form-intake";
import { subscriberLedgerIntegrationApplicationFromBindings } from "./subscriber-ledger-integration";

/**
 * The public form and newsletter routes the Worker entry answers before
 * OpenNext, so none of them loads Next.js (#285). On a new Worker instance, a
 * route through Next.js used 109–179 ms of CPU (spec #280, section 3.3). The
 * Workers Free plan allows 10 ms.
 *
 * Each route runs the same code as its Next.js route file. Only the way the
 * Cloudflare bindings are read differs: here they are the Worker's own `env`.
 *
 * Only `GET` and `POST` on the exact path are answered here. Every other method
 * and every other spelling of the path (a trailing slash, for example) goes on
 * to OpenNext, which answers it as it always did.
 */

export type PublicWorkerRouteEnvironment = PublicFormEnvironment &
  NewsletterSignupRuntimeEnvironment &
  HumanAccessEnvironment;

type Route = (
  request: Request,
  environment: PublicWorkerRouteEnvironment,
) => Promise<Response> | Response;

const formSubmissionsPath = /^\/api\/forms\/([^/]+)\/submissions$/u;
/** The name the log line gives the form route, in Next.js route syntax. */
const formSubmissionsRouteName = "/api/forms/[formId]/submissions";

function formIdFrom(pathname: string): string | null {
  const encoded = formSubmissionsPath.exec(pathname)?.[1];
  if (encoded === undefined) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function formDependencies(
  environment: PublicWorkerRouteEnvironment,
): PublicFormEndpointDependencies {
  return {
    async readStatus(formId) {
      return publicFormStatusFromBindings(environment, formId);
    },
    accept: (command) => acceptPublicFormSubmissionFromBindings(environment, command),
  };
}

function signupDependencies(
  environment: PublicWorkerRouteEnvironment,
): NewsletterSignupEndpointDependencies {
  return {
    async loadEnvironment() {
      return environment;
    },
    async loadApplication() {
      return newsletterSignupApplicationFromBindings(environment);
    },
  };
}

function unsubscribeDependencies(
  environment: PublicWorkerRouteEnvironment,
): NewsletterUnsubscribePageDependencies {
  return {
    async loadEnvironment() {
      return environment;
    },
    async loadApplication() {
      return subscriberLedgerIntegrationApplicationFromBindings(environment);
    },
  };
}

const fixedRoutes: ReadonlyMap<string, Readonly<{ GET: Route; POST: Route }>> =
  new Map([
    [
      "/api/newsletter/signup",
      {
        GET: (_request, environment) =>
          newsletterSignupStatusResponse(signupDependencies(environment)),
        POST: (request, environment) =>
          newsletterSignupResponse(request, signupDependencies(environment)),
      },
    ],
    [
      "/newsletter/confirm",
      {
        GET: (request) => newsletterConfirmPage(request),
        POST: (request, environment) =>
          newsletterConfirmAction(request, signupDependencies(environment)),
      },
    ],
    [
      "/newsletter/unsubscribe",
      {
        GET: (request, environment) =>
          newsletterUnsubscribePage(
            request,
            unsubscribeDependencies(environment),
          ),
        POST: (request, environment) =>
          newsletterUnsubscribeAction(
            request,
            unsubscribeDependencies(environment),
          ),
      },
    ],
  ]);

function routeFor(
  method: string,
  pathname: string,
): Readonly<{ name: string; route: Route }> | null {
  if (method !== "GET" && method !== "POST") return null;
  const fixed = fixedRoutes.get(pathname);
  if (fixed !== undefined) {
    return { name: pathname, route: fixed[method] };
  }
  const formId = formIdFrom(pathname);
  if (formId === null) return null;
  return {
    name: formSubmissionsRouteName,
    route:
      method === "GET"
        ? (_request, environment) =>
            publicFormStatusResponse(formId, formDependencies(environment))
        : (request, environment) =>
            publicFormSubmissionResponse(
              request,
              formId,
              formDependencies(environment),
            ),
  };
}

/**
 * The answer OpenNext gives when a route handler throws: an empty 500 that no
 * cache may keep.
 */
function routeFailedResponse(): Response {
  return new Response(null, {
    status: 500,
    headers: {
      "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
    },
  });
}

/**
 * Answers one public form or newsletter request, or returns `null` when the
 * request is not one of them.
 *
 * A route that throws gets the same 500 that OpenNext gives. Only the route
 * name is logged, never the request.
 */
export function servePublicWorkerRoute(
  request: Request,
  environment: PublicWorkerRouteEnvironment,
): Promise<Response> | null {
  const matched = routeFor(request.method, new URL(request.url).pathname);
  if (matched === null) return null;
  return (async () => {
    try {
      return await matched.route(request, environment);
    } catch {
      console.error(
        "public_worker_route_failed",
        JSON.stringify({ route: matched.name }),
      );
      return routeFailedResponse();
    }
  })();
}
