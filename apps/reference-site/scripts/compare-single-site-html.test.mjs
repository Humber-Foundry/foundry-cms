import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { compareBuiltHtml, normalizeBuiltHtml } from "./compare-single-site-html.mjs";

const folders = [];

/** A folder of built pages: `files` maps a relative path to its HTML. */
function builtPages(files) {
  const root = mkdtempSync(join(tmpdir(), "compare-single-site-html-test-"));
  folders.push(root);
  for (const [path, html] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), html);
  }
  return root;
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("normalizeBuiltHtml", () => {
  it("replaces the build id and each hashed asset path", () => {
    expect(
      normalizeBuiltHtml(
        '<script src="/_next/static/chunks/a1b2.js"></script>["abc123",{"b":"abc123"}]',
        "abc123",
      ),
    ).toBe('<script src="/_next/static/ASSET"></script>["BUILD_ID",{"b":"BUILD_ID"}]');
  });
});

describe("compareBuiltHtml", () => {
  it("finds two builds equal when only the build id and asset hashes differ", () => {
    const base = builtPages({
      "index.html": '<p>Home</p><script src="/_next/static/chunks/old.js"></script>"one"',
      "blog/hello.html": "<p>Hello</p>",
    });
    const head = builtPages({
      "index.html": '<p>Home</p><script src="/_next/static/chunks/new.js"></script>"two"',
      "blog/hello.html": "<p>Hello</p>",
    });
    const result = compareBuiltHtml({ pages: base, buildId: "one" }, { pages: head, buildId: "two" });
    expect(result.sameList).toBe(true);
    expect(result.files).toEqual([
      { file: "blog/hello.html", equal: true },
      { file: "index.html", equal: true },
    ]);
  });

  it("reports a changed page, a missing page and an added page", () => {
    const base = builtPages({ "index.html": "<p>Home</p>", "about.html": "<p>About</p>" });
    const head = builtPages({ "index.html": '<p lang="en">Home</p>', "team.html": "<p>Team</p>" });
    const result = compareBuiltHtml({ pages: base, buildId: "x" }, { pages: head, buildId: "x" });
    expect(result.sameList).toBe(false);
    expect(result.files).toEqual([
      { file: "about.html", equal: false },
      { file: "index.html", equal: false },
      { file: "team.html", equal: false },
    ]);
  });
});
