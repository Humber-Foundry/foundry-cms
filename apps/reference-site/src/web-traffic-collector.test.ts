import { describe, expect, it } from "vitest";

import { assertAggregateAnalyticsPayload } from "@humber-foundry/application";

import { webTrafficEventKind } from "./analytics-engine-source";
import { pageViewBeaconPath } from "./page-view-beacon";
import {
  isPageViewBeaconRequest,
  isPublicPagePath,
  publishedContentRoutes,
  receivePageViewBeacon,
  webTrafficPointFromBeacon,
  writeWebTrafficPoint,
  type WebTrafficPoint,
} from "./web-traffic-collector";
import {
  englishOnlyId,
  siteWithBlog,
  translatedId,
} from "./test-support/two-language-blog";
import {
  aboutPageId,
  teamPageId,
  twoLanguageSite,
} from "./test-support/two-language-site";

type WrittenPoint = {
  blobs: ReadonlyArray<string>;
  doubles?: ReadonlyArray<number>;
  indexes?: ReadonlyArray<string>;
};

/** Collects what the Worker would write to the Analytics Engine dataset. */
function recordingDataset() {
  const points: WrittenPoint[] = [];
  return {
    points,
    writeDataPoint(point: WrittenPoint) {
      points.push(point);
    },
  };
}

const routes = new Map([
  ["/", "page_home"],
  ["/about", "page_about"],
  ["/blog/first-post", "post_first"],
]);

const site = "https://example.ca";

/** The request `navigator.sendBeacon` makes from a page on this site. */
function beacon(
  payload: unknown,
  {
    headers = {},
    method = "POST",
    body,
  }: {
    headers?: Record<string, string>;
    method?: string;
    body?: string;
  } = {},
) {
  return new Request(`${site}${pageViewBeaconPath}`, {
    method,
    headers: {
      "content-type": "text/plain;charset=UTF-8",
      origin: site,
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: method === "GET" ? undefined : (body ?? JSON.stringify(payload)),
  });
}

async function receive(request: Request, trafficSource?: string) {
  const dataset = recordingDataset();
  const response = await receivePageViewBeacon({
    request,
    dataset,
    routes,
    trafficSource,
  });
  return { response, points: dataset.points };
}

/** The four labels and one marker one written point holds. */
function pointOf(written: WrittenPoint | undefined) {
  if (written === undefined) return undefined;
  return {
    contentId: written.blobs[1],
    referrerKey: written.blobs[2],
    referrerValue: written.blobs[3],
    arrival: written.doubles?.[1] === 1,
  };
}

describe("which beacons count as a page view", () => {
  it("counts a public page the site publishes", async () => {
    const { response, points } = await receive(
      beacon({ path: "/about", referrerHost: "" }),
    );

    expect(response.status).toBe(204);
    expect(points).toHaveLength(1);
    expect(pointOf(points[0])).toEqual({
      contentId: "page_about",
      referrerKey: "referrer_channel",
      referrerValue: "direct",
      arrival: true,
    });
  });

  it("does not count an old same-origin beacon when Web Analytics is selected", async () => {
    const { response, points } = await receive(
      beacon({ path: "/about", referrerHost: "" }),
      "cloudflare_web",
    );

    expect(response.status).toBe(204);
    expect(points).toHaveLength(0);
  });

  it("counts a page the site does not own, without naming it", async () => {
    const { points } = await receive(beacon({ path: "/gone", referrerHost: "" }));

    expect(pointOf(points[0])?.contentId).toBe("");
  });

  it("treats a trailing slash and an encoded address as the same page", async () => {
    const { points } = await receive(
      beacon({ path: "/%61bout/", referrerHost: "" }),
    );

    expect(pointOf(points[0])?.contentId).toBe("page_about");
  });

  it("ignores a dashboard page, an API path and an internal path", async () => {
    for (const path of [
      "/dash",
      "/dash/analytics",
      "/api/analytics/interactions",
      "/_next/static/chunk.js",
      "/__foundry/preview",
    ]) {
      expect(isPublicPagePath(path)).toBe(false);
      const { response, points } = await receive(
        beacon({ path, referrerHost: "" }),
      );
      expect(response.status).toBe(204);
      expect(points).toHaveLength(0);
    }
  });

  it("ignores a beacon whose body is not the beacon's own shape", async () => {
    for (const body of [
      "not json",
      "null",
      "[]",
      JSON.stringify({ path: 7, referrerHost: "" }),
      JSON.stringify({ path: "/about", referrerHost: null }),
      JSON.stringify({ path: "about", referrerHost: "" }),
      JSON.stringify({ path: "/%E0%A4%A", referrerHost: "" }),
      JSON.stringify({ path: "/about", referrerHost: "x".repeat(254) }),
    ]) {
      const { response, points } = await receive(beacon(null, { body }));
      expect(response.status).toBe(204);
      expect(points).toHaveLength(0);
    }
  });

  it("ignores a body longer than a page address could need", async () => {
    const { points } = await receive(
      beacon({ path: `/${"a".repeat(600)}`, referrerHost: "" }),
    );

    expect(points).toHaveLength(0);
  });

  it("ignores a beacon sent from another site", async () => {
    const foreignHeaders: Array<Record<string, string>> = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://elsewhere.example" },
    ];
    for (const headers of foreignHeaders) {
      const { response, points } = await receive(
        beacon({ path: "/about", referrerHost: "" }, { headers }),
      );
      expect(response.status).toBe(204);
      expect(points).toHaveLength(0);
    }
  });

  it("answers anything other than POST with 405", async () => {
    const { response, points } = await receive(beacon(null, { method: "GET" }));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(points).toHaveLength(0);
  });

  it("recognises the beacon route by its exact path", () => {
    expect(isPageViewBeaconRequest(beacon({}))).toBe(true);
    expect(
      isPageViewBeaconRequest(new Request(`${site}${pageViewBeaconPath}/x`)),
    ).toBe(false);
    expect(isPageViewBeaconRequest(new Request(`${site}/about`))).toBe(false);
  });
});

