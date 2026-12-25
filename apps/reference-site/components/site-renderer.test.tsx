import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  isBaseSiteDefinition,
  referenceSiteDefinition,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
} from "@humber-foundry/site-definition";

import { SiteRenderer, SiteSection } from "./site-renderer";
import { BlogPostRenderer } from "./blog-post-renderer";

describe("SiteRenderer controlled design projection", () => {
  it("links and renders schema-bound public blog posts", () => {
    const postDefinition = {
      id: createBlogPostId(
        "00000000-0000-4000-8000-000000000007",
      ),
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: "renderer-post",
      title: "Renderer post",
      excerpt: "A public post.",
      seo: {
        title: "Renderer post | Foundry",
        description: "A public post.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Rendered body."),
    };
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      blog: { id: "blog", posts: [postDefinition] },
    };
    const home = renderToStaticMarkup(
      <SiteRenderer definition={definition} page={homePage(definition)} />,
    );
    const post = renderToStaticMarkup(
      <BlogPostRenderer
        definition={definition}
        post={definition.blog.posts[0]!}
      />,
    );

    expect(home).toContain('href="/blog/renderer-post"');
    expect(home).toContain("Renderer post");
    expect(post).toContain("<h1>Renderer post</h1>");
    expect(post).toContain("Rendered body.");

    const unpublishedDefinition: SiteDefinition = {
      ...definition,
      blog: {
        ...definition.blog,
        posts: [{ ...postDefinition, targetVisibility: "unpublished" }],
      },
    };
    const unpublished = renderToStaticMarkup(
      <SiteRenderer
        definition={unpublishedDefinition}
        page={homePage(unpublishedDefinition)}
      />,
    );
    expect(unpublished).not.toContain("/blog/renderer-post");
  });

  it("delivers a page-component gallery photo per delivery mode", () => {
    const storySection: PageSection = {
      id: "section_story",
      type: "registered",
      component: "imageCopyStory",
      props: {
        eyebrow: "Eyebrow",
        title: "Title",
        body: "Body",
        imageSrc: "/api/media/asset_story_photo",
        imageAlt: "A chosen photo",
        imagePosition: "start",
      },
    };
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: [
        { ...homePage(referenceSiteDefinition), sections: [storySection] },
      ],
    };

    const published = renderToStaticMarkup(
      <SiteSection section={storySection} definition={definition} />,
    );
    expect(published).toContain('src="/api/media/asset_story_photo"');

    const preview = renderToStaticMarkup(
      <SiteSection
        section={storySection}
        definition={definition}
        mediaDelivery="authenticated"
        mediaAccessToken="cap-token"
      />,
    );
    expect(preview).toContain(
      "/api/foundry-cms/media?assetId=asset_story_photo&amp;accessToken=cap-token",
    );

    const staticSection: PageSection = {
      ...storySection,
      props: { ...storySection.props, imageSrc: "/foundry-workshop.svg" },
    };
    const staticMarkup = renderToStaticMarkup(
      <SiteSection
        section={staticSection}
        definition={definition}
        mediaDelivery="authenticated"
        mediaAccessToken="cap-token"
      />,
    );
    expect(staticMarkup).toContain('src="/foundry-workshop.svg"');
  });

  it("keeps unpublished post and shell navigation inside an exact preview", () => {
    const unpublishedPost = {
      id: createBlogPostId(
        "00000000-0000-4000-8000-000000000117",
      ),
      revision: 3,
      collectionState: "active" as const,
      targetVisibility: "unpublished" as const,
      slug: "preview-only-post",
      title: "Preview-only post",
      excerpt: "Visible only in the exact draft preview.",
      seo: {
        title: "Preview-only post | Foundry",
        description: "Visible only in the exact draft preview.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Unpublished draft body."),
    };
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      blog: { id: "blog", posts: [unpublishedPost] },
    };
    const previewHome =
      "/__foundry/preview/workspace_preview/3?capability=preview-capability";
    const previewBlog = `${previewHome}#blog_index_title`;

    const home = renderToStaticMarkup(
      <SiteRenderer
        definition={definition}
        page={homePage(definition)}
        homeHref={previewHome}
        blogHref={previewBlog}
      />,
    );
    const post = renderToStaticMarkup(
      <BlogPostRenderer
        definition={definition}
        post={unpublishedPost}
        preview
        homeHref={previewHome}
        blogHref={previewBlog}
      />,
    );

    // The preview shows the home page, so its own anchors jump within the
    // page it is already on instead of reloading the preview address. See
    // ADR-0022.
    expect(home).toContain('href="#section_services"');
    expect(home).toContain(
      'href="/__foundry/preview/workspace_preview/3?capability=preview-capability#blog_index_title"',
    );
    expect(home).not.toContain('href="/"');
    expect(post).toContain("<h1>Preview-only post</h1>");
    expect(post).toContain("Unpublished draft body.");
    expect(post).not.toContain('href="/"');
  });

  it("renders registered tokens and variants as deterministic semantic attributes", () => {
    const result = applySiteDefinitionEdits(referenceSiteDefinition, [
      { path: "design.typography.heading", value: "modern" },
      { path: "design.colour.accent", value: "clay" },
      { path: "design.spacing.section", value: "compact" },
      { path: "design.layout.contentWidth", value: "wide" },
      { path: "section_hero.variant", value: "focused" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const first = renderToStaticMarkup(
      <SiteRenderer
        definition={result.definition}
        page={homePage(result.definition)}
      />,
    );
    const clonedDefinition = structuredClone(result.definition);
    const second = renderToStaticMarkup(
      <SiteRenderer
        definition={clonedDefinition}
        page={homePage(clonedDefinition)}
      />,
    );

    expect(first).toBe(second);
    expect(first).toContain('data-typography-heading="modern"');
    expect(first).toContain('data-colour-accent="clay"');
    expect(first).toContain('data-spacing-section="compact"');
    expect(first).toContain('data-layout-content-width="wide"');
    expect(first).toContain('data-component-variant="focused"');
    expect(first).not.toContain("color:red");
    expect(first).not.toContain("url(https://bad.example)");
  });
});

describe("site renderer media placement", () => {
  it("renders human and MCP revision previews with identical authenticated links", () => {
    const post = {
      id: createBlogPostId(
        "00000000-0000-4000-8000-000000000055",
      ),
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: "same-preview",
      title: "Same preview",
      excerpt: "One canonical revision renderer.",
      seo: {
        title: "Same preview | Foundry",
        description: "One canonical revision renderer.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Canonical preview."),
    };
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          media: [{
            occurrenceId: "occurrence_home_hero",
            revision: 1,
            asset: {
              assetId: "asset_preview_55",
              width: 1600,
              height: 900,
              contentType: "image/png",
            },
            crop: null,
          }],
        },
      ],
      blog: { id: "blog", posts: [post] },
    };
    const previewProps = {
      definition,
      page: homePage(definition),
      mediaDelivery: "authenticated" as const,
      mediaAccessToken: "media-token-55",
      blogPostHref: (slug: string) =>
        `/__foundry/preview/workspace_mcp_55/2/blog/${slug}` +
        "?capability=capability-55&bookmark=bookmark-55",
    };
    const human = renderToStaticMarkup(<SiteRenderer {...previewProps} />);
    const mcp = renderToStaticMarkup(<SiteRenderer {...previewProps} />);

    expect(mcp).toBe(human);
    expect(mcp).toContain(
      "/api/foundry-cms/media?assetId=asset_preview_55&amp;" +
        "accessToken=media-token-55",
    );
    expect(mcp).toContain(
      'href="/__foundry/preview/workspace_mcp_55/2/blog/same-preview?' +
        'capability=capability-55&amp;bookmark=bookmark-55"',
    );
    expect(mcp).not.toContain("/api/media/asset_preview_55");
    expect(mcp).not.toContain('href="/blog/same-preview"');
  });

  it("does not reuse a canonical occurrence on a duplicated component", () => {
    const canonical = homePage(referenceSiteDefinition).sections.find(
      (section) => section.id === "section_hero",
    );
    if (canonical?.type !== "hero") {
      throw new Error("expected_canonical_hero");
    }
    const duplicate = {
      ...structuredClone(canonical),
      id: "section_hero_copy",
    } as PageSection;
    const definition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          media: [
            {
              occurrenceId: "occurrence_home_hero",
              revision: 1,
              asset: {
                assetId: "asset_hero",
                width: 1600,
                height: 900,
                contentType: "image/png",
              },
              crop: null,
            },
          ],
        },
      ],
    } as SiteDefinition;

    const canonicalMarkup = renderToStaticMarkup(
      <SiteSection
        section={canonical}
        definition={definition}
      />,
    );
    const duplicateMarkup = renderToStaticMarkup(
      <SiteSection
        section={duplicate}
        definition={definition}
      />,
    );

    expect(canonicalMarkup).toContain(
      'data-media-occurrence="occurrence_home_hero"',
    );
    expect(duplicateMarkup).not.toContain("data-media-occurrence");
  });
});

