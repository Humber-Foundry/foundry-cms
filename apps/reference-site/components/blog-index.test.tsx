import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { postGridPhotoSizes, PublicBlogPostList } from "./blog-index";
import type { BlogPost } from "@humber-foundry/site-definition";

function post(index: number): BlogPost {
  return {
    id: `2750a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a${index.toString().padStart(2, "0")}`,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: `post-${index}`,
    title: `Post ${index}`,
    excerpt: "Excerpt",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: { url: `/api/media/asset_post_${index}`, alt: "" },
    body: { version: "1.0.0", type: "document", children: [] },
  } as unknown as BlogPost;
}

describe("post card photo sizes", () => {
  it("is the full width for one post, because the one card fills the grid", () => {
    expect(postGridPhotoSizes(1)).toBe("100vw");
  });

  it("names each column count the grid can fit for that many posts", () => {
    // A column is at least 16rem (256px) with a 2rem (32px) gap, so n
    // columns fit from 288n - 32 pixels.
    expect(postGridPhotoSizes(2)).toBe("(min-width: 544px) 50vw, 100vw");
    expect(postGridPhotoSizes(3)).toBe(
      "(min-width: 832px) 34vw, (min-width: 544px) 50vw, 100vw",
    );
  });

  it("stops at six columns", () => {
    expect(postGridPhotoSizes(40).startsWith("(min-width: 1696px) 17vw, ")).toBe(true);
  });
});

describe("PublicBlogPostList", () => {
  it("loads the first card at once at the top of the blog page", () => {
    const markup = renderToStaticMarkup(
      <PublicBlogPostList posts={[post(1), post(2)]} postHref={() => "/"} headingTag="h2" placement="blogPage" />,
    );
    expect(markup.match(/loading="lazy"/gu)).toHaveLength(1);
    expect(markup.match(/sizes="100vw"/gu)).toHaveLength(2);
  });

  it("loads every card lazily in the home page grid, sized by its columns", () => {
    const markup = renderToStaticMarkup(
      <PublicBlogPostList posts={[post(1), post(2)]} postHref={() => "/"} headingTag="h3" placement="homeSection" />,
    );
    expect(markup.match(/loading="lazy"/gu)).toHaveLength(2);
    expect(markup).toContain('sizes="(min-width: 544px) 50vw, 100vw"');
  });
});
