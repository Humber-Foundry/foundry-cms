import { describe, expect, it, vi } from "vitest";

import {
  isWorkerRoute,
  staticNotFoundResponse,
  type StaticAssets,
} from "./static-public-output";

describe("which paths the Worker serves", () => {
  it.each([
    "/dash",
    "/dash/",
    "/dash/pages",
    "/api/forms/contact/submissions",
    "/api/foundry-mcp",
    "/api/media/asset_1",
    "/__foundry/preview/workspace/1",
    "/.well-known/foundry-release.json",
    "/.well-known/oauth-authorization-server",
    "/newsletter/confirm",
    "/newsletter/unsubscribe",
  ])("sends %s to the Worker", (path) => {
    expect(isWorkerRoute(path)).toBe(true);
  });

  it.each([
    "/",
    "/about",
    "/blog",
    "/blog/first-post",
    "/no-such-page",
    "/dashboard",
    "/api",
    "/apis/x",
    "/newsletter",
    "/__foundryx/preview",
    "/.well-known",
    "/wp-login.php",
  ])("answers %s with the static not-found page", (path) => {
    expect(isWorkerRoute(path)).toBe(false);
  });
});

function assetsServing(response: Response): StaticAssets & {
  fetch: ReturnType<typeof vi.fn>;
} {
  return { fetch: vi.fn(async () => response) };
}

describe("the static not-found answer", () => {
  it("serves the built 404.html with status 404", async () => {
    const assets = assetsServing(
      new Response("<h1>This page is not available.</h1>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          etag: '"abc"',
        },
      }),
    );

    const response = await staticNotFoundResponse(
      new Request("https://site.test/no-such-page?x=1"),
      assets,
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(response.headers.get("etag")).toBeNull();
    expect(await response.text()).toBe("<h1>This page is not available.</h1>");
    const asked = new URL(String(assets.fetch.mock.calls[0]?.[0]));
    expect(asked.pathname).toBe("/404");
    expect(asked.search).toBe("");
  });

  it("sends no body for a HEAD request", async () => {
    const assets = assetsServing(
      new Response("<h1>Not found</h1>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );

    const response = await staticNotFoundResponse(
      new Request("https://site.test/missing", { method: "HEAD" }),
      assets,
    );

    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
  });

  it("still answers 404 when the not-found file is missing", async () => {
    const assets = assetsServing(new Response(null, { status: 404 }));

    const response = await staticNotFoundResponse(
      new Request("https://site.test/missing"),
      assets,
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(await response.text()).toBe("Not found");
  });
});