/**
 * The reference definition, plus a second page. The published reference
 * content keeps its one page; this fixture adds a second page so a hero or
 * call-to-action button's link to it can be proven.
 */
function withSecondPage(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  const about: SitePage = {
    id: "page_about",
    slug: "about",
    title: "About",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    sections: [],
  };
  return { ...referenceSiteDefinition, pages: [home, about] };
}

describe("hero and call-to-action buttons render every SiteHref, not only #anchor and mailto:", () => {
  it("resolves a hero button's page: link to the target page's path", () => {
    const definition = withSecondPage();
    const home = homePage(definition);
    const hero = home.sections.find((section) => section.type === "hero");
    if (hero?.type !== "hero") throw new Error("expected_home_hero");
    const withPageLink: SiteDefinition = {
      ...definition,
      pages: [
        {
          ...home,
          sections: home.sections.map((section) =>
            section.id === hero.id
              ? { ...hero, primaryAction: { ...hero.primaryAction, href: "page:page_about" as SiteHref } }
              : section,
          ),
        },
        definition.pages[1]!,
      ],
    };

    const markup = renderToStaticMarkup(
      <SiteRenderer definition={withPageLink} page={homePage(withPageLink)} />,
    );

    expect(markup).toContain(`href="/about"`);
  });

  it("resolves a call-to-action button's page: link to the target page's path", () => {
    const definition = withSecondPage();
    const home = homePage(definition);
    const cta = home.sections.find((section) => section.type === "callToAction");
    if (cta?.type !== "callToAction") throw new Error("expected_home_cta");
    const withPageLink: SiteDefinition = {
      ...definition,
      pages: [
        {
          ...home,
          sections: home.sections.map((section) =>
            section.id === cta.id
              ? { ...cta, action: { ...cta.action, href: "page:page_about" as SiteHref } }
              : section,
          ),
        },
        definition.pages[1]!,
      ],
    };

    const markup = renderToStaticMarkup(
      <SiteRenderer definition={withPageLink} page={homePage(withPageLink)} />,
    );

    expect(markup).toContain(`href="/about"`);
  });

  it("refuses a hero or call-to-action link to a page id that does not exist", () => {
    const definition = withSecondPage();
    const home = homePage(definition);
    const hero = home.sections.find((section) => section.type === "hero");
    if (hero?.type !== "hero") throw new Error("expected_home_hero");
    const withDanglingLink: SiteDefinition = {
      ...definition,
      pages: [
        {
          ...home,
          sections: home.sections.map((section) =>
            section.id === hero.id
              ? {
                  ...hero,
                  secondaryAction: {
                    ...hero.secondaryAction,
                    href: "page:page_missing" as SiteHref,
                  },
                }
              : section,
          ),
        },
        definition.pages[1]!,
      ],
    };

    expect(isBaseSiteDefinition(withDanglingLink)).toBe(false);
  });
});

