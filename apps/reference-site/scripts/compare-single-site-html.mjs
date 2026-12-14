#!/usr/bin/env node
/**
 * Checks that a `single` site gets the same prerendered HTML from two
 * commits (ADR-0061). It is run by hand, because it makes two full builds:
 *
 *   node apps/reference-site/scripts/compare-single-site-html.mjs <base> [<head>]
 *
 * Run it from a clone of foundry-cms. `<head>` defaults to `HEAD`.
 *
 * For each commit, the script:
 * 1. adds a detached Git worktree in a new temporary folder;
 * 2. writes the one-language fixture
 *    `apps/reference-site/src/test-support/single-language-site-with-posts.json`,
 *    taken from `<head>`, as `apps/reference-site/foundry/published-site.json`;
 * 3. runs `npm ci` and `npm run build`.
 *
 * Then it compares every `.html` file under
 * `apps/reference-site/.next/server/app`. Before it compares, it removes the
 * two values that change on every build (`normalizeBuiltHtml`):
 * - the build id (the text of `.next/BUILD_ID`) becomes `BUILD_ID`;
 * - each hashed path under `/_next/static/` becomes `/_next/static/ASSET`.
 *
 * It prints one line per file, `equal` or `DIFFERENT`, and exits with 1 when
 * a file or the file list is different. It removes its worktrees at the end.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const singleSiteFixture =
  "apps/reference-site/src/test-support/single-language-site-with-posts.json";
const publishedSite = "apps/reference-site/foundry/published-site.json";
const builtApp = "apps/reference-site/.next";

/** The HTML of one built file, with the build id and hashed asset paths replaced. */
export function normalizeBuiltHtml(html, buildId) {
  return html
    .split(buildId)
    .join("BUILD_ID")
    .replace(/\/_next\/static\/[^"\\ ]+/gu, "/_next/static/ASSET");
}

/** Every `.html` file under `root`, as sorted paths relative to it. */
export function htmlFiles(root) {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return name.endsWith(".html") ? [relative(root, path)] : [];
    });
  return walk(root).sort();
}

/**
 * Compares the built HTML of two checkouts. `base` and `head` are each
 * `{ pages, buildId }`: the folder of prerendered pages and the build id.
 * It returns the file lists and, for each file in either list, whether the
 * two are equal. A file in only one list is not equal.
 */
export function compareBuiltHtml(base, head) {
  const baseFiles = htmlFiles(base.pages);
  const headFiles = htmlFiles(head.pages);
  const sameList = JSON.stringify(baseFiles) === JSON.stringify(headFiles);
  const allFiles = [...new Set([...baseFiles, ...headFiles])].sort();
  const files = allFiles.map((file) => ({
    file,
    equal:
      baseFiles.includes(file) &&
      headFiles.includes(file) &&
      normalizeBuiltHtml(readFileSync(join(base.pages, file), "utf8"), base.buildId) ===
        normalizeBuiltHtml(readFileSync(join(head.pages, file), "utf8"), head.buildId),
  }));
  return { baseFiles, headFiles, sameList, files };
}

function build(folder, rev, fixture) {
  execFileSync("git", ["worktree", "add", "--detach", folder, rev], { stdio: "ignore" });
  writeFileSync(join(folder, publishedSite), fixture);
  execFileSync("npm", ["ci"], { cwd: folder, stdio: "ignore" });
  execFileSync("npm", ["run", "build"], { cwd: folder, stdio: "inherit" });
  return {
    pages: join(folder, builtApp, "server/app"),
    buildId: readFileSync(join(folder, builtApp, "BUILD_ID"), "utf8").trim(),
  };
}

function main([baseRev, headRev = "HEAD"]) {
  if (baseRev === undefined) {
    console.error("usage: compare-single-site-html.mjs <base> [<head>]");
    return 2;
  }
  const fixture = execFileSync("git", ["show", `${headRev}:${singleSiteFixture}`]);
  const out = mkdtempSync(join(tmpdir(), "compare-single-site-html-"));
  const folders = { base: join(out, "base"), head: join(out, "head") };
  try {
    const result = compareBuiltHtml(
      build(folders.base, baseRev, fixture),
      build(folders.head, headRev, fixture),
    );
    if (!result.sameList) {
      console.log("DIFFERENT file lists", result.baseFiles, result.headFiles);
    }
    for (const { file, equal } of result.files) {
      console.log(`${file}: ${equal ? "equal" : "DIFFERENT"}`);
    }
    return result.sameList && result.files.every(({ equal }) => equal) ? 0 : 1;
  } finally {
    for (const folder of Object.values(folders)) {
      try {
        execFileSync("git", ["worktree", "remove", "--force", folder], { stdio: "ignore" });
      } catch {
        // The worktree was not added.
      }
    }
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
