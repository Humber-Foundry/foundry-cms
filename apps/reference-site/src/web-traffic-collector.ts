import {
  blogPostPath,
  homePageSlug,
  languageView,
  pagePath,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";

import { normalizeReferrer } from "./analytics-referrer";
import {
  webTrafficEventKind,
  type AnalyticsEngineDataset,
} from "./analytics-engine-source";
import { pageViewBeaconPath } from "./page-view-beacon";
import { languagesDefaultFirst } from "./site-languages";
import { selectedWebTrafficSource } from "./web-traffic-source";

/**
 * Counts public page views from the same-origin page-view beacon.
 *
 * Public pages are static files, so the Worker does not see a page view.
 * Each public page sends one beacon to the Worker instead
 * (`page-view-beacon.ts`). There is no cookie and no stored identifier, so
 * nothing here can describe a person. Four things are recorded for one page
 * view: that it was a page view, which published page it was, where the
 * reader came from as a bare host or a channel word, and whether the view was
 * an arrival rather than a move inside the site.
 *
 * The beacon carries only the page path and the referring host. The reader's
 * address, the browser name, the cookies and every other request header are
 * never read here, and never leave this module. See ADR-0055.
 *
 * `custom-worker.ts` imports this module, so it must not import
 * `server-only`.
 */

/**
 * One page view, as the four labels and one marker the dataset holds. The
 * referrer is two flat fields because they are two separate dataset columns,
 * which is also how the rollup reads them back.
 */
export type WebTrafficPoint = Readonly<{
  /** The published page or post id, or `""` for a path the site does not own. */
  contentId: string;
  /** `referrer_host`, `referrer_channel`, or `""` for a move inside the site. */
  referrerKey: string;
  referrerValue: string;
  /** True when the reader arrived from somewhere other than this site. */
  arrival: boolean;
}>;

/**
 * The first part of every address the public site never serves as a readable
 * page. They are matched as whole parts, so a published page at `/dashboard`
 * or `/mcp-guide` is still counted.
 */
const privateFirstSegments: ReadonlySet<string> = new Set([
  "dash",
  "api",
  "mcp",
]);

export function isPublicPagePath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  const segments = path.split("/");
  if (privateFirstSegments.has(segments[1] ?? "")) return false;
  // Foundry's own internal routes all start a part with an underscore.
  return !segments.some((segment) => segment.startsWith("_"));
}

/**
 * Every published web address of each page and post, keyed by the address.
 *
 * On a `prefixed` site, a page has one address in each language that shows
 * it: `/<lang>` for the home page and `/<lang>/<slug>` for the others, with
 * the web address in that language. All of them name the one page id, so
 * every language of a page counts against that page (spec #291 section
 * 5.10). The default-language addresses come first. `/` is the language
 * chooser there, not a page. A post works the same way: it has one address
 * in each language that shows it, `/<lang>/<blog word>/<slug>`, and no
 * `/blog/<slug>` (#302, ADR-0065).
 */
export function publishedContentRoutes(
  definition = installedSiteDefinition,
): ReadonlyMap<string, string> {
  const routes = new Map<string, string>();
  const languages = definition.site.languages;
  if (languages.addressMode === "prefixed") {
    for (const language of languagesDefaultFirst(languages)) {
      for (const page of languageView(definition, language).definition.pages) {
        // The address as `readablePath` gives it: no trailing slash.
        routes.set(
          page.slug === homePageSlug ? `/${language}` : `/${language}/${page.slug}`,
          page.id,
        );
      }
    }
    for (const language of languagesDefaultFirst(languages)) {
      for (const post of languageView(definition, language).definition.blog.posts) {
        routes.set(blogPostPath(definition, language, post.slug), post.id);
      }
    }
    return routes;
  }
  for (const page of definition.pages) {
    routes.set(pagePath(page), page.id);
  }
  for (const post of definition.blog.posts) {
    routes.set(`/blog/${post.slug}`, post.id);
  }
  return routes;
}

/**
 * The address as the site publishes it: readable, and with no trailing slash
 * unless it is the home page. A badly encoded address gives `null`, and is
 * not counted.
 */
function readablePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.length > 1 && decoded.endsWith("/")) return decoded.slice(0, -1);
  return decoded;
}

/**
 * The longest beacon body the route reads. A path and a host fit in far
 * less; a longer body is not a beacon from a page on this site.
 */
const maximumBeaconBodyLength = 512;

/** The longest host name DNS allows. */
const maximumHostLength = 253;

