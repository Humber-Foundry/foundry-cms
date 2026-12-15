import { describe, expect, it } from "vitest";

import {
  homePage,
  setTranslation,
  RICH_TEXT_VERSION,
  createBlogPostId,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "./index";
import {
  mediaAssetIdFromPublishedPath,
  mediaImageSrc,
  resolveMediaImageSrc,
  siteDefinitionMediaAssetIds,
  siteDefinitionReferencedMediaAssetIds,
} from "./media-references";

function withSections(
  sections: SiteDefinition["pages"][number]["sections"],
): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    pages: [{ ...homePage(referenceSiteDefinition), sections }],
  };
}

function postWithImages(
  overrides: Partial<BlogPost> = {},
): BlogPost {
  return {
    id: createBlogPostId("11111111-1111-4111-8111-111111111111"),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: "images",
    title: "Images",
    excerpt: "A post with photos.",
    seo: {
      title: "",
      description: "",
      keywords: [],
      shareImage: { url: "/api/media/asset_thumbnail", alt: "Card" },
    },
    mainImage: { url: "/api/media/asset_main", alt: "Header" },
    body: {
      version: RICH_TEXT_VERSION,
      type: "document",
      children: [
        { type: "image", src: "/api/media/asset_inline", alt: "In body" },
      ],
    },
    ...overrides,
  };
}

function withPosts(posts: ReadonlyArray<BlogPost>): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    blog: { ...referenceSiteDefinition.blog, posts },
  };
}

describe("mediaAssetIdFromPublishedPath", () => {
  it("reads the asset id from a published media path", () => {
    expect(mediaAssetIdFromPublishedPath("/api/media/asset_photo_1")).toBe(
      "asset_photo_1",
    );
  });

  it("decodes a percent-encoded asset id", () => {
    expect(
      mediaAssetIdFromPublishedPath(
        `/api/media/${encodeURIComponent("asset id")}`,
      ),
    ).toBe("asset id");
  });

  it("returns null for a static path or external URL", () => {
    expect(mediaAssetIdFromPublishedPath("/foundry-workshop.svg")).toBeNull();
    expect(
      mediaAssetIdFromPublishedPath("https://example.com/a.png"),
    ).toBeNull();
    expect(mediaAssetIdFromPublishedPath("/api/media/a/b")).toBeNull();
  });
});

describe("mediaImageSrc", () => {
  it("stores a chosen gallery photo as its published media path", () => {
    expect(mediaImageSrc("asset_photo_1")).toBe("/api/media/asset_photo_1");
  });

  it("round-trips through mediaAssetIdFromPublishedPath", () => {
    expect(mediaAssetIdFromPublishedPath(mediaImageSrc("asset_photo_1"))).toBe(
      "asset_photo_1",
    );
  });
});