describe("SiteRenderer photo loading", () => {
  function photoBand(id: string): PageSection {
    return {
      id,
      type: "registered",
      component: "photoBand",
      props: {
        imageSrc: `/api/media/asset_${id}`,
        imageAlt: "A photo",
        caption: "Caption",
      },
    };
  }

  function photoStory(id: string): PageSection {
    return {
      id,
      type: "registered",
      component: "imageCopyStory",
      props: {
        eyebrow: "Eyebrow",
        title: "Title",
        body: "Body",
        imageSrc: `/api/media/asset_${id}`,
        imageAlt: "A photo",
        imagePosition: "start",
      },
    };
  }

  function referenceSection(predicate: (section: PageSection) => boolean) {
    const section = homePage(referenceSiteDefinition).sections.find(predicate);
    if (section === undefined) throw new Error("expected_reference_section");
    return section;
  }

  const heroPhoto = {
    occurrenceId: "occurrence_home_hero",
    revision: 1,
    asset: {
      assetId: "asset_hero",
      width: 1600,
      height: 900,
      contentType: "image/png",
    },
    crop: null,
  };

  /** Each drawn photo's asset id, with how it loads. */
  function loadingByAsset(
    sections: PageSection[],
    media: readonly unknown[] = [],
    posts: readonly unknown[] = [],
  ): Record<string, string> {
    const definition = {
      ...referenceSiteDefinition,
      blog: { ...referenceSiteDefinition.blog, posts },
      pages: [{ ...homePage(referenceSiteDefinition), sections, media }],
    } as SiteDefinition;
    const markup = renderToStaticMarkup(
      <SiteRenderer definition={definition} page={homePage(definition)} />,
    );
    const result: Record<string, string> = {};
    for (const [tag] of markup.matchAll(/<img [^>]*>/gu)) {
      const asset = /asset_[a-z0-9_]+/u.exec(tag)?.[0] ?? tag;
      result[asset] = /loading="lazy"/u.test(tag) ? "lazy" : "eager";
    }
    return result;
  }

  it("loads the photo of a first-section photo band at once, and later photos lazily", () => {
    expect(
      loadingByAsset([
        photoBand("section_band_top"),
        photoStory("section_story"),
        photoBand("section_band_low"),
      ]),
    ).toEqual({
      asset_section_band_top: "eager",
      asset_section_story: "lazy",
      asset_section_band_low: "lazy",
    });
  });

  it("loads the first photo at once when the first section has no photo", () => {
    expect(
      loadingByAsset([
        referenceSection((section) => section.type === "services"),
        photoStory("section_story"),
        photoBand("section_band_low"),
      ]),
    ).toEqual({ asset_section_story: "eager", asset_section_band_low: "lazy" });
  });

  it("loads a first-section hero photo at once, and the photo band below it lazily", () => {
    expect(
      loadingByAsset(
        [
          referenceSection((section) => section.id === "section_hero"),
          photoBand("section_band_low"),
        ],
        [heroPhoto],
      ),
    ).toEqual({ asset_hero: "eager", asset_section_band_low: "lazy" });
  });

  const servicesPhoto = {
    ...heroPhoto,
    occurrenceId: "occurrence_home_detail",
    asset: { ...heroPhoto.asset, assetId: "asset_detail" },
  };

  it("loads a first-section services photo at once", () => {
    expect(
      loadingByAsset(
        [
          referenceSection((section) => section.id === "section_services"),
          photoBand("section_band_low"),
        ],
        [servicesPhoto],
      ),
    ).toEqual({ asset_detail: "eager", asset_section_band_low: "lazy" });
  });

  it("treats a services photo after a hero with no photo as the first photo", () => {
    expect(
      loadingByAsset(
        [
          referenceSection((section) => section.id === "section_hero"),
          referenceSection((section) => section.id === "section_services"),
          photoBand("section_band_low"),
        ],
        [servicesPhoto],
      ),
    ).toEqual({ asset_detail: "eager", asset_section_band_low: "lazy" });
  });

  it("loads a photo in a first-section call to action at once", () => {
    const callToAction = referenceSection(
      (section) => section.type === "callToAction",
    );
    if (callToAction.type !== "callToAction") throw new Error("expected_call_to_action");
    const withPhoto: PageSection = {
      ...callToAction,
      body: {
        ...callToAction.body,
        children: [
          ...callToAction.body.children,
          { type: "image" as const, src: "/api/media/asset_body", alt: "A photo" },
        ],
      },
    };
    expect(
      loadingByAsset([withPhoto, photoBand("section_band_low")]),
    ).toEqual({ asset_body: "eager", asset_section_band_low: "lazy" });
  });

  function postWithPhoto(index: number) {
    return {
      id: createBlogPostId(`2750a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a${index.toString().padStart(2, "0")}`),
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: `photo-post-${index}`,
      title: `Photo post ${index}`,
      excerpt: "A public post.",
      seo: { title: "Post", description: "A public post.", keywords: [], shareImage: null },
      mainImage: { url: `/api/media/asset_card_${index}`, alt: "" },
      body: createRichTextDocumentFromPlainText("Body."),
    };
  }

  it("loads the first post card photo at once when no section draws a photo", () => {
    expect(
      loadingByAsset(
        [referenceSection((section) => section.id === "section_hero")],
        [],
        [postWithPhoto(1), postWithPhoto(2)],
      ),
    ).toEqual({ asset_card_1: "eager", asset_card_2: "lazy" });
  });

  it("loads every post card lazily when a section draws a photo", () => {
    expect(
      loadingByAsset([photoBand("section_band_top")], [], [postWithPhoto(1), postWithPhoto(2)]),
    ).toEqual({ asset_section_band_top: "eager", asset_card_1: "lazy", asset_card_2: "lazy" });
  });

  it("loads the band at once when the first section is a hero with no photo", () => {
    expect(
      loadingByAsset([
        referenceSection((section) => section.id === "section_hero"),
        photoBand("section_band_low"),
        photoBand("section_band_lower"),
      ]),
    ).toEqual({
      asset_section_band_low: "eager",
      asset_section_band_lower: "lazy",
    });
  });
});