describe("what one page view records", () => {
  it("keeps the referring host", async () => {
    const { points } = await receive(
      beacon({ path: "/about", referrerHost: "Partner.Example.COM" }),
    );

    expect(pointOf(points[0])).toEqual({
      contentId: "page_about",
      referrerKey: "referrer_host",
      referrerValue: "partner.example.com",
      arrival: true,
    });
  });

  it("names a search engine by channel rather than by host", async () => {
    const { points } = await receive(
      beacon({ path: "/", referrerHost: "google.com" }),
    );

    expect(pointOf(points[0])?.referrerValue).toBe("search");
  });

  it("keeps an unusual referring host out of the read model", async () => {
    // A machine name with no dot, an address literal and a name with an
    // underscore are all refused by the read model. Storing one would make
    // the projector refuse the whole run, so each becomes a plain channel.
    for (const referrerHost of [
      "localhost",
      "[2001:db8::1]",
      "my_site.example.com",
      "192.0.2.10",
    ]) {
      const { points } = await receive(
        beacon({ path: "/about", referrerHost }),
      );

      expect(pointOf(points[0])).toMatchObject({
        referrerKey: "referrer_channel",
        referrerValue: "referral",
        arrival: true,
      });
    }
  });

  it("counts a move inside the site as a page view but not an arrival", async () => {
    const { points } = await receive(
      beacon({ path: "/about", referrerHost: "example.ca" }),
    );

    expect(pointOf(points[0])).toEqual({
      contentId: "page_about",
      referrerKey: "",
      referrerValue: "",
      arrival: false,
    });
  });

  it("writes four labels and two numbers, and nothing else", () => {
    const dataset = recordingDataset();
    const point: WebTrafficPoint = {
      contentId: "page_about",
      referrerKey: "referrer_host",
      referrerValue: "partner.example.com",
      arrival: true,
    };

    writeWebTrafficPoint(dataset, point);

    expect(dataset.points).toEqual([
      {
        blobs: [
          webTrafficEventKind,
          "page_about",
          "referrer_host",
          "partner.example.com",
        ],
        doubles: [1, 1],
      },
    ]);
    expect(dataset.points[0].indexes).toBeUndefined();
  });
});

