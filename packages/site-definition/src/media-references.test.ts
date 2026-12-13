import { describe, expect, it } from "vitest";

import {
  homePage,
  languageView,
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

  it("collects a photo that only a translation uses, but not one only in a basis", () => {
    const translatedBody = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    const translation = (value: string, basis: string) => ({
      value: translatedBody(value),
      basis: translatedBody(basis),
    });
    const post = postWithImages();
    const unpublished = postWithImages({
      id: createBlogPostId("22222222-2222-4222-8222-222222222222"),
      slug: "draft",
      targetVisibility: "unpublished",
      translations: {
        fr: { "x.body": translation("/api/media/asset_unpublished_fr", "/api/media/asset_inline") },
      },
    });
    const definition = {
      ...withPosts([
        {
          ...post,
          translations: {
            fr: { [`${post.id}.body`]: translation("/api/media/asset_post_fr", "/api/media/asset_old") },
          },
        },
        unpublished,
      ]),
    } as SiteDefinition;
    const home = homePage(definition);
    const withPageTranslation = {
      ...definition,
      site: {
        ...definition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      pages: [
        {
          ...home,
          translations: {
            fr: { "section_contact.body": translation("/api/media/asset_page_fr", "/api/media/asset_old") },
          },
        },
      ],
    } as SiteDefinition;

    const ids = siteDefinitionMediaAssetIds(withPageTranslation);

    expect(ids.has("asset_page_fr")).toBe(true);
    expect(ids.has("asset_post_fr")).toBe(true);
    // A basis is the old default text. It is not shown, so its photo is not served.
    expect(ids.has("asset_old")).toBe(false);
    expect(ids.has("asset_unpublished_fr")).toBe(false);
  });

  it("does not collect a photo that no language shows", () => {
    const body = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    const callToAction = (id: string, src: string, hiddenIn?: string[]) => ({
      id,
      type: "callToAction" as const,
      eyebrow: "Eyebrow",
      title: "Title",
      body: body(src),
      action: { label: "Write", href: "#contact" },
      ...(hiddenIn === undefined ? {} : { hiddenIn }),
    });
    const translated = (src: string) => ({ value: body(src), basis: body("/api/media/asset_basis") });
    const home = homePage(referenceSiteDefinition);
    const post = postWithImages();
    const definition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      pages: [
        {
          ...home,
          sections: [
            callToAction("section_shown", "/api/media/asset_shown"),
            callToAction("section_hidden_fr", "/api/media/asset_hidden_fr_en", ["fr"]),
            callToAction("section_hidden_all", "/api/media/asset_hidden_all", ["en", "fr"]),
          ],
          translations: {
            fr: {
              "section_shown.body": translated("/api/media/asset_shown_fr"),
              // French text for a section that French hides: no page shows it.
              "section_hidden_fr.body": translated("/api/media/asset_hidden_fr"),
            },
          },
        },
        {
          id: "page_english",
          slug: "english",
          title: "English only",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          languages: ["en"],
          sections: [callToAction("section_english", "/api/media/asset_english")],
          translations: {
            // French text for a page that French does not show.
            fr: { "page_english.section_english.body": translated("/api/media/asset_english_fr") },
          },
        },
      ],
      blog: {
        ...referenceSiteDefinition.blog,
        posts: [
          {
            ...post,
            languages: ["en"],
            translations: { fr: { [`${post.id}.body`]: translated("/api/media/asset_post_fr") } },
          },
        ],
      },
    } as unknown as SiteDefinition;

    const ids = siteDefinitionMediaAssetIds(definition);

    expect(ids.has("asset_shown")).toBe(true);
    expect(ids.has("asset_shown_fr")).toBe(true);
    // English still shows the section that French hides.
    expect(ids.has("asset_hidden_fr_en")).toBe(true);
    expect(ids.has("asset_english")).toBe(true);
    expect(ids.has("asset_inline")).toBe(true);

    expect(ids.has("asset_hidden_fr")).toBe(false);
    expect(ids.has("asset_hidden_all")).toBe(false);
    expect(ids.has("asset_english_fr")).toBe(false);
    expect(ids.has("asset_post_fr")).toBe(false);
    expect(ids.has("asset_basis")).toBe(false);
  });

  it("does not read an item id in another section as a section's id", () => {
    const body = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    // A registered section whose item id is the same as the id of the call
    // to action. Item ids are unique only inside their own section.
    const site = (ctaHiddenIn: string[], cardsHiddenIn: string[]) =>
      ({
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
        pages: [
          {
            ...homePage(referenceSiteDefinition),
            sections: [
              {
                id: "section_cta",
                type: "callToAction",
                eyebrow: "Eyebrow",
                title: "Title",
                body: body("/api/media/asset_cta"),
                action: { label: "Write", href: "#contact" },
                hiddenIn: ctaHiddenIn,
              },
              {
                id: "section_cards",
                type: "registered",
                component: "cardList",
                props: { cards: [{ id: "section_cta", title: "Clash" }] },
                hiddenIn: cardsHiddenIn,
              },
            ],
            translations: {
              fr: {
                "section_cta.body": {
                  value: body("/api/media/asset_cta_fr"),
                  basis: body("/api/media/asset_cta"),
                },
              },
            },
          },
        ],
      }) as unknown as SiteDefinition;

    // The call to action is shown in French; the clashing section is hidden.
    expect(siteDefinitionMediaAssetIds(site([], ["fr"])).has("asset_cta_fr")).toBe(true);
    // The call to action is hidden in French; the clashing section is shown.
    expect(siteDefinitionMediaAssetIds(site(["fr"], [])).has("asset_cta_fr")).toBe(false);
  });

  it("does not read a second section with the same id as the owner of a field", () => {
    const body = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    // A registered section with the same id as the call to action. It has no
    // `body`, so it cannot hold the translated field `section_cta.body`.
    const site = (ctaHiddenIn: string[], registeredHiddenIn: string[]) =>
      ({
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
        pages: [
          {
            ...homePage(referenceSiteDefinition),
            sections: [
              {
                id: "section_cta",
                type: "callToAction",
                eyebrow: "Eyebrow",
                title: "Title",
                body: body("/api/media/asset_cta"),
                action: { label: "Write", href: "#contact" },
                hiddenIn: ctaHiddenIn,
              },
              {
                id: "section_cta",
                type: "registered",
                component: "cardList",
                props: { cards: [{ id: "section_cta_item_1", title: "Card" }] },
                hiddenIn: registeredHiddenIn,
              },
            ],
            translations: {
              fr: {
                "section_cta.body": {
                  value: body("/api/media/asset_cta_fr"),
                  basis: body("/api/media/asset_cta"),
                },
              },
            },
          },
        ],
      }) as unknown as SiteDefinition;

    expect(siteDefinitionMediaAssetIds(site([], ["fr"])).has("asset_cta_fr")).toBe(true);
    expect(siteDefinitionMediaAssetIds(site(["fr"], [])).has("asset_cta_fr")).toBe(false);
  });

  it("needs every holder shown when two sections hold a field", () => {
    const body = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    // Two calls to action with the same id. The field `section_cta.body`
    // names both of them.
    const callToAction = (hiddenIn: string[]) => ({
      id: "section_cta",
      type: "callToAction",
      eyebrow: "Eyebrow",
      title: "Title",
      body: body("/api/media/asset_cta"),
      action: { label: "Write", href: "#contact" },
      hiddenIn,
    });
    const site = (firstHiddenIn: string[], secondHiddenIn: string[]) =>
      ({
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
        pages: [
          {
            ...homePage(referenceSiteDefinition),
            sections: [callToAction(firstHiddenIn), callToAction(secondHiddenIn)],
            translations: {
              fr: {
                "section_cta.body": {
                  value: body("/api/media/asset_cta_fr"),
                  basis: body("/api/media/asset_cta"),
                },
              },
            },
          },
        ],
      }) as unknown as SiteDefinition;

    // A photo that may be hidden is never published.
    expect(siteDefinitionMediaAssetIds(site([], [])).has("asset_cta_fr")).toBe(true);
    expect(siteDefinitionMediaAssetIds(site(["fr"], [])).has("asset_cta_fr")).toBe(false);
    expect(siteDefinitionMediaAssetIds(site([], ["fr"])).has("asset_cta_fr")).toBe(false);
  });

  describe("matches what the language view shows", () => {
    const photo = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    /**
     * The reference site in English and French, with a French photo in the
     * call to action's body. A registered section has an item whose id is the
     * call to action's id, and which has its own `body`.
     */
    function site(contactHiddenIn: string[], registeredHiddenIn: string[]): SiteDefinition {
      const home = homePage(referenceSiteDefinition);
      const twoLanguages = {
        ...referenceSiteDefinition,
        site: {
          ...referenceSiteDefinition.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
        },
        pages: [
          {
            ...home,
            sections: [
              ...home.sections.map((section) =>
                section.id === "section_contact"
                  ? { ...section, hiddenIn: contactHiddenIn }
                  : section,
              ),
              {
                id: "section_reg",
                type: "registered",
                component: "cardList",
                props: {
                  cards: [{ id: "section_contact", body: photo("/api/media/asset_card") }],
                },
                hiddenIn: registeredHiddenIn,
              },
            ],
          },
        ],
      } as unknown as SiteDefinition;
      return setTranslation(
        twoLanguages,
        "fr",
        "section_contact.body",
        photo("/api/media/asset_contact_fr"),
      );
    }

    /** Every photo that some language's view of the site shows. */
    function shownPhotos(definition: SiteDefinition): Set<string> {
      const shown = new Set<string>();
      for (const language of definition.site.languages.available) {
        for (const id of siteDefinitionMediaAssetIds(languageView(definition, language).definition)) {
          shown.add(id);
        }
      }
      return shown;
    }

    for (const [contactHiddenIn, registeredHiddenIn] of [
      [[], []],
      [[], ["fr"]],
      [["fr"], []],
      [["fr"], ["fr"]],
    ]) {
      it(`call to action hidden in [${contactHiddenIn}], registered section hidden in [${registeredHiddenIn}]`, () => {
        const definition = site(contactHiddenIn!, registeredHiddenIn!);
        const collected = siteDefinitionMediaAssetIds(definition);
        const shown = shownPhotos(definition);

        // No photo the view shows is left out.
        for (const id of shown) expect(collected.has(id)).toBe(true);
        // The French photo is collected exactly when French shows it.
        expect(collected.has("asset_contact_fr")).toBe(shown.has("asset_contact_fr"));
      });
    }

    for (const postLanguages of [undefined, ["en"]]) {
      it(`a post shown in ${postLanguages ? `[${postLanguages}]` : "every language"}`, () => {
        const post = postWithImages();
        let definition = {
          ...site([], []),
          blog: {
            ...referenceSiteDefinition.blog,
            posts: [{ ...post, ...(postLanguages ? { languages: postLanguages } : {}) }],
          },
        } as unknown as SiteDefinition;
        definition = setTranslation(definition, "fr", `${post.id}.body`, photo("/api/media/asset_post_fr"));
        // A plain-text field that holds a media address is text, not a photo.
        definition = setTranslation(definition, "fr", `${post.id}.title`, "/api/media/asset_title_fr");
        const collected = siteDefinitionMediaAssetIds(definition);
        const shown = shownPhotos(definition);

        for (const id of shown) expect(collected.has(id)).toBe(true);
        expect(collected.has("asset_post_fr")).toBe(shown.has("asset_post_fr"));
        expect(collected.has("asset_title_fr")).toBe(false);
      });
    }
  });

  it("collects no photo from a translation that no built-in rich-text field holds", () => {
    const body = (src: string) => ({
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src, alt: "Photo" }],
    });
    // A registered section has no translatable field yet, so the language
    // view never writes this translation and never shows its photo.
    const definition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      pages: [
        homePage(referenceSiteDefinition),
        {
          id: "page_cards",
          slug: "cards",
          title: "Cards",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          sections: [
            {
              id: "section_cards",
              type: "registered",
              component: "cardList",
              props: { cards: [{ id: "section_cards_item_1", body: body("/api/media/asset_card") }] },
            },
          ],
          translations: {
            fr: {
              "page_cards.section_cards_item_1.body": {
                value: body("/api/media/asset_item_fr"),
                basis: body("/api/media/asset_card"),
              },
            },
          },
        },
      ],
    } as unknown as SiteDefinition;

    const ids = siteDefinitionMediaAssetIds(definition);
    expect(ids.has("asset_card")).toBe(true);
    expect(ids.has("asset_item_fr")).toBe(false);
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
