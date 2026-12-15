import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  publicHtmlFiles,
  publishedSiteLanguages,
  verifyPrerenderedPublicPages,
} from "./verify-prerendered-public-pages.mjs";

import {
  blogIndexPath,
  blogPostPath,
  languageView,
} from "@humber-foundry/site-definition";

import { singleLanguageSite } from "../src/site-languages.ts";
import { publicLanguagePage } from "../src/public-language.ts";
import { twoLanguageSite } from "../src/test-support/two-language-site.ts";
import { siteWithBlog } from "../src/test-support/two-language-blog.ts";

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

/**
 * A prefixed fixture with every file. It has no page at `index`, because
 * schema 1.8.0 refuses that slug (ADR-0056), and a `prefixed` site needs
 * 1.8.0. Each language has its own blog at `/<lang>/blog` (#302).
 */
async function prefixedFixture() {
  const root = await fixture();
  await writeFile(join(root, "foundry/published-site.json"), JSON.stringify({
    pages: [{ slug: "" }, { slug: "about" }, { slug: "contact" }],
    blog: { posts: [{ slug: "first-post", targetVisibility: "public" }] },
  }));
  for (const language of ["en", "fr"]) {
    await writeFile(join(root, `.next/server/app/${language}.html`), "<html></html>");
    await mkdir(join(root, `.next/server/app/${language}`));
    for (const slug of ["about", "contact", "blog"]) {
      await writeFile(join(root, `.next/server/app/${language}/${slug}.html`), "<html></html>");
    }
    await mkdir(join(root, `.next/server/app/${language}/blog`));
    await writeFile(
      join(root, `.next/server/app/${language}/blog/first-post.html`),
      "<html></html>",
    );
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

  it("checks one home page and every page, blog and post per language in prefixed mode", async () => {
    await expect(verifyPrerenderedPublicPages(await prefixedFixture(), prefixed)).resolves.toBe(11);
  });

  it("does not need /blog or /blog/<slug> in prefixed mode", async () => {
    const root = await prefixedFixture();
    await rm(join(root, ".next/server/app/blog.html"));
    await rm(join(root, ".next/server/app/blog"), { recursive: true });
    await expect(verifyPrerenderedPublicPages(root, prefixed)).resolves.toBe(11);
  });

  it("fails when a language blog or post has no HTML file", async () => {
    const root = await prefixedFixture();
    await rm(join(root, ".next/server/app/fr/blog/first-post.html"));
    await expect(verifyPrerenderedPublicPages(root, prefixed)).rejects.toThrow(
      "Missing prerendered public HTML: fr/blog/first-post.html",
    );
    await rm(join(root, ".next/server/app/fr/blog.html"));
    await expect(verifyPrerenderedPublicPages(root, prefixed)).rejects.toThrow(
      "Missing prerendered public HTML: fr/blog.html",
    );
  });

  it("fails when a published language page has no HTML file", async () => {
    const root = await prefixedFixture();
    await rm(join(root, ".next/server/app/fr/contact.html"));
    await expect(verifyPrerenderedPublicPages(root, prefixed)).rejects.toThrow(
      "Missing prerendered public HTML: fr/contact.html",
    );
  });

  it("fails when a language home page has no HTML file", async () => {
    const root = await prefixedFixture();
    await rm(join(root, ".next/server/app/fr.html"));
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

  it("keeps /blog and /blog/<slug> on a single site with a blog word", () => {
    const languages = { ...publishedSiteLanguages(definition), blogWords: { en: "news" } };
    expect(publicHtmlFiles(definition, languages)).toEqual(
      publicHtmlFiles(definition, publishedSiteLanguages(definition)),
    );
  });

  it("serves each language home page at /<lang>/, each page at /<lang>/<slug> and each blog at /<lang>/<blog word> in prefixed mode", () => {
    expect(publicHtmlFiles(definition, prefixed)).toEqual([
      { source: "index.html", target: "index.html" },
      { source: "en.html", target: "en/index.html" },
      { source: "en/about.html", target: "en/about.html" },
      { source: "en/blog.html", target: "en/blog.html" },
      { source: "en/blog/first-post.html", target: "en/blog/first-post.html" },
      { source: "fr.html", target: "fr/index.html" },
      { source: "fr/about.html", target: "fr/about.html" },
      { source: "fr/blog.html", target: "fr/blog.html" },
      { source: "fr/blog/first-post.html", target: "fr/blog/first-post.html" },
    ]);
  });

  it("uses each language's blog word and each post's web address in it, and leaves out a post a language does not show", () => {
    const site = siteWithBlog();
    expect(
      publicHtmlFiles(site, publishedSiteLanguages(site))
        .map(({ target }) => target)
        .filter((target) => /^(en|fr)\/blog/u.test(target)),
    ).toEqual([
      "en/blog.html",
      "en/blog/open-day.html",
      "en/blog/english-only.html",
      "en/blog/untranslated.html",
      "fr/blogue.html",
      "fr/blogue/portes-ouvertes.html",
      "fr/blogue/untranslated.html",
    ]);
  });

  it("lists the same blogs and posts the app links to", () => {
    const site = siteWithBlog();
    const listed = publicHtmlFiles(site, publishedSiteLanguages(site))
      .map(({ target }) => `/${target.replace(/\.html$/u, "")}`)
      .filter((path) => /^\/(en\/blog|fr\/blogue)/u.test(path));
    const linked = site.site.languages.available.flatMap((language) => [
      blogIndexPath(site, language),
      ...languageView(site, language).definition.blog.posts
        .filter((post) => post.targetVisibility === "public")
        .map((post) => blogPostPath(site, language, post.slug)),
    ]);
    expect(listed).toEqual(linked);
  });

  it("uses each page's web address in each language, and leaves out a page a language does not show", () => {
    const site = twoLanguageSite();
    expect(
      publicHtmlFiles(site, publishedSiteLanguages(site))
        .map(({ target }) => target)
        .filter((target) => /^(en|fr)\//u.test(target)),
    ).toEqual([
      "en/index.html",
      "en/about.html",
      "en/team.html",
      "en/blog.html",
      "fr/index.html",
      "fr/a-propos.html",
      "fr/blog.html",
    ]);
  });

  it("lists the same language pages the app prerenders", () => {
    const site = twoLanguageSite();
    const listed = publicHtmlFiles(site, publishedSiteLanguages(site))
      .map(({ source }) => source)
      .filter((source) => source.includes("/") && !/^(en|fr)\/blog/u.test(source));
    const rendered = site.site.languages.available.flatMap((language) =>
      publicLanguagePage(site, language, "").definition.pages
        .filter((page) => page.slug !== "")
        .map((page) => `${language}/${page.slug}.html`),
    );
    expect(listed).toEqual(rendered);
  });
});
