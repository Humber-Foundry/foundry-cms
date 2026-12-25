import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  isSiteDefinition,
  newestBlogPostsFirst,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "./index";

/**
 * The date shown on a blog post (#271, ADR-0077): an optional `publishedOn`,
 * a full date `YYYY-MM-DD` or a month and year `YYYY-MM`, and the newest
 * first order of the public blog.
 */
function post(name: string, publishedOn?: string): BlogPost {
  return {
    id: createBlogPostId(`00000000-0000-4000-8000-${name.padStart(12, "0")}`),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: `post-${name}`,
    title: `Post ${name}`,
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("The day went well."),
    ...(publishedOn === undefined ? {} : { publishedOn }),
  };
}

function siteWith(...posts: ReadonlyArray<BlogPost>): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    blog: { ...referenceSiteDefinition.blog, posts },
  };
}

const order = (posts: ReadonlyArray<BlogPost>) =>
  newestBlogPostsFirst(posts).map(({ slug }) => slug);

describe("the date stored on a blog post", () => {
  it("accepts a full date", () => {
    expect(isSiteDefinition(siteWith(post("1", "2026-12-24")))).toBe(true);
    expect(isSiteDefinition(siteWith(post("1", "2024-02-29")))).toBe(true);
  });

  it("accepts a month and year only", () => {
    expect(isSiteDefinition(siteWith(post("1", "2026-12")))).toBe(true);
  });

  it("refuses a day that does not exist", () => {
    for (const date of ["2026-02-31", "2026-04-31", "2025-02-29"]) {
      expect(isSiteDefinition(siteWith(post("1", date))), date).toBe(false);
    }
  });

  it("refuses a date of another shape", () => {
    for (const date of ["2026-13", "26-12-24", "2026-12-24T00:00", "2026-1-5", ""]) {
      expect(isSiteDefinition(siteWith(post("1", date))), date).toBe(false);
    }
  });

  it("refuses a year that starts with 0", () => {
    for (const date of ["0000-01", "0000-01-01", "0021-05-01"]) {
      expect(isSiteDefinition(siteWith(post("1", date))), date).toBe(false);
    }
  });

  it("accepts the year 1000", () => {
    expect(isSiteDefinition(siteWith(post("1", "1000-01")))).toBe(true);
  });

  it("accepts a post with no date, so a site made before the date still validates", () => {
    expect(isSiteDefinition(siteWith(post("1")))).toBe(true);
  });
});

describe("the newest first order of blog posts", () => {
  it("puts the newest date first", () => {
    expect(
      order([post("1", "2025-03-01"), post("2", "2026-12-24"), post("3", "2026-01-15")]),
    ).toEqual(["post-2", "post-3", "post-1"]);
  });

  it("puts the posts with no date after the dated posts, in stored order", () => {
    expect(
      order([post("1"), post("2", "2025-03-01"), post("3"), post("4", "2026-12-24")]),
    ).toEqual(["post-4", "post-2", "post-1", "post-3"]);
  });

  it("keeps the stored order of two posts with the same date", () => {
    expect(
      order([post("1", "2026-12-24"), post("2", "2026-12-24"), post("3", "2027-01-01")]),
    ).toEqual(["post-3", "post-1", "post-2"]);
  });

  it("sorts a month-only date as the first day of its month", () => {
    expect(
      order([post("1", "2026-11-30"), post("2", "2026-12"), post("3", "2026-12-01"), post("4", "2026-12-02")]),
    ).toEqual(["post-4", "post-2", "post-3", "post-1"]);
  });
});