/**
 * Reduces one beacon to the four aggregate fields, or `null` when it is not a
 * view of a public page: a dashboard or API path, a body of another shape, or
 * a path that cannot be read.
 *
 * `siteHost` is the host the beacon was sent to. The beacon is same-origin,
 * so it is also the host of the page that sent it.
 */
export function webTrafficPointFromBeacon({
  payload,
  siteHost,
  routes,
}: {
  payload: unknown;
  siteHost: string;
  routes: ReadonlyMap<string, string>;
}): WebTrafficPoint | null {
  if (typeof payload !== "object" || payload === null) return null;
  // These two fields are read. Everything else in the body is dropped.
  const { path: rawPath, referrerHost: rawHost } = payload as Record<
    string,
    unknown
  >;
  if (typeof rawPath !== "string" || typeof rawHost !== "string") return null;
  if (rawHost.length > maximumHostLength) return null;

  const path = readablePath(rawPath);
  if (path === null || !isPublicPagePath(path)) return null;

  // A reader who moved inside the site is not an arrival: the page they came
  // from is on this same host. The host names no person.
  const referrerHost = rawHost.trim().toLowerCase();
  const sameSite = referrerHost === siteHost.toLowerCase();
  const referrer = sameSite
    ? { key: "", value: "" }
    : normalizeReferrer(referrerHost);

  return {
    contentId: routes.get(path) ?? "",
    referrerKey: referrer.key,
    referrerValue: referrer.value,
    arrival: !sameSite,
  };
}

export function writeWebTrafficPoint(
  dataset: AnalyticsEngineDataset,
  point: WebTrafficPoint,
): void {
  dataset.writeDataPoint({
    blobs: [
      webTrafficEventKind,
      point.contentId,
      point.referrerKey,
      point.referrerValue,
    ],
    doubles: [1, point.arrival ? 1 : 0],
  });
}

export type WebTrafficEnvironment = Readonly<{
  FOUNDRY_INTERACTIONS?: AnalyticsEngineDataset;
  FOUNDRY_WEB_TRAFFIC_SOURCE?: string;
}>;

/** True when the request is for the page-view beacon route. */
export function isPageViewBeaconRequest(request: Request): boolean {
  return new URL(request.url).pathname === pageViewBeaconPath;
}

/**
 * True when a browser says the beacon came from a page on another site.
 * `navigator.sendBeacon` from a page on this site sends `Sec-Fetch-Site:
 * same-origin` and this site's own `Origin`. A client that sends neither
 * header is not refused, because neither header names a person and the count
 * is an estimate either way.
 */
function sentFromAnotherSite(request: Request, site: URL): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return true;
  const origin = request.headers.get("origin");
  return origin !== null && origin !== site.origin;
}

/**
 * Reads at most `maximumBeaconBodyLength` characters of the body, or `null`
 * when the body is longer. A long body is cancelled, not read to its end.
 */
async function readShortBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maximumBeaconBodyLength) {
    await request.body?.cancel();
    return null;
  }
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.length > maximumBeaconBodyLength) {
      await reader.cancel();
      return null;
    }
  }
  return text + decoder.decode();
}

/** An answer with no body that no cache keeps. */
function emptyAnswer(
  status: 204 | 405,
  headers: Record<string, string> = {},
): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

const defaultRoutes = publishedContentRoutes();

/**
 * Answers one page-view beacon, and writes one point for a view of a public
 * page.
 *
 * The answer is always 204 with no body, so a refused beacon looks the same
 * as a counted one. Only a method other than POST gets 405. Collection is
 * best effort: a dropped point leaves a count low, and nothing on the page
 * depends on it, so every failure here is swallowed.
 */
export async function receivePageViewBeacon({
  request,
  dataset,
  trafficSource,
  routes = defaultRoutes,
}: {
  request: Request;
  dataset: AnalyticsEngineDataset | undefined;
  trafficSource?: string;
  routes?: ReadonlyMap<string, string>;
}): Promise<Response> {
  if (request.method !== "POST") {
    return emptyAnswer(405, { allow: "POST" });
  }
  try {
    const site = new URL(request.url);
    if (
      selectedWebTrafficSource(trafficSource) === "cloudflare_web" ||
      dataset === undefined ||
      sentFromAnotherSite(request, site)
    ) {
      await request.body?.cancel();
      return emptyAnswer(204);
    }
    const body = await readShortBody(request);
    if (body === null) return emptyAnswer(204);
    const point = webTrafficPointFromBeacon({
      payload: JSON.parse(body),
      siteHost: site.hostname,
      routes,
    });
    if (point !== null) writeWebTrafficPoint(dataset, point);
  } catch {
    // Best effort by design.
  }
  return emptyAnswer(204);
}
