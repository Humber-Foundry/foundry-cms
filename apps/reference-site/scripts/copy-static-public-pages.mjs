import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  publicHtmlFiles,
  publishedSiteLanguages,
  readPublishedDefinition,
  verifyPrerenderedPublicPages,
} from "./verify-prerendered-public-pages.mjs";

/**
 * The static copy step. See ADR-0051.
 *
 * It runs after `opennextjs-cloudflare build`. It copies the HTML that Next.js
 * prerendered for each published page and public post into the Worker's
 * static assets, at the path a visitor asks for. Cloudflare's default HTML
 * handling (`auto-trailing-slash`) then serves `/about` from `about.html`
 * without running the Worker. It also writes the site's not-found page as
 * `404.html`, which the Worker sends for a path with no file.
 */

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const builtPages = ".next/server/app";
const staticAssets = ".open-next/assets";
const builtNotFoundPage = "_not-found.html";
export const staticNotFoundPage = "404.html";

/**
 * Slugs whose static file Cloudflare cannot serve at the slug's own path.
 *
 * - A page at `/index`: with `index.html` present for the home page,
 *   Cloudflare redirects `/index` to `/` (307).
 * - A page at `/404`: its file would be the site's not-found page, and
 *   Cloudflare serves `/404` from `404.html` with status 200.
 * - A post at `/blog/index`: Cloudflare redirects it to `/blog/` (307).
 *
 * The schema allows these slugs today, so the build stops with a clear reason.
 */
function staticPathConflicts(definition) {
  const conflicts = [];
  for (const page of definition.pages ?? []) {
    if (page.slug === "index") {
      conflicts.push(
        'The page "index" cannot be a static file: Cloudflare redirects /index to / (the home page). Give the page another web address.',
      );
    }
    if (page.slug === "404") {
      conflicts.push(
        'The page "404" cannot be a static file: 404.html is the site\'s not-found page. Give the page another web address.',
      );
    }
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility === "public" && post.slug === "index") {
      conflicts.push(
        'The post "index" cannot be a static file: Cloudflare redirects /blog/index to /blog/. Give the post another web address.',
      );
    }
  }
  return conflicts;
}

async function assertBuiltFile(root, path) {
  try {
    const html = await stat(join(root, builtPages, path));
    if (html.isFile() && html.size > 0) return;
  } catch {
    // Reported below.
  }
  throw new Error(`Missing prerendered public HTML: ${path}`);
}

async function copyToAssets(root, source, target) {
  const destination = join(root, staticAssets, target);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, builtPages, source), destination);
}

/**
 * Copies every published page and post, then the not-found page, into the
 * static assets. A `prefixed` site also gets one home page per language at
 * `/<lang>/` (ADR-0053). `languages` defaults to the published site's own
 * language settings. Returns the asset paths it wrote. It checks every file before
 * it writes any, so a failed build leaves no partial public site.
 */
export async function copyStaticPublicPages(root, languages) {
  const definition = await readPublishedDefinition(root);
  const siteLanguages = languages ?? publishedSiteLanguages(definition);
  const conflicts = staticPathConflicts(definition);
  if (conflicts.length > 0) {
    throw new Error(conflicts.join("\n"));
  }
  await verifyPrerenderedPublicPages(root, siteLanguages);
  await assertBuiltFile(root, builtNotFoundPage);

  const written = [];
  for (const { source, target } of publicHtmlFiles(definition, siteLanguages)) {
    await copyToAssets(root, source, target);
    written.push(target);
  }
  await copyToAssets(root, builtNotFoundPage, staticNotFoundPage);
  written.push(staticNotFoundPage);
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const written = await copyStaticPublicPages(appRoot);
  console.log(`Copied ${written.length} static public HTML files.`);
}
