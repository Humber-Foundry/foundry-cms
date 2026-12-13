import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  publicHtmlFiles,
  publishedSiteLanguages,
  verifyPrerenderedPublicPages,
} from "./verify-prerendered-public-pages.mjs";

import { singleLanguageSite } from "../src/site-languages.ts";

const prefixed = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "foundry-prerender-"));
  roots.push(root);
  await mkdir(join(root, "foundry"));
  await mkdir(join(root, ".next/server/app/blog"), { recursive: true });
  await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
    pages: [
      { slug: "" },
      { slug: "about" },
      { slug: "contact" },
      { slug: "index" },
    ],
    blog: { posts: [
      { slug: "first-post", targetVisibility: "public" },
      { slug: "draft-post", targetVisibility: "unpublished" },
    ] },
  }));
  await mkdir(join(root, ".next/server/app/index"));
  for (const path of ["index.html", "about.html", "contact.html", "index/index.html", "blog.html", "blog/first-post.html"]) {
    await writeFile(join(root, ".next/server/app", path), "<html></html>");
  }
  return root;
}

describe("published public HTML", () => {
  it("accepts every published page and post", async () => {
    await expect(verifyPrerenderedPublicPages(await fixture())).resolves.toBe(6);
  });

  it("fails when a published page has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/contact.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("contact.html");
  });

  it("fails when a public post has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/blog/first-post.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("blog/first-post.html");
  });

  it("fails when the page at /index has no HTML file", async () => {
    const root = await fixture();
    await rm(join(root, ".next/server/app/index/index.html"));
    await expect(verifyPrerenderedPublicPages(root)).rejects.toThrow("index/index.html");
  });

  it("gives a site with no language settings the app's single-language settings", () => {
    expect(publishedSiteLanguages({ pages: [] })).toEqual(singleLanguageSite);
  });

  it("reads the language settings a 1.8.0 file stores", () => {
    const languages = { default: "en", available: ["en", "fr"], addressMode: "prefixed" };
    expect(publishedSiteLanguages({ site: { languages }, pages: [] })).toEqual(languages);
  });

  it("checks one home page per language in prefixed mode", async () => {
    const root = await fixture();
    await writeFile(join(root, ".next/server/app/en.html"), "<html></html>");
    await writeFile(join(root, ".next/server/app/fr.html"), "<html></html>");
    await expect(verifyPrerenderedPublicPages(root, prefixed)).resolves.toBe(5);
  });

  it("fails when a language home page has no HTML file", async () => {
    const root = await fixture();
    await writeFile(join(root, ".next/server/app/en.html"), "<html></html>");
    await expect(verifyPrerenderedPublicPages(root, prefixed)).rejects.toThrow("fr.html");
  });
});

describe("public HTML files", () => {
  const definition = {
    pages: [{ slug: "" }, { slug: "about" }],
    blog: { posts: [{ slug: "first-post", targetVisibility: "public" }] },
  };

  it("serves each file at its own path in single mode", () => {
    expect(publicHtmlFiles(definition, publishedSiteLanguages(definition))).toEqual([
      { source: "index.html", target: "index.html" },
      { source: "blog.html", target: "blog.html" },
      { source: "about.html", target: "about.html" },
      { source: "blog/first-post.html", target: "blog/first-post.html" },
    ]);
  });

  it("serves each language home page at /<lang>/ in prefixed mode", () => {
    expect(publicHtmlFiles(definition, prefixed)).toEqual([
      { source: "index.html", target: "index.html" },
      { source: "blog.html", target: "blog.html" },
      { source: "en.html", target: "en/index.html" },
      { source: "fr.html", target: "fr/index.html" },
      { source: "blog/first-post.html", target: "blog/first-post.html" },
    ]);
  });
});
