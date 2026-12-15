import { installedSiteDefinition } from "../foundry/site-definition";

import type { HumanAccessEnvironment } from "./human-access-configuration";
import { newsletterLanguage, newsletterLanguages } from "./newsletter-language";
import {
  newsletterConfirmAction,
  newsletterConfirmPage,
  type NewsletterConfirmPageDependencies,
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

/**
 * One route's code. `pathValue` is the decoded form id on the form route, and
 * an empty string on the other routes.
 */
type Route = (
  request: Request,
  environment: PublicWorkerRouteEnvironment,
  pathValue: string,
) => Promise<Response> | Response;

type RouteEntry = Readonly<{
  /** The route in Next.js route syntax. Only the log line uses it. */
  name: string;
  /** The path value when the path is this route, or `null` when it is not. */
  match(pathname: string): string | null;
  GET: Route;
  POST: Route;
}>;

const formSubmissionsPath = /^\/api\/forms\/([^/]+)\/submissions$/u;

function formIdFrom(pathname: string): string | null {
  const encoded = formSubmissionsPath.exec(pathname)?.[1];
  if (encoded === undefined) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function exactPath(path: string) {
  return (pathname: string) => (pathname === path ? "" : null);
}

function formDependencies(
  environment: PublicWorkerRouteEnvironment,
): PublicFormEndpointDependencies {
  return {
    readStatus: async (formId) =>
      publicFormStatusFromBindings(environment, formId),
    accept: (command) =>
      acceptPublicFormSubmissionFromBindings(environment, command),
    siteLanguages: installedSiteDefinition.site.languages.available,
  };
}

function signupDependencies(
  environment: PublicWorkerRouteEnvironment,
): NewsletterSignupEndpointDependencies {
  return {
    loadEnvironment: async () => environment,
    loadApplication: async () =>
      newsletterSignupApplicationFromBindings(environment),
  };
}

function confirmDependencies(
  environment: PublicWorkerRouteEnvironment,
): NewsletterConfirmPageDependencies {
  return {
    loadApplication: async () =>
      newsletterSignupApplicationFromBindings(environment),
    defaultLanguage: newsletterLanguage,
    siteLanguages: newsletterLanguages,
  };
}

function unsubscribeDependencies(
  environment: PublicWorkerRouteEnvironment,
): NewsletterUnsubscribePageDependencies {
  return {
    loadEnvironment: async () => environment,
    loadApplication: async () =>
      subscriberLedgerIntegrationApplicationFromBindings(environment),
    language: newsletterLanguage,
  };
}

const routes: ReadonlyArray<RouteEntry> = [
  {
    name: "/api/forms/[formId]/submissions",
    match: formIdFrom,
    GET: (_request, environment, formId) =>
      publicFormStatusResponse(formId, formDependencies(environment)),
    POST: (request, environment, formId) =>
      publicFormSubmissionResponse(
        request,
        formId,
        formDependencies(environment),
      ),
  },
  {
    name: "/api/newsletter/signup",
    match: exactPath("/api/newsletter/signup"),
    GET: (_request, environment) =>
      newsletterSignupStatusResponse(signupDependencies(environment)),
    POST: (request, environment) =>
      newsletterSignupResponse(request, signupDependencies(environment)),
  },
  {
    name: "/newsletter/confirm",
    match: exactPath("/newsletter/confirm"),
    GET: (request, environment) =>
      newsletterConfirmPage(request, confirmDependencies(environment)),
    POST: (request, environment) =>
      newsletterConfirmAction(request, confirmDependencies(environment)),
  },
  {
    name: "/newsletter/unsubscribe",
    match: exactPath("/newsletter/unsubscribe"),
    GET: (request, environment) =>
      newsletterUnsubscribePage(request, unsubscribeDependencies(environment)),
    POST: (request, environment) =>
      newsletterUnsubscribeAction(
        request,
        unsubscribeDependencies(environment),
      ),
  },
];

type MatchedRoute = Readonly<{
  name: string;
  run(
    request: Request,
    environment: PublicWorkerRouteEnvironment,
  ): Promise<Response> | Response;
}>;

function routeFor(
  method: string,
  pathname: string,
): MatchedRoute | null {
  if (method !== "GET" && method !== "POST") return null;
  for (const entry of routes) {
    const pathValue = entry.match(pathname);
    if (pathValue !== null) {
      return {
        name: entry.name,
        run: (request, environment) =>
          entry[method](request, environment, pathValue),
      };
    }
  }
  return null;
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
      return await matched.run(request, environment);
    } catch {
      console.error(
        "public_worker_route_failed",
        JSON.stringify({ route: matched.name }),
      );
      return routeFailedResponse();
    }
  })();
}