describe("BlogPostRenderer photo loading", () => {
  function articleLoading(mainImage: { url: string; alt: string } | null): Record<string, string> {
    const post = {
      id: createBlogPostId("2750a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a99"),
      revision: 1,
      collectionState: "active" as const,
      targetVisibility: "public" as const,
      slug: "body-photos",
      title: "Body photos",
      excerpt: "A public post.",
      seo: { title: "Post", description: "A public post.", keywords: [], shareImage: null },
      mainImage,
      body: {
        ...createRichTextDocumentFromPlainText("Body."),
        children: [
          ...createRichTextDocumentFromPlainText("Body.").children,
          { type: "image" as const, src: "/api/media/asset_body_one", alt: "" },
          { type: "image" as const, src: "/api/media/asset_body_two", alt: "" },
        ],
      },
    };
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      blog: { id: "blog", posts: [post] },
    };
    const markup = renderToStaticMarkup(
      <BlogPostRenderer definition={definition} post={definition.blog.posts[0]!} />,
    );
    const result: Record<string, string> = {};
    for (const [tag] of markup.matchAll(/<img [^>]*>/gu)) {
      const asset = /asset_[a-z_]+/u.exec(tag)?.[0] ?? tag;
      result[asset] = /loading="lazy"/u.test(tag) ? "lazy" : "eager";
    }
    return result;
  }

  it("loads the main image at once, and every body photo lazily", () => {
    expect(articleLoading({ url: "/api/media/asset_main", alt: "" })).toEqual({
      asset_main: "eager",
      asset_body_one: "lazy",
      asset_body_two: "lazy",
    });
  });

  it("loads the first body photo at once when the post has no main image", () => {
    expect(articleLoading(null)).toEqual({ asset_body_one: "eager", asset_body_two: "lazy" });
  });
});

