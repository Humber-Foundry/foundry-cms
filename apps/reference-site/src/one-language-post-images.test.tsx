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

import { BlogIndex } from "@/components/blog-index";
import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { SiteRenderer } from "@/components/site-renderer";
import { blogPostMetadata } from "@/src/blog-post-page";

/**
 * Issue #374 makes a post's main image description a translatable field. A
 * site with one language must render the same bytes after that change (spec
 * #291, "a one-language site must look the same after each one").
 *
 * The files under `__fixtures__/one-language-post-images/` were written by
 * this test on main before #374 changed any source. The test compares the
 * public HTML of today with them, byte for byte.
 */
function post(
  uuid: string,
  slug: string,
  images: Pick<BlogPost, "mainImage"> &
    Readonly<{ shareImage: BlogPost["seo"]["shareImage"] }>,
): BlogPost {
  return {
    id: createBlogPostId(uuid),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: `Post ${slug}`,
    excerpt: `Summary of ${slug}.`,
    seo: {
      title: "",
      description: "",
      keywords: [],
      shareImage: images.shareImage,
    },
    mainImage: images.mainImage,
    body: createRichTextDocumentFromPlainText("Body."),
  };
}

/** The demo site with posts that use the main image in each way. */
function oneLanguageSite(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    blog: {
      ...referenceSiteDefinition.blog,
      posts: [
        // The card falls back to the main image.
        post("00000000-0000-4000-8000-000000000201", "main-image-only", {
          shareImage: null,
          mainImage: { url: "/foundry-workshop.svg", alt: "A workbench" },
        }),
        // The card shows the share image; the page shows the main image.
        post("00000000-0000-4000-8000-000000000202", "both-images", {
          shareImage: { url: "/foundry-gathering.svg", alt: "A meeting" },
          mainImage: { url: "/foundry-workshop.svg", alt: "A bench" },
        }),
        // An empty description is kept as it is.
        post("00000000-0000-4000-8000-000000000203", "empty-description", {
          shareImage: null,
          mainImage: { url: "/foundry-workshop.svg", alt: "" },
        }),
        post("00000000-0000-4000-8000-000000000204", "no-images", {
          shareImage: null,
          mainImage: null,
        }),
      ],
    },
  };
}

const fixture = (name: string) =>
  `./__fixtures__/one-language-post-images/${name}`;

describe("a one-language site after the main image description became a field", () => {
  const definition = oneLanguageSite();

  it("is one language only", () => {
    expect(definition.site.languages.available).toEqual([
      definition.site.languages.default,
    ]);
  });

  it("renders the same home page bytes", async () => {
    await expect(
      renderToStaticMarkup(
        <SiteRenderer definition={definition} page={homePage(definition)} />,
      ),
    ).toMatchFileSnapshot(fixture("home.html"));
  });

  it("renders the same blog index bytes", async () => {
    await expect(
      renderToStaticMarkup(<BlogIndex definition={definition} />),
    ).toMatchFileSnapshot(fixture("blog-index.html"));
  });

  it.each(definition.blog.posts.map((candidate) => [candidate.slug, candidate]))(
    "renders the same bytes and head for the post %s",
    async (slug, candidate) => {
      await expect(
        renderToStaticMarkup(
          <BlogPostRenderer definition={definition} post={candidate} />,
        ),
      ).toMatchFileSnapshot(fixture(`post-${slug}.html`));
      await expect(
        `${JSON.stringify(blogPostMetadata(definition, candidate), null, 2)}\n`,
      ).toMatchFileSnapshot(fixture(`post-${slug}.head.json`));
    },
  );
});

/**
 * Issue #302: a `single` site always serves `/blog` and `/blog/<slug>`, even
 * when `site.languages.blogWords` has an entry (ADR-0064). The same files
 * prove its bytes do not change.
 */
describe("a one-language site with a blog word", () => {
  const stored = oneLanguageSite();
  const definition: SiteDefinition = {
    ...stored,
    site: {
      ...stored.site,
      languages: { ...stored.site.languages, blogWords: { en: "news" } },
    },
  };

  it("renders the same home page bytes", async () => {
    await expect(
      renderToStaticMarkup(
        <SiteRenderer definition={definition} page={homePage(definition)} />,
      ),
    ).toMatchFileSnapshot(fixture("home.html"));
  });

  it("renders the same blog index bytes", async () => {
    await expect(
      renderToStaticMarkup(<BlogIndex definition={definition} />),
    ).toMatchFileSnapshot(fixture("blog-index.html"));
  });

  it.each(definition.blog.posts.map((candidate) => [candidate.slug, candidate]))(
    "renders the same bytes and head for the post %s",
    async (slug, candidate) => {
      await expect(
        renderToStaticMarkup(
          <BlogPostRenderer definition={definition} post={candidate} />,
        ),
      ).toMatchFileSnapshot(fixture(`post-${slug}.html`));
      await expect(
        `${JSON.stringify(blogPostMetadata(definition, candidate), null, 2)}\n`,
      ).toMatchFileSnapshot(fixture(`post-${slug}.head.json`));
    },
  );
});
