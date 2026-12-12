import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { publishStaticPublicPages } from "./publish-static-public-pages.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const builtFiles = [
  "index.html",
  "about.html",
  "contact.html",
  "blog.html",
  "blog/first-post.html",
  "_not-found.html",
];

async function fixture({
  pages = [{ slug: "" }, { slug: "about" }, { slug: "contact" }],
  posts = [
    { slug: "first-post", targetVisibility: "public" },
    { slug: "draft-post", targetVisibility: "unpublished" },
  ],
  files = builtFiles,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "foundry-static-"));
  roots.push(root);
  await mkdir(join(root, "foundry"));
  await mkdir(join(root, ".next/server/app/blog"), { recursive: true });
  await mkdir(join(root, ".open-next/assets/_next"), { recursive: true });
  await writeFile(
    join(root, "foundry/published-site.json"),
    JSON.stringify({ pages, blog: { posts } }),
  );
  for (const path of files) {
    await mkdir(join(root, ".next/server/app", path, ".."), { recursive: true });
    await writeFile(join(root, ".next/server/app", path), `<html>${path}</html>`);
  }
  return root;
}

function asset(root, path) {
  return readFile(join(root, ".open-next/assets", path), "utf8");
}

describe("static public output", () => {
  it("copies every published page and public post to its public path", async () => {
    const root = await fixture();

    await expect(publishStaticPublicPages(root)).resolves.toEqual([
      "index.html",
      "blog.html",
      "about.html",
      "contact.html",
      "blog/first-post.html",
      "404.html",
    ]);

    expect(await asset(root, "index.html")).toBe("<html>index.html</html>");
    expect(await asset(root, "about.html")).toBe("<html>about.html</html>");
    expect(await asset(root, "blog.html")).toBe("<html>blog.html</html>");
    expect(await asset(root, "blog/first-post.html")).toBe(
      "<html>blog/first-post.html</html>",
    );
    await expect(asset(root, "blog/draft-post.html")).rejects.toThrow();
  });

  it("writes the site's not-found page as 404.html", async () => {
    const root = await fixture();
    await publishStaticPublicPages(root);
    expect(await asset(root, "404.html")).toBe("<html>_not-found.html</html>");
  });

  it("fails when a published page has no HTML file", async () => {
    const root = await fixture({
      files: builtFiles.filter((path) => path !== "contact.html"),
    });
    await expect(publishStaticPublicPages(root)).rejects.toThrow("contact.html");
    await expect(asset(root, "index.html")).rejects.toThrow();
  });

  it("fails when the not-found page has no HTML file", async () => {
    const root = await fixture({
      files: builtFiles.filter((path) => path !== "_not-found.html"),
    });
    await expect(publishStaticPublicPages(root)).rejects.toThrow("_not-found.html");
  });

  it("fails and names the page when a page uses the slug index", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { slug: "index" }],
      files: [...builtFiles, "index/index.html"],
    });
    await expect(publishStaticPublicPages(root)).rejects.toThrow(
      /page "index".*redirects \/index to \//su,
    );
  });

  it("fails and names the page when a page uses the slug 404", async () => {
    const root = await fixture({
      pages: [{ slug: "" }, { slug: "404" }],
      files: [...builtFiles, "404.html"],
    });
    await expect(publishStaticPublicPages(root)).rejects.toThrow(
      /page "404".*not-found page/su,
    );
  });

  it("fails and names the post when a public post uses the slug index", async () => {
    const root = await fixture({
      posts: [{ slug: "index", targetVisibility: "public" }],
      files: [...builtFiles, "blog/index.html"],
    });
    await expect(publishStaticPublicPages(root)).rejects.toThrow(
      /post "index".*redirects \/blog\/index to \/blog\//su,
    );
  });

  it("allows an unpublished post with the slug index", async () => {
    const root = await fixture({
      posts: [{ slug: "index", targetVisibility: "unpublished" }],
      files: builtFiles.filter((path) => path !== "blog/first-post.html"),
    });
    await expect(publishStaticPublicPages(root)).resolves.toContain("404.html");
  });
});

describe("build scripts", () => {
  const workerBuild =
    "opennextjs-cloudflare build && node scripts/publish-static-public-pages.mjs";

  it("runs the static publish step right after every Worker build", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    const workerBuilds = Object.entries(packageJson.scripts).filter(([, script]) =>
      script.includes("opennextjs-cloudflare build"),
    );
    expect(workerBuilds.map(([name]) => name).sort()).toEqual([
      "cloudflare:build",
      "deploy",
      "preview",
      "provision:deployment-baseline",
    ]);
    for (const [, script] of workerBuilds) {
      expect(script.split("opennextjs-cloudflare build").length).toBe(2);
      expect(script).toContain(workerBuild);
    }
  });
});
