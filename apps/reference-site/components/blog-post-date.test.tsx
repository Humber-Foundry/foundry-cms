import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { BlogIndex, LanguageBlogIndex, publicBlogPosts } from "@/components/blog-index";
import { BlogPostDate } from "@/components/blog-post-date";
import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { SiteRenderer } from "@/components/site-renderer";
import { blogPostMetadata } from "@/src/blog-post-page";
import {
  languageBlogPostMetadata,
  publicLanguageBlogIndex,
} from "@/src/public-language";

/**
 * The date shown on a blog post on the public site (#271, ADR-0077): a
 * `<time datetime>` in the words of the page language, the newest post
 * first, and `article:published_time` for a full date only.
 */
function post(name: string, publishedOn?: string): BlogPost {
  return {
    id: createBlogPostId(`00000000-0000-4000-8000-${name.padStart(12, "0")}`),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: `post-${name}`,
    title: `Post ${name}`,
    excerpt: `Summary of post ${name}.`,
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("Body."),
    ...(publishedOn === undefined ? {} : { publishedOn }),
  };
}

function siteWith(...posts: ReadonlyArray<BlogPost>): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    blog: { ...referenceSiteDefinition.blog, posts },
  };
}

function frenchSiteWith(...posts: ReadonlyArray<BlogPost>): SiteDefinition {
  const site = siteWith(...posts);
  return {
    ...site,
    site: {
      ...site.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
}

/** The markup, with the time attribute in one spelling whatever React writes. */
const html = (element: ReactElement) =>
  renderToStaticMarkup(element).replace(/ datetime="/giu, ' datetime="');

const date = (publishedOn: string | undefined, language: string) =>
  html(<BlogPostDate publishedOn={publishedOn} language={language} />);

const publishedTime = (metadata: { openGraph?: unknown }) =>
  (metadata.openGraph as { publishedTime?: string } | undefined)?.publishedTime;

describe("the date shown on a blog post", () => {
  it("shows a full date in a time element", () => {
    expect(date("2026-12-24", "en")).toBe(
      '<time class="blog-post-date" datetime="2026-12-24">December 24, 2026</time>',
    );
  });

  it("shows a month-only date with no day", () => {
    expect(date("2026-12", "en")).toBe(
      '<time class="blog-post-date" datetime="2026-12">December 2026</time>',
    );
  });

  it("shows nothing for a post with no date", () => {
    expect(date(undefined, "en")).toBe("");
  });

  it("shows the first day of a month as that day, in the words of the language", () => {
    expect(date("2026-03-01", "en")).toContain(">March 1, 2026<");
    // French writes the first day of a month as "1er", and only that day.
    expect(date("2026-03-01", "fr")).toContain(">1er mars 2026<");
    expect(date("2026-03-01", "fr-CA")).toContain(">1er mars 2026<");
    expect(date("2026-03-02", "fr")).toContain(">2 mars 2026<");
    expect(date("2026-03-01", "fr")).toContain('datetime="2026-03-01"');
  });

  it("shows each card's date in the blog list, newest first", () => {
    const markup = html(
      <BlogIndex
        definition={siteWith(post("1", "2025-03-01"), post("2"), post("3", "2026-12-24"))}
      />,
    );
    expect([...markup.matchAll(/>Post (\d)</gu)].map(([, name]) => name)).toEqual([
      "3",
      "1",
      "2",
    ]);
    expect(markup).toContain('datetime="2026-12-24">December 24, 2026</time>');
    expect(markup).toContain('datetime="2025-03-01">March 1, 2025</time>');
    expect(markup.match(/<time /gu)).toHaveLength(2);
  });

  it("shows each card's date in the home page's Latest posts", () => {
    const site = siteWith(post("1", "2026-12-24"));
    const markup = html(<SiteRenderer definition={site} page={homePage(site)} />);
    expect(markup).toContain('datetime="2026-12-24">December 24, 2026</time>');
  });

  it("keeps the stored order of the blog list on a site where no post has a date", () => {
    const listed = publicBlogPosts(siteWith(post("3"), post("1"), post("2")));
    expect(listed.map(({ slug }) => slug)).toEqual(["post-3", "post-1", "post-2"]);
  });

  it("shows the date in the words of the page language on a language blog", () => {
    const site = frenchSiteWith(post("1", "2026-03-01"));
    const blog = publicLanguageBlogIndex(site, "fr");
    if (blog === null) throw new Error("the French blog is missing");
    const markup = html(
      <LanguageBlogIndex
        definition={blog.definition}
        language="fr"
        publicLanguage={blog.publicLanguage}
      />,
    );
    expect(markup).toContain('datetime="2026-03-01">1er mars 2026</time>');
  });

  it("shows the date on the post page", () => {
    const shown = post("1", "2026-12-24");
    const markup = html(
      <BlogPostRenderer definition={siteWith(shown)} post={shown} />,
    );
    expect(markup).toContain('datetime="2026-12-24">December 24, 2026</time>');
  });
});

describe("article:published_time in the head of a post", () => {
  it("is the full date on a site with one language", () => {
    const shown = post("1", "2026-12-24");
    expect(publishedTime(blogPostMetadata(siteWith(shown), shown))).toBe("2026-12-24");
  });

  it("is the full date on a site with language addresses", () => {
    const shown = post("1", "2026-12-24");
    expect(
      publishedTime(languageBlogPostMetadata(frenchSiteWith(shown), "fr", shown.id)),
    ).toBe("2026-12-24");
  });

  it("is left out for a month-only date and for no date", () => {
    for (const shown of [post("1", "2026-12"), post("2")]) {
      expect(publishedTime(blogPostMetadata(siteWith(shown), shown))).toBeUndefined();
      expect(
        publishedTime(languageBlogPostMetadata(frenchSiteWith(shown), "fr", shown.id)),
      ).toBeUndefined();
    }
  });
});
