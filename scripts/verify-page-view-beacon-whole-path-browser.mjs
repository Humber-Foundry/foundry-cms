import { withWorkerHarness } from "./lib/worker-harness.mjs";

/**
 * The page-view beacon, followed from a static public page to the Worker's
 * beacon route, against the built Worker (ADR-0055).
 *
 * - Each view of a public page sends exactly one beacon, and the Worker
 *   answers it with 204.
 * - The not-found page sends none.
 * - A page whose beacon fails, or is blocked, still loads and works.
 *
 * Local Analytics Engine keeps no points, so this check proves the request
 * path. The unit tests in `web-traffic-collector.test.ts` prove the point.
 *
 * `--reuse-build` skips the build when the current source has just been
 * built, as Product CI does.
 */

const beaconPath = "/api/analytics/page-view";
const publicPaths = ["/", "/blog"];

// The beacon is sent when the page loads. This is long enough for a late
// second beacon to show up, if a page ever sent one.
const settleMs = 1_500;

function isBeacon(request) {
  return new URL(request.url()).pathname === beaconPath;
}

/** Open one path as a new visitor, and collect every beacon it sends. */
async function viewAsVisitor(harness, path, { failBeacon } = {}) {
  const page = await harness.newVisitorPage();
  const beacons = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => {
    if (isBeacon(request)) beacons.push(request);
  });
  if (failBeacon === "abort") {
    await page.route(`**${beaconPath}`, (route) => route.abort("failed"));
  } else if (failBeacon === "error") {
    await page.route(`**${beaconPath}`, (route) =>
      route.fulfill({ status: 503, body: "" }),
    );
  }
  const response = await page.goto(`${harness.origin}${path}`, {
    waitUntil: "load",
  });
  await page.waitForTimeout(settleMs);
  return { page, response, beacons, errors };
}

async function oneBeaconPerView(harness) {
  for (const path of publicPaths) {
    const { page, response, beacons, errors } = await viewAsVisitor(
      harness,
      path,
    );
    if (response?.status() !== 200) {
      throw new Error(`page_status:${path}:${response?.status()}`);
    }
    if (beacons.length !== 1) {
      throw new Error(`beacon_count:${path}:${beacons.length}`);
    }
    const [beacon] = beacons;
    if (beacon.method() !== "POST") {
      throw new Error(`beacon_method:${path}:${beacon.method()}`);
    }
    const body = JSON.parse(beacon.postData() ?? "null");
    if (body?.path !== path || body?.referrerHost !== "") {
      throw new Error(`beacon_body:${path}:${beacon.postData()}`);
    }
    const answer = await beacon.response();
    if (answer?.status() !== 204) {
      throw new Error(`beacon_status:${path}:${answer?.status()}`);
    }
    if (errors.length > 0) {
      throw new Error(`page_errors:${path}:${errors.join(" | ")}`);
    }
    await page.context().close();
  }
}

async function noBeaconOnNotFound(harness) {
  const { page, response, beacons } = await viewAsVisitor(
    harness,
    "/no-such-page",
  );
  if (response?.status() !== 404) {
    throw new Error(`not_found_status:${response?.status()}`);
  }
  if (beacons.length !== 0) {
    throw new Error(`not_found_beacon_count:${beacons.length}`);
  }
  await page.context().close();
}

async function pageWorksWhenBeaconFails(harness) {
  for (const failBeacon of ["abort", "error"]) {
    const { page, response, beacons, errors } = await viewAsVisitor(
      harness,
      "/",
      { failBeacon },
    );
    if (response?.status() !== 200) {
      throw new Error(
        `failed_beacon_page_status:${failBeacon}:${response?.status()}`,
      );
    }
    if (beacons.length !== 1) {
      throw new Error(`failed_beacon_count:${failBeacon}:${beacons.length}`);
    }
    if (errors.length > 0) {
      throw new Error(`failed_beacon_page_errors:${failBeacon}:${errors.join(" | ")}`);
    }
    // The page still works: its content is there, and a link still leads to
    // another public page.
    await page.locator("main, .site-canvas").first().waitFor();
    const blogLink = page.locator('a[href="/blog"]').first();
    const links = await blogLink.count();
    if (links === 0) {
      throw new Error(`failed_beacon_blog_link_count:${failBeacon}:${links}`);
    }
    await Promise.all([page.waitForURL("**/blog"), blogLink.click()]);
    await page.context().close();
  }
}

try {
  await withWorkerHarness(
    { build: !process.argv.includes("--reuse-build") },
    async (harness) => {
      await oneBeaconPerView(harness);
      await noBeaconOnNotFound(harness);
      await pageWorksWhenBeaconFails(harness);
      if (harness.refusedOutbound.length > 0) {
        throw new Error(
          `worker_sent_unexpected_requests:${harness.refusedOutbound.join(", ")}`,
        );
      }
    },
  );
  process.stdout.write("page-view beacon whole path: ok\n");
} catch (error) {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exitCode = 1;
}