/**
 * Issue #522: one section that fails its check must not take down the page
 * editor. On an editing surface the section draws a placeholder. The public
 * site and the exact preview still refuse to draw it.
 *
 * A stored draft can hold a section that fails its check: a draft in the
 * installed schema version is loaded with no section check, so a section
 * that was valid when it was saved fails after a developer changes its
 * component's registration. The tests build the failing section by hand
 * to stand for that case.
 */
describe("a section that fails its check", () => {
  const unavailable =
    "This section cannot be shown. Something in it is missing or not allowed. The rest of the page still works.";
  const home = homePage(referenceSiteDefinition);
  const hero = home.sections.find((section) => section.id === "section_hero");
  if (hero === undefined || hero.type !== "hero") {
    throw new Error("The reference home page has no hero section.");
  }
  const heroTitle = hero.title;
  // The section check refuses a blank title.
  const blankHero: PageSection = { ...hero, title: "   " };
  const withBlankHero: SiteDefinition = {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === home.id
        ? {
            ...page,
            sections: page.sections.map((section) =>
              section.id === hero.id ? blankHero : section,
            ),
          }
        : page,
    ),
  };

  it("draws a placeholder on an editing surface, and no part of the section", () => {
    const markup = renderToStaticMarkup(
      <SiteSection
        section={blankHero}
        definition={withBlankHero}
        editingSurface
      />,
    );
    expect(markup).toContain(unavailable);
    expect(markup).toContain('data-section-unavailable="section_hero"');
    expect(markup).not.toContain(heroTitle);
    expect(markup).not.toContain(hero.summary);
    // The placeholder offers nothing that changes data.
    expect(markup).not.toMatch(/<(button|input|textarea|select|form|a)\b/u);
    // The technical reason is not on the screen.
    expect(markup).not.toContain("page_component_renderer_unregistered");
    expect(markup).not.toContain("Enter at least one visible character.");
  });

  // This passes before #522 too. It guards the behaviour of the public site
  // and the exact preview, which must not change.
  it("is still refused on the public site and in the exact preview", () => {
    expect(() =>
      renderToStaticMarkup(
        <SiteSection section={blankHero} definition={withBlankHero} />,
      ),
    ).toThrow(
      'page_component_renderer_unregistered:{"section_hero.title":"Enter at least one visible character."}',
    );
    expect(() =>
      renderToStaticMarkup(
        <SiteRenderer definition={withBlankHero} page={homePage(withBlankHero)} />,
      ),
    ).toThrow("page_component_renderer_unregistered");
  });

  it("leaves the other sections of the page drawn on an editing surface", () => {
    const markup = renderToStaticMarkup(
      <SiteRenderer
        definition={withBlankHero}
        page={homePage(withBlankHero)}
        editingSurface
      />,
    );
    expect(markup.split(unavailable)).toHaveLength(2);
    const others = home.sections.filter((section) => section.id !== hero.id);
    expect(others.length).toBeGreaterThan(0);
    for (const section of others) {
      expect(markup, section.id).toContain(`id="${section.id}"`);
    }
  });
});