describe("the privacy rules the read model enforces", () => {
  const personalHeaders = {
    "user-agent": "Mozilla/5.0 (Macintosh)",
    "cf-connecting-ip": "203.0.113.7",
    cookie: "session=abc123",
    "x-forwarded-for": "203.0.113.7",
    referer: "https://example.ca/about?email=someone@example.com",
  };

  it("records nothing that identifies a person, a device or a request", async () => {
    const { points } = await receive(
      beacon(
        { path: "/about", referrerHost: "partner.example.com" },
        { headers: personalHeaders },
      ),
    );

    const [written] = points;
    // The same guard the projector runs before a fact reaches the store.
    assertAggregateAnalyticsPayload(written);
    expect(written.blobs).toHaveLength(4);
    expect(written.doubles).toEqual([1, 1]);
    for (const value of written.blobs) {
      // The checks migration 0025 states for a dimension value: no address,
      // no query string, and no more than 253 characters.
      expect(value).not.toContain("@");
      expect(value).not.toContain("?");
      expect(value).not.toContain("://");
      expect(value.length).toBeLessThanOrEqual(253);
    }
    const stored = JSON.stringify(written);
    expect(stored).not.toContain("203.0.113.7");
    expect(stored).not.toContain("Mozilla");
    expect(stored).not.toContain("abc123");
  });

  it("sets no cookie and keeps nothing in a cache", async () => {
    const { response } = await receive(
      beacon({ path: "/about", referrerHost: "" }),
    );

    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
  });

  it("answers the same when the site has no analytics dataset", async () => {
    const response = await receivePageViewBeacon({
      request: beacon({ path: "/about", referrerHost: "" }),
      dataset: undefined,
      routes,
    });

    expect(response.status).toBe(204);
  });

  it("answers the same when the dataset refuses the point", async () => {
    const response = await receivePageViewBeacon({
      request: beacon({ path: "/about", referrerHost: "" }),
      dataset: {
        writeDataPoint() {
          throw new Error("dataset unavailable");
        },
      },
      routes,
    });

    expect(response.status).toBe(204);
  });
});

describe("the published addresses the counter knows", () => {
  it("holds one address for every page and post the site publishes", () => {
    const published = publishedContentRoutes();

    expect(published.get("/")).toMatch(/^page_/u);
    expect([...published.keys()].every((path) => path.startsWith("/"))).toBe(
      true,
    );
    expect([...new Set(published.values())].length).toBe(published.size);
  });

  it("counts every language address of a page against its one page id on a prefixed site", () => {
    const site = twoLanguageSite();
    const homeId = site.pages[0]!.id;
    const published = publishedContentRoutes(site);

    expect(published.get("/en")).toBe(homeId);
    expect(published.get("/fr")).toBe(homeId);
    expect(published.get("/en/about")).toBe(aboutPageId);
    expect(published.get("/fr/a-propos")).toBe(aboutPageId);
    expect(published.get("/en/team")).toBe(teamPageId);
    expect(published.has("/fr/team")).toBe(false);
    // `/` is the language chooser, not a page, and no page has an address
    // without a language.
    expect(published.has("/")).toBe(false);
    expect(published.has("/about")).toBe(false);
    // The default-language address comes first, so the Visitors screen names
    // a page by it.
    expect([...published].find(([, id]) => id === aboutPageId)?.[0]).toBe("/en/about");
  });

  it("counts every language address of a post against its one post id on a prefixed site (#302)", () => {
    const site = siteWithBlog();
    const published = publishedContentRoutes(site);

    expect(published.get("/en/blog/open-day")).toBe(translatedId);
    expect(published.get("/fr/blogue/portes-ouvertes")).toBe(translatedId);
    expect(published.get("/en/blog/english-only")).toBe(englishOnlyId);
    expect(published.has("/fr/blogue/english-only")).toBe(false);
    // A prefixed site serves no `/blog/<slug>`.
    expect(published.has("/blog/open-day")).toBe(false);
    expect([...published].find(([, id]) => id === translatedId)?.[0]).toBe("/en/blog/open-day");
  });

  it("reads a beacon from a French page as a view of its page", () => {
    const point = webTrafficPointFromBeacon({
      payload: { path: "/fr/a-propos", referrerHost: "" },
      siteHost: "example.org",
      routes: publishedContentRoutes(twoLanguageSite()),
    });
    expect(point?.contentId).toBe(aboutPageId);
  });
});
