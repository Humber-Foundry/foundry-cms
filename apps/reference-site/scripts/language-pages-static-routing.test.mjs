import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";

import { publicHtmlFiles, publishedSiteLanguages } from "./verify-prerendered-public-pages.mjs";

import { siteWithBlog } from "../src/test-support/two-language-blog.ts";

/**
 * The language pages of a `prefixed` site are static files, and a visitor's
 * request for one runs no Worker (ADR-0051, ADR-0061).
 *
 * Two checks prove this:
 *
 * 1. The build check (`verify-prerendered-public-pages.mjs`) and the static
 *    copy step fail the build unless every file in `publicHtmlFiles` exists.
 *    Their own tests prove that.
 * 2. This test proves that Cloudflare's static asset router serves each of
 *    those files at its address before the Worker runs. It lays out exactly
 *    the files that `publicHtmlFiles` lists for a two-language fixture. It
 *    runs Wrangler with the `assets` settings of this app's `wrangler.jsonc`
 *    and a stub Worker that marks every response it makes. A page that comes
 *    back with the mark, or not at all, fails the test.
 */

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const workerMark = "x-foundry-test-worker-ran";

/** The `assets` settings of this app's Wrangler configuration. */
async function appAssetSettings() {
  const text = await readFile(join(appRoot, "wrangler.jsonc"), "utf8");
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
  if (parsed.error) throw new Error("Cannot read wrangler.jsonc");
  return parsed.config.assets;
}

/**
 * The address a visitor asks for to get one static file: `index.html` is
 * `/`, `<lang>/index.html` is `/<lang>/`, and `<path>.html` is `/<path>`.
 */
function addressOf(target) {
  if (target === "index.html") return "/";
  if (target.endsWith("/index.html")) return `/${target.slice(0, -"index.html".length)}`;
  return `/${target.slice(0, -".html".length)}`;
}

// The two-language site with a blog: each language has its own blog, and
// French uses the blog word `blogue` (#302).
const definition = siteWithBlog();
const languages = publishedSiteLanguages(definition);
const files = publicHtmlFiles(definition, languages);

let root;
let worker;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "foundry-language-pages-"));
  const assets = join(root, "assets");
  for (const { target } of files) {
    await mkdir(dirname(join(assets, target)), { recursive: true });
    await writeFile(join(assets, target), `<p>static ${target}</p>`);
  }
  await writeFile(
    join(root, "stub-worker.mjs"),
    `export default { async fetch() { return new Response("worker", { status: 404, headers: { "${workerMark}": "yes" } }); } };\n`,
  );
  const { directory: _directory, ...settings } = await appAssetSettings();
  await writeFile(
    join(root, "wrangler.json"),
    JSON.stringify({
      name: "foundry-test-language-pages",
      main: "stub-worker.mjs",
      compatibility_date: "2026-07-26",
      assets: { ...settings, directory: "assets" },
    }),
  );
  worker = await unstable_startWorker({
    config: join(root, "wrangler.json"),
    dev: {
      server: { hostname: "127.0.0.1", port: 0 },
      inspector: false,
      watch: false,
      logLevel: "none",
    },
  });
  await worker.ready;
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

async function request(path) {
  const response = await worker.fetch(`http://localhost${path}`, { redirect: "manual" });
  return {
    status: response.status,
    workerRan: response.headers.get(workerMark) !== null,
    body: await response.text(),
  };
}

describe("the static language pages of a prefixed site", () => {
  it("lists a page at /<lang>/ and /<lang>/<slug> for each language", () => {
    const addresses = files.map(({ target }) => addressOf(target));
    expect(addresses).toEqual(
      expect.arrayContaining(["/", "/en/", "/fr/", "/en/about", "/en/team", "/fr/a-propos"]),
    );
  });

  it("lists a blog at /<lang>/<blog word> and its posts below it, for each language (#302)", () => {
    const addresses = files.map(({ target }) => addressOf(target));
    expect(addresses).toEqual(
      expect.arrayContaining([
        "/en/blog",
        "/en/blog/open-day",
        "/fr/blogue",
        "/fr/blogue/portes-ouvertes",
      ]),
    );
    expect(addresses).not.toContain("/blog");
  });

  it("serves every language page from its file, with no Worker run", async () => {
    for (const { target } of files) {
      const address = addressOf(target);
      const response = await request(address);
      expect({ address, ...response }).toEqual({
        address,
        status: 200,
        workerRan: false,
        body: `<p>static ${target}</p>`,
      });
    }
  });

  it("sends only an address with no file to the Worker", async () => {
    // Without this, a stub Worker that never answers would pass the test above.
    for (const address of ["/fr/about", "/en/a-propos", "/de/", "/blog", "/blog/open-day", "/fr/blog"]) {
      expect(await request(address)).toMatchObject({ status: 404, workerRan: true });
    }
  });

  it("sets no run_worker_first, which would run the Worker before every file", async () => {
    expect(await appAssetSettings()).not.toHaveProperty("run_worker_first");
  });
});