describe("siteDefinitionMediaAssetIds", () => {
  it("collects placed occurrence assets", () => {
    const definition: SiteDefinition = {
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
                width: 1200,
                height: 630,
                contentType: "image/jpeg",
              },
              crop: null,
            },
          ],
        },
      ],
    };
    expect([...siteDefinitionMediaAssetIds(definition)]).toContain("asset_hero");
  });

  it("collects an occurrence asset placed on a page below the home page", () => {
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: [
        homePage(referenceSiteDefinition),
        {
          id: "page_about",
          slug: "about",
          title: "About",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          media: [
            {
              occurrenceId: "occurrence_page_about_detail",
              revision: 1,
              asset: {
                assetId: "asset_about_detail",
                width: 800,
                height: 600,
                contentType: "image/jpeg",
              },
              crop: null,
            },
          ],
          sections: [],
        },
      ],
    };
    expect([...siteDefinitionMediaAssetIds(definition)]).toContain(
      "asset_about_detail",
    );
  });

  it("collects assets referenced by page-component image fields", () => {
    const definition = withSections([
      {
        id: "section_story",
        type: "registered",
        component: "imageCopyStory",
        props: {
          eyebrow: "Eyebrow",
          title: "Title",
          body: "Body",
          imageSrc: "/api/media/asset_story_photo",
          imageAlt: "Alt",
          imagePosition: "start",
        },
      },
    ]);
    expect([...siteDefinitionMediaAssetIds(definition)]).toContain(
      "asset_story_photo",
    );
  });

  it("ignores static image paths", () => {
    const definition = withSections([
      {
        id: "section_story",
        type: "registered",
        component: "photoBand",
        props: {
          imageSrc: "/foundry-gathering.svg",
          imageAlt: "Alt",
          caption: "Caption",
        },
      },
    ]);
    expect(siteDefinitionMediaAssetIds(definition).size).toBe(0);
  });

  it("collects a published post's main image, thumbnail and inline images", () => {
    const ids = [...siteDefinitionMediaAssetIds(withPosts([postWithImages()]))];
    expect(ids).toContain("asset_main");
    expect(ids).toContain("asset_thumbnail");
    expect(ids).toContain("asset_inline");
  });

  it("does not serve an unpublished post's photos", () => {
    const ids = siteDefinitionMediaAssetIds(
      withPosts([postWithImages({ targetVisibility: "unpublished" })]),
    );
    expect(ids.has("asset_main")).toBe(false);
    expect(ids.has("asset_thumbnail")).toBe(false);
    expect(ids.has("asset_inline")).toBe(false);
  });


  describe("with more than one language", () => {
    const photo = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    const home = homePage(referenceSiteDefinition);
    const contact = home.sections.find(({ id }) => id === "section_contact")!;
    const otherSections = home.sections.filter(({ id }) => id !== "section_contact");

    /**
     * The reference site in English and French. Its call to action holds an
     * English photo. The reference site has no other gallery photo, so each
     * test can list every photo it expects.
     */
    function site(
      callsToAction: ReadonlyArray<Record<string, unknown>>,
      posts: ReadonlyArray<BlogPost> = [],
    ): SiteDefinition {
      return {
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
        pages: [
          {
            ...home,
            sections: [
              ...otherSections,
              ...callsToAction.map((change) => ({
                ...contact,
                body: photo("/api/media/asset_en"),
                ...change,
              })),
            ],
          },
        ],
        blog: { ...referenceSiteDefinition.blog, posts },
      } as unknown as SiteDefinition;
    }
    const sorted = (ids: ReadonlySet<string>) => [...ids].sort();

    it("publishes a photo that only translated text uses", () => {
      const post = postWithImages();
      let definition = site([{}], [post]);
      definition = setTranslation(definition, "fr", "section_contact.body", photo("/api/media/asset_fr"));
      definition = setTranslation(definition, "fr", `${post.id}.body`, photo("/api/media/asset_post_fr"));

      expect(sorted(siteDefinitionMediaAssetIds(definition))).toStrictEqual([
        "asset_en",
        "asset_fr",
        "asset_inline",
        "asset_main",
        "asset_post_fr",
        "asset_thumbnail",
      ]);
    });

    it("publishes a photo in a section hidden in one language only if another language shows it", () => {
      expect(sorted(siteDefinitionMediaAssetIds(site([{ hiddenIn: ["fr"] }])))).toStrictEqual([
        "asset_en",
      ]);
      // Hidden in every language: no page shows it.
      expect(sorted(siteDefinitionMediaAssetIds(site([{ hiddenIn: ["en", "fr"] }])))).toStrictEqual(
        [],
      );
      // French text for a section French hides is never shown.
      const hiddenInFrench = setTranslation(
        site([{ hiddenIn: ["fr"] }]),
        "fr",
        "section_contact.body",
        photo("/api/media/asset_fr"),
      );
      expect(sorted(siteDefinitionMediaAssetIds(hiddenInFrench))).toStrictEqual(["asset_en"]);
    });

    it("publishes the French photo of the shown call to action when another with its id is hidden", () => {
      // Two calls to action share an id. French hides the first and shows the
      // second, so French shows its translation in the second one.
      const definition = {
        ...site([
          { hiddenIn: ["fr"], body: photo("/api/media/asset_first") },
          { hiddenIn: ["en"], body: photo("/api/media/asset_second") },
        ]),
      } as unknown as Record<string, any>;
      definition.pages[0].translations = {
        fr: {
          "section_contact.body": {
            value: photo("/api/media/asset_fr"),
            basis: photo("/api/media/asset_second"),
          },
        },
      };

      expect(sorted(siteDefinitionMediaAssetIds(definition as SiteDefinition))).toStrictEqual([
        "asset_first",
        "asset_fr",
      ]);
    });

    it("does not publish a photo that every language has stopped using", () => {
      const before = setTranslation(site([{}]), "fr", "section_contact.body", photo("/api/media/asset_fr"));
      expect(sorted(siteDefinitionMediaAssetIds(before))).toStrictEqual(["asset_en", "asset_fr"]);

      const after = setTranslation(before, "fr", "section_contact.body", photo("/api/media/asset_en"));
      expect(sorted(siteDefinitionMediaAssetIds(after))).toStrictEqual(["asset_en"]);
    });

    it("leaves out a photo only in a basis, and an unpublished post's translated photo", () => {
      const draft = postWithImages({
        id: createBlogPostId("22222222-2222-4222-8222-222222222222"),
        slug: "draft",
        targetVisibility: "unpublished",
      });
      let definition = site([{}], [draft]);
      definition = setTranslation(definition, "fr", `${draft.id}.body`, photo("/api/media/asset_draft_fr"));
      const withBasisPhoto = structuredClone(definition) as unknown as Record<string, any>;
      withBasisPhoto.pages[0].translations = {
        fr: {
          "section_contact.body": {
            value: photo("/api/media/asset_en"),
            basis: photo("/api/media/asset_basis"),
          },
        },
      };

      expect(sorted(siteDefinitionMediaAssetIds(withBasisPhoto as SiteDefinition))).toStrictEqual([
        "asset_en",
      ]);
    });

    it("leaves out a page and a post that no language shows", () => {
      const post = { ...postWithImages(), languages: ["en"] };
      let definition = site([{}], [post as BlogPost]);
      definition = setTranslation(definition, "fr", `${post.id}.body`, photo("/api/media/asset_post_fr"));

      // English shows the post and its own photos. French does not show it.
      expect(sorted(siteDefinitionMediaAssetIds(definition))).toStrictEqual([
        "asset_en",
        "asset_inline",
        "asset_main",
        "asset_thumbnail",
      ]);
    });

    it("keeps every stored photo reference in the referenced set, shown or not", () => {
      const draft = postWithImages({
        id: createBlogPostId("22222222-2222-4222-8222-222222222222"),
        slug: "draft",
        targetVisibility: "unpublished",
        mainImage: { url: "/api/media/asset_draft", alt: "Draft" },
        seo: {
          title: "",
          description: "",
          keywords: [],
          shareImage: { url: "/api/media/asset_draft_card", alt: "Card" },
        },
        body: photo("/api/media/asset_draft_inline"),
      });
      let definition = site([{ hiddenIn: ["en", "fr"] }], [postWithImages(), draft]);
      definition = setTranslation(definition, "fr", "section_contact.body", photo("/api/media/asset_fr"));
      definition = setTranslation(definition, "fr", `${draft.id}.body`, photo("/api/media/asset_draft_fr"));
      const stored = structuredClone(definition) as unknown as Record<string, any>;
      stored.pages[0].translations.fr["section_contact.body"].basis = photo(
        "/api/media/asset_basis",
      );
      stored.pages[0].seo = {
        ...stored.pages[0].seo,
        shareImage: { url: "/api/media/asset_page_card", alt: "Page card" },
      };

      // No language shows the call to action or the unpublished post, so the
      // public sees none of their photos. The site still holds them, so they
      // stay referenced. A basis is never a use.
      expect(sorted(siteDefinitionMediaAssetIds(stored as SiteDefinition))).toStrictEqual([
        "asset_inline",
        "asset_main",
        "asset_thumbnail",
      ]);
      expect(sorted(siteDefinitionReferencedMediaAssetIds(stored as SiteDefinition))).toStrictEqual([
        "asset_draft",
        "asset_draft_card",
        "asset_draft_fr",
        "asset_draft_inline",
        "asset_en",
        "asset_fr",
        "asset_inline",
        "asset_main",
        "asset_page_card",
        "asset_thumbnail",
      ]);
    });

    it("never makes a language view for the referenced set", () => {
      expect(sorted(siteDefinitionReferencedMediaAssetIds(site([{}, {}])))).toStrictEqual([
        "asset_en",
      ]);
    });

    it("stops with the reason when a language view cannot be made", () => {
      // Two list items with one id give one field path twice.
      const twice = structuredClone(site([{}])) as unknown as Record<string, any>;
      const services = twice.pages[0].sections.find(
        ({ type }: { type: string }) => type === "services",
      );
      services.items[1].id = services.items[0].id;
      expect(() =>
        siteDefinitionMediaAssetIds(twice as unknown as SiteDefinition),
      ).toThrow("duplicate_editable_site_field_path");
    });
  });

  it("gives a one-language site the same photos as before languages existed", () => {
    // The photo set before schema 1.8.0, written out: every placed occurrence,
    // every page-component image field on every page, and each published
    // post's main image, thumbnail and inline images. Not the home page's SEO
    // share image, and not an unpublished post.
    const draft = postWithImages({
      id: createBlogPostId("22222222-2222-4222-8222-222222222222"),
      slug: "draft",
      targetVisibility: "unpublished",
      mainImage: { url: "/api/media/asset_draft", alt: "Draft" },
    });
    const definition: SiteDefinition = {
      ...withPosts([postWithImages(), draft]),
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          seo: {
            title: "",
            description: "",
            keywords: [],
            shareImage: { url: "/api/media/asset_home_seo", alt: "Home" },
          },
          media: [
            {
              occurrenceId: "occurrence_home_hero",
              revision: 1,
              asset: { assetId: "asset_hero", width: 1200, height: 630, contentType: "image/jpeg" },
              crop: null,
            },
          ],
          sections: [
            ...homePage(referenceSiteDefinition).sections,
            {
              id: "section_story",
              type: "registered",
              component: "imageCopyStory",
              props: {
                eyebrow: "Eyebrow",
                title: "Title",
                body: "Body",
                imageSrc: "/api/media/asset_story_photo",
                imageAlt: "Alt",
                imagePosition: "start",
              },
            },
          ],
        },
      ],
    } as SiteDefinition;

    expect([...siteDefinitionMediaAssetIds(definition)].sort()).toStrictEqual([
      "asset_hero",
      "asset_inline",
      "asset_main",
      "asset_story_photo",
      "asset_thumbnail",
    ]);
  });
});

describe("resolveMediaImageSrc", () => {
  it("returns a static path unchanged for both deliveries", () => {
    expect(resolveMediaImageSrc("/foundry-workshop.svg", "published")).toBe(
      "/foundry-workshop.svg",
    );
    expect(
      resolveMediaImageSrc("/foundry-workshop.svg", "authenticated", "token"),
    ).toBe("/foundry-workshop.svg");
  });

  it("serves a gallery asset from the public route when published", () => {
    expect(resolveMediaImageSrc("/api/media/asset_1", "published")).toBe(
      "/api/media/asset_1",
    );
  });

  it("serves a gallery asset from the authenticated route while editing", () => {
    expect(
      resolveMediaImageSrc("/api/media/asset_1", "authenticated", "cap-token"),
    ).toBe("/api/foundry-cms/media?assetId=asset_1&accessToken=cap-token");
  });

  it("emits an empty access token when none is supplied", () => {
    expect(resolveMediaImageSrc("/api/media/asset_1", "authenticated")).toBe(
      "/api/foundry-cms/media?assetId=asset_1&accessToken=",
    );
  });
});
