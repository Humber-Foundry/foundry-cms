/**
 * The public site is served as static files. See ADR-0051.
 *
 * The build writes every published page and post into the Worker's static
 * assets (`scripts/copy-static-public-pages.mjs`). Cloudflare serves a
 * request that matches a file without running the Worker. So the Worker sees
 * only two kinds of request: a Worker route, and a path with no file.
 *
 * A path with no file and no Worker route is answered here with the static
 * not-found page, before OpenNext loads Next.js. That keeps a stray request
 * cheap, even on a new Worker instance.
 *
 * `custom-worker.ts` imports this module, so it must not import `server-only`.
 */

/** The part of the `ASSETS` binding this module uses. */
export type StaticAssets = Readonly<{
  fetch(input: URL): Promise<Response>;
}>;

/**
 * The first path parts the Worker serves: the dashboard, the HTTP API (forms,
 * newsletter, media, MCP, the dashboard's API), the private preview, the
 * release marker and OAuth metadata, and the newsletter confirm and
 * unsubscribe links.
 */
const workerFirstSegments: ReadonlySet<string> = new Set([
  "dash",
  "api",
  "__foundry",
  ".well-known",
  "newsletter",
]);

/**
 * True when the Worker serves this path. `/dash` is the only first part that
 * is a page by itself. Every other Worker route has a second part, so a bare
 * `/api` or `/newsletter` is not a Worker route.
 */
export function isWorkerRoute(pathname: string): boolean {
  if (pathname === "/dash") return true;
  const segments = pathname.split("/");
  return (
    segments.length > 2 && workerFirstSegments.has(segments[1] ?? "")
  );
}

/**
 * The static not-found page with status 404, or `null` when the build has no
 * static not-found page.
 *
 * The page is read as `/404`, because Cloudflare redirects a request for
 * `/404.html` to `/404`. The entity tag is dropped: it names the file, not
 * this 404 answer.
 *
 * With no `404.html`, the static copy step did not run, so the build has no
 * static public pages either. `null` tells the caller to serve the request
 * through OpenNext, as before ADR-0051, so public pages still load.
 */
export async function staticNotFoundResponse(
  request: Request,
  assets: StaticAssets,
): Promise<Response | null> {
  const page = await assets.fetch(new URL("/404", request.url));
  if (page.status !== 200) {
    await page.body?.cancel();
    return null;
  }
  const headers = new Headers(page.headers);
  headers.delete("etag");
  return new Response(request.method === "HEAD" ? null : page.body, {
    status: 404,
    headers,
  });
}
