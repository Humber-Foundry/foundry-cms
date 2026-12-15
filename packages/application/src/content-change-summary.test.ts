import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  createRichTextDocumentFromPlainText,
  foundationPageComponentRegistry,
  homePage,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import {
  createContentChangeSummary,
  translationNeedLine,
} from "./content-change-summary";

function aboutPage(definition: SiteDefinition): SitePage {
  const home = homePage(definition);
  const hero = home.sections[0]!;
  if (hero.type !== "hero") throw new TypeError("expected_hero_fixture");
  return {
    id: "page_about",
    slug: "about",
    title: "About us",
    seo: home.seo,
    sections: [
      {
        ...hero,
        id: "section_about_hero",
        title: "About the studio",
        primaryAction: {
          id: "action_about_start",
          label: "Start a conversation",
          href: "#section_about_hero" as const,
        },
        ...(hero.secondaryAction === undefined
          ? {}
          : {
              secondaryAction: {
                ...hero.secondaryAction,
                id: "action_about_explore",
                href: "#section_about_hero" as const,
              },
            }),
      },
    ],
  };
}

const base = referenceSiteDefinition;
const twoPages: SiteDefinition = {
  ...base,
  pages: [...base.pages, aboutPage(base)],
};

function editAboutHero(
  definition: SiteDefinition,
  change: Record<string, unknown>,
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id !== "page_about"
        ? page
        : {
            ...page,
            sections: page.sections.map((section) =>
              section.id !== "section_about_hero"
                ? section
                : ({ ...section, ...change } as typeof section),
            ),
          },
    ),
  };
}

describe("content change summary", () => {
  it("reports no change when nothing changed", () => {
    const summary = createContentChangeSummary({ base, draft: base });

    expect(summary).toEqual({
      pages: [],
      changedDocuments: [],
      designChanges: [],
      publicEffect:
        "Nothing on the public site changes. " +
        "This review does not approve or publish anything.",
    });
  });

  it("names a new page by its title and its web address", () => {
    const summary = createContentChangeSummary({ base, draft: twoPages });

    expect(summary.pages).toEqual([
      {
        pageId: "page_about",
        title: "About us",
        path: "/about",
        state: "created",
        changedFields: [],
      },
    ]);
    expect(summary.changedDocuments).toEqual([
      "About us — new page at /about",
    ]);
    expect(summary.publicEffect).toContain(
      "Visitors get a new page at /about.",
    );
  });

  it("names a removed page by its title, not its page id", () => {
    const summary = createContentChangeSummary({ base: twoPages, draft: base });

    expect(summary.pages).toEqual([
      {
        pageId: "page_about",
        title: "About us",
        path: "/about",
        state: "removed",
        changedFields: [],
      },
    ]);
    expect(summary.changedDocuments).toEqual(["About us — page removed"]);
    expect(summary.publicEffect).toContain("The page at /about is gone.");
    expect(summary.changedDocuments.join(" ")).not.toContain("page_about");
  });

  it("reports a content change on a page that is not the home page", () => {
    const summary = createContentChangeSummary({
      base: twoPages,
      draft: editAboutHero(twoPages, { title: "About our studio" }),
    });

    expect(summary.pages).toEqual([
      expect.objectContaining({
        title: "About us",
        state: "changed",
        changedFields: ["Hero: Hero title"],
      }),
    ]);
    expect(summary.changedDocuments).toEqual([
      "About us — Hero: Hero title",
    ]);
    expect(summary.designChanges).toEqual([]);
    expect(summary.publicEffect).toContain("The page at /about changes.");
  });

  it("separates a design change on another page from a content change", () => {
    const summary = createContentChangeSummary({
      base: twoPages,
      draft: editAboutHero(twoPages, { variant: "focused" }),
    });

    expect(summary.changedDocuments).toEqual([]);
    expect(summary.designChanges).toEqual(["About us — Opening section"]);
  });

  it("reports a renamed page and a moved page in plain words", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about"
          ? page
          : { ...page, title: "Our studio", slug: "studio" },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.pages).toEqual([
      expect.objectContaining({
        title: "Our studio",
        path: "/studio",
        state: "changed",
        changedFields: ["Page name", "Web address"],
      }),
    ]);
  });

  it("says before publish that a moved page's old address stops working", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about" ? page : { ...page, slug: "studio" },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.publicEffect).toContain(
      "The page at /about moves to /studio, and the old address stops working.",
    );
  });

  it("says nothing about a moved address when no page moved", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about" ? page : { ...page, title: "Our studio" },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.publicEffect).not.toContain("stops working");
  });

  it("keeps settings that belong to no page out of the page list", () => {
    const summary = createContentChangeSummary({
      base: twoPages,
      draft: {
        ...twoPages,
        site: { ...twoPages.site, footer: "A new footer line." },
      },
    });

    expect(summary.pages).toEqual([]);
    expect(summary.changedDocuments).toEqual(["Site settings — Footer"]);
    expect(summary.publicEffect).toContain(
      "Settings that every page shares change.",
    );
  });

  it("names a page whose only change is a removed section", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about" ? page : { ...page, sections: [] },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.pages).toEqual([
      expect.objectContaining({
        title: "About us",
        state: "changed",
        changedFields: ["Hero removed"],
      }),
    ]);
    expect(summary.changedDocuments).toEqual(["About us — Hero removed"]);
    expect(summary.publicEffect).toContain("The page at /about changes.");
  });

  it("names an added section, including one the installation registered", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about"
          ? page
          : {
              ...page,
              sections: [
                ...page.sections,
                {
                  id: "section_about_story",
                  type: "registered" as const,
                  component: "story",
                  props: {},
                },
              ],
            },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.changedDocuments).toEqual(["About us — Section added"]);
    expect(summary.designChanges).toEqual([]);
  });

  it("does not call a swapped section a new section order", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== "page_about"
          ? page
          : {
              ...page,
              sections: [
                {
                  id: "section_about_story",
                  type: "registered" as const,
                  component: "story",
                  props: {},
                },
              ],
            },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.designChanges).toEqual([]);
    expect(summary.changedDocuments).toEqual([
      "About us — Hero removed, Section added",
    ]);
  });

  it("names a new page order", () => {
    const draft: SiteDefinition = {
      ...twoPages,
      pages: [...twoPages.pages].reverse(),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.changedDocuments).toEqual(["Site settings — Page order"]);
  });

  it("names a page whose sections only changed order", () => {
    const home = homePage(twoPages);
    const draft: SiteDefinition = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id !== home.id
          ? page
          : { ...page, sections: [...page.sections].reverse() },
      ),
    };
    const summary = createContentChangeSummary({ base: twoPages, draft });

    expect(summary.designChanges).toEqual([
      `${home.title} — Section order`,
    ]);
    expect(summary.changedDocuments).toEqual([]);
  });

  it("keeps a blog change apart from the settings of the whole site", () => {
    const withPost: SiteDefinition = {
      ...twoPages,
      blog: {
        ...twoPages.blog,
        id: "blog",
        posts: [
          {
            id: createBlogPostId("11111111-1111-4111-8111-111111111111"),
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            slug: "first-post",
            title: "First post",
            excerpt: "A first published post.",
            seo: {
              title: "First post",
              description: "A first published post.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("A first post."),
          },
        ],
      },
    };
    const draft: SiteDefinition = {
      ...withPost,
      blog: {
        ...withPost.blog!,
        posts: [{ ...withPost.blog!.posts[0]!, title: "A new post title" }],
      },
    };
    const summary = createContentChangeSummary({ base: withPost, draft });

    expect(summary.changedDocuments.join(" ")).toContain("Blog — ");
    expect(summary.changedDocuments.join(" ")).not.toContain("Site settings");
    expect(summary.publicEffect).toContain("The blog changes.");

    const withoutPost: SiteDefinition = {
      ...withPost,
      blog: { ...withPost.blog!, posts: [] },
    };
    expect(
      createContentChangeSummary({ base: withPost, draft: withoutPost })
        .changedDocuments,
    ).toEqual(["Blog — First post removed"]);
    expect(
      createContentChangeSummary({ base: withoutPost, draft: withPost })
        .changedDocuments,
    ).toEqual(["Blog — First post added"]);
  });

  it("names a changed post main image description by its field label", () => {
    const withImage = (alt: string): SiteDefinition => ({
      ...twoPages,
      blog: {
        ...twoPages.blog,
        id: "blog",
        posts: [
          {
            id: createBlogPostId("11111111-1111-4111-8111-111111111374"),
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            slug: "open-day",
            title: "Open day",
            excerpt: "What to expect.",
            seo: { title: "", description: "", keywords: [], shareImage: null },
            mainImage: { url: "/api/media/asset_open_day", alt },
            body: createRichTextDocumentFromPlainText("Doors open at ten."),
          },
        ],
      },
    });

    // Only the description changed; the picture is the same (#374).
    expect(
      createContentChangeSummary({
        base: withImage("The open door"),
        draft: withImage("The open front door"),
      }).changedDocuments,
    ).toEqual(["Blog — Post main image description"]);
  });

  it("covers a change, a new page and a removed page together", () => {
    const threePages: SiteDefinition = {
      ...twoPages,
      pages: [
        ...twoPages.pages,
        // A section id is unique across the whole site (ADR-0072), so the
        // Contact page's copy of the About hero gets its own id.
        {
          ...aboutPage(base),
          id: "page_contact",
          slug: "contact",
          title: "Contact",
          sections: aboutPage(base).sections.map((section) => ({
            ...section,
            id: section.id.replace("section_about_", "section_contact_page_"),
          })),
        },
      ],
    };
    const draft: SiteDefinition = {
      ...threePages,
      pages: threePages.pages
        .filter(({ id }) => id !== "page_about")
        .map((page) =>
          page.id !== homePage(threePages).id
            ? page
            : {
                ...page,
                sections: page.sections.map((section) =>
                  section.id !== "section_hero"
                    ? section
                    : { ...section, title: "A new headline" },
                ),
              },
        ),
    };
    const summary = createContentChangeSummary({ base: threePages, draft });

    expect(summary.pages.map(({ title, state }) => [title, state])).toEqual([
      ["Foundry Reference", "changed"],
      ["About us", "removed"],
    ]);
    expect(summary.changedDocuments).toEqual([
      "Foundry Reference — Hero: Hero title",
      "About us — page removed",
    ]);
  });
});

describe("content change summary for an installation-registered section", () => {
  const cardGridComponent = createRegisteredPageComponent({
    type: "cardGrid",
    label: "Card grid",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Our work" },
      imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-workshop.svg" },
      cards: {
        control: "array",
        label: "Cards",
        fields: {
          title: { control: "text", label: "Title", defaultValue: "A card" },
          body: { control: "textarea", label: "Body", defaultValue: "A card body." },
        },
        defaultValue: [
          { title: "First card", body: "First body." },
          { title: "Second card", body: "Second body." },
        ],
      },
    },
  });
  const pageComponents = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [cardGridComponent],
  );
  const withGrid: SiteDefinition = {
    ...twoPages,
    pages: twoPages.pages.map((page) =>
      page.id !== "page_about"
        ? page
        : {
            ...page,
            sections: [
              ...page.sections,
              cardGridComponent.createDefault("section_about_cards"),
            ],
          },
    ),
  };

  function editGrid(
    change: (props: Record<string, unknown>) => Record<string, unknown>,
  ): SiteDefinition {
    return {
      ...withGrid,
      pages: withGrid.pages.map((page) =>
        page.id !== "page_about"
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.type !== "registered"
                  ? section
                  : { ...section, props: change(structuredClone(section.props)) },
              ),
            },
      ),
    };
  }

  it("names a changed registered title and a changed card body", () => {
    const draft = editGrid((props) => {
      const cards = props.cards as Array<Record<string, unknown>>;
      cards[1]!.body = "A rewritten second body.";
      return { ...props, title: "Our new work" };
    });
    const summary = createContentChangeSummary({
      base: withGrid,
      draft,
      pageComponents,
    });

    expect(summary.changedDocuments).toEqual([
      "About us — Card grid: Title, Card grid: Cards 2: Body",
    ]);
    expect(summary.pages).toEqual([
      expect.objectContaining({
        pageId: "page_about",
        changedFields: ["Card grid: Title", "Card grid: Cards 2: Body"],
      }),
    ]);
  });

  it("does not report reordered cards as changed text", () => {
    const draft = editGrid((props) => ({
      ...props,
      cards: [...(props.cards as unknown[])].reverse(),
    }));
    const summary = createContentChangeSummary({
      base: withGrid,
      draft,
      pageComponents,
    });

    expect(summary.changedDocuments).toEqual([]);
  });

  it("names a removed registered section once, by its label", () => {
    const summary = createContentChangeSummary({
      base: withGrid,
      draft: twoPages,
      pageComponents,
    });

    expect(summary.changedDocuments).toEqual(["About us — Card grid removed"]);
  });
});

/**
 * Issue #300: "Hide in French" in the section menu and "This page in:
 * English, French" in the page settings appear in the review summary.
 */
describe("content change summary of section and page languages", () => {
  const twoLanguages: SiteDefinition = {
    ...twoPages,
    site: {
      ...twoPages.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };

  it("names a section hidden in a language, and shown again", () => {
    const hidden = editAboutHero(twoLanguages, { hiddenIn: ["fr"] });

    expect(
      createContentChangeSummary({ base: twoLanguages, draft: hidden }).changedDocuments,
    ).toEqual(["About us — Hero hidden in French"]);
    expect(
      createContentChangeSummary({ base: hidden, draft: twoLanguages }).changedDocuments,
    ).toEqual(["About us — Hero shown in French"]);
  });

  it("names where a section added in one language is hidden", () => {
    const about = aboutPage(twoLanguages);
    const added: SiteDefinition = {
      ...twoLanguages,
      pages: twoLanguages.pages.map((page) =>
        page.id !== "page_about"
          ? page
          : {
              ...page,
              sections: [
                ...page.sections,
                {
                  ...(about.sections[0]! as Extract<SitePage["sections"][number], { type: "hero" }>),
                  id: "section_about_more",
                  primaryAction: {
                    id: "action_more_start",
                    label: "Start",
                    href: "#section_about_hero" as const,
                  },
                  ...(about.sections[0]!.type === "hero" &&
                  about.sections[0]!.secondaryAction !== undefined
                    ? {
                        secondaryAction: {
                          ...about.sections[0]!.secondaryAction,
                          id: "action_more_explore",
                        },
                      }
                    : {}),
                  hiddenIn: ["en"],
                },
              ],
            },
      ),
    };

    const [line] = createContentChangeSummary({
      base: twoLanguages,
      draft: added,
    }).changedDocuments;
    expect(line).toMatch(/^About us — /u);
    expect(line).toMatch(/Hero added, Hero hidden in English$/u);
  });

  it("names a page no longer shown in a language, and shown again", () => {
    const englishOnly: SiteDefinition = {
      ...twoLanguages,
      pages: twoLanguages.pages.map((page) =>
        page.id === "page_about" ? { ...page, languages: ["en"] } : page,
      ),
    };

    const hidden = createContentChangeSummary({ base: twoLanguages, draft: englishOnly });
    expect(hidden.changedDocuments).toEqual(["About us — Page no longer shown in French"]);
    expect(hidden.publicEffect).toContain("The page at /about changes.");
    expect(
      createContentChangeSummary({ base: englishOnly, draft: twoLanguages }).changedDocuments,
    ).toEqual(["About us — Page now shown in French"]);
  });
});

/**
 * Issue #398: "This post in" in the post composer appears in the review
 * summary, under the blog heading, as "This page in" does for a page.
 */
describe("content change summary of post languages (#398)", () => {
  const withPost = (languages?: ReadonlyArray<string>): SiteDefinition => ({
    ...twoPages,
    site: {
      ...twoPages.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    blog: {
      ...twoPages.blog,
      id: "blog",
      posts: [
        {
          id: createBlogPostId("11111111-1111-4111-8111-111111111398"),
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
          slug: "open-day",
          title: "Open day",
          excerpt: "What to expect.",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("Doors open at ten."),
          ...(languages === undefined ? {} : { languages }),
        },
      ],
    },
  });

  it("names a post no longer shown in a language, and shown again", () => {
    expect(
      createContentChangeSummary({ base: withPost(), draft: withPost(["en"]) })
        .changedDocuments,
    ).toEqual(["Blog — Open day no longer shown in French"]);
    expect(
      createContentChangeSummary({ base: withPost(["en"]), draft: withPost() })
        .changedDocuments,
    ).toEqual(["Blog — Open day now shown in French"]);
  });
});

describe("language settings in the review summary (#376)", () => {
  const withLanguages = (
    languages: SiteDefinition["site"]["languages"],
  ): SiteDefinition => ({
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, languages },
  });
  const english = withLanguages({
    default: "en",
    available: ["en"],
    addressMode: "single",
  });

  it("names an added language and a new default language", () => {
    const summary = createContentChangeSummary({
      base: english,
      draft: withLanguages({
        default: "fr",
        available: ["en", "fr"],
        addressMode: "single",
      }),
    });

    expect(summary.changedDocuments).toEqual([
      "Site settings — French added, Default language: French",
    ]);
    expect(summary.publicEffect).toContain(
      "Settings that every page shares change.",
    );
  });

  it("names a removed language", () => {
    const summary = createContentChangeSummary({
      base: withLanguages({
        default: "en",
        available: ["en", "fr"],
        addressMode: "single",
      }),
      draft: english,
    });

    expect(summary.changedDocuments).toEqual([
      "Site settings — French removed",
    ]);
  });

  it("says that page addresses change with the address mode", () => {
    const summary = createContentChangeSummary({
      base: withLanguages({
        default: "en",
        available: ["en", "fr"],
        addressMode: "single",
      }),
      draft: withLanguages({
        default: "en",
        available: ["en", "fr"],
        addressMode: "prefixed",
      }),
    });

    expect(summary.changedDocuments).toEqual([
      "Site settings — Language addresses turned on",
    ]);
    expect(summary.publicEffect).toContain(
      "Every page moves to an address that starts with its language, such as /en/. The old page addresses stop working. Blog addresses do not change.",
    );
  });

  it("says that language addresses stop working when they are turned off", () => {
    const summary = createContentChangeSummary({
      base: withLanguages({
        default: "en",
        available: ["en", "fr"],
        addressMode: "prefixed",
      }),
      draft: withLanguages({
        default: "en",
        available: ["en", "fr"],
        addressMode: "single",
      }),
    });

    expect(summary.changedDocuments).toEqual([
      "Site settings — Language addresses turned off",
    ]);
    expect(summary.publicEffect).toContain(
      "Pages go back to addresses without a language. Every address that starts with a language stops working. Blog addresses do not change.",
    );
  });
});

/**
 * Issue #301: the review summary compares the text of each language, and
 * counts the texts each page still needs in each language.
 */
describe("content change summary across languages (#301)", () => {
  const twoLanguages: SiteDefinition = {
    ...twoPages,
    site: {
      ...twoPages.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
  const heroTitle = "page_about.section_about_hero.title";

  it("names a new French text with its page, language, section and field", () => {
    const draft = setTranslation(twoLanguages, "fr", heroTitle, "À propos du studio");

    expect(
      createContentChangeSummary({ base: twoLanguages, draft }).changedDocuments,
    ).toEqual(["About us (French) — Hero: Hero title"]);
  });

  it("names a changed and a removed French text", () => {
    const written = setTranslation(twoLanguages, "fr", heroTitle, "À propos");
    const changed = setTranslation(twoLanguages, "fr", heroTitle, "Le studio");

    expect(
      createContentChangeSummary({ base: written, draft: changed }).changedDocuments,
    ).toEqual(["About us (French) — Hero: Hero title"]);
    expect(
      createContentChangeSummary({ base: written, draft: twoLanguages })
        .changedDocuments,
    ).toEqual(["About us (French) — Hero: Hero title"]);
  });

  it("names a French text of the whole site under the site settings", () => {
    const draft = setTranslation(
      twoLanguages,
      "fr",
      `${twoLanguages.site.id}.name`,
      "Référence",
    );

    expect(
      createContentChangeSummary({ base: twoLanguages, draft }).changedDocuments,
    ).toEqual(["Site settings (French) — Site settings: Site name"]);
  });

  it("does not name a French text when only the English text changed", () => {
    const written = setTranslation(twoLanguages, "fr", heroTitle, "À propos");
    const draft = editAboutHero(written, { title: "About the new studio" });

    expect(
      createContentChangeSummary({ base: written, draft }).changedDocuments,
    ).toEqual(["About us — Hero: Hero title"]);
  });

  it("counts the texts to write and to check for each page and language", () => {
    const written = setTranslation(twoLanguages, "fr", heroTitle, "À propos");
    const draft = editAboutHero(written, { title: "About the new studio" });

    const work = createContentChangeSummary({ base: written, draft }).translationNeeds;
    const about = work?.find(({ pageId }) => pageId === "page_about");
    expect(about).toMatchObject({
      pageId: "page_about",
      title: "About us",
      language: "fr",
      outOfDate: 1,
    });
    expect(about!.missing).toBeGreaterThan(0);
    expect(work?.map(({ pageId }) => pageId)).toEqual(
      twoLanguages.pages.map(({ id }) => id),
    );
  });

  it("does not count a page that is not shown in the language", () => {
    const englishOnly: SiteDefinition = {
      ...twoLanguages,
      pages: twoLanguages.pages.map((page) =>
        page.id === "page_about" ? { ...page, languages: ["en"] } : page,
      ),
    };

    const work = createContentChangeSummary({
      base: englishOnly,
      draft: englishOnly,
    }).translationNeeds;
    expect(work?.map(({ pageId }) => pageId)).not.toContain("page_about");
  });

  it("writes one line per page and language", () => {
    expect(
      translationNeedLine({
        pageId: "page_about",
        title: "About us",
        language: "fr",
        missing: 12,
        outOfDate: 1,
      }),
    ).toBe("About us (French) — 12 texts to write, 1 text to check");
    expect(
      translationNeedLine({
        pageId: "page_about",
        title: "About us",
        language: "fr",
        missing: 0,
        outOfDate: 2,
      }),
    ).toBe("About us (French) — 2 texts to check");
  });

  it("keeps the summary of a one-language site as it was", () => {
    const draft = editAboutHero(twoPages, { title: "About the new studio" });

    const summary = createContentChangeSummary({ base: twoPages, draft });
    expect(summary).toEqual({
      pages: [
        {
          pageId: "page_about",
          title: "About us",
          path: "/about",
          state: "changed",
          changedFields: ["Hero: Hero title"],
        },
      ],
      changedDocuments: ["About us — Hero: Hero title"],
      designChanges: [],
      publicEffect:
        "The page at /about changes. " +
        "This review does not approve or publish anything.",
    });
    expect("translationNeeds" in summary).toBe(false);
  });
});


/**
 * Issue #303: a page language that shows the default-language consent
 * sentence asks for consent in the default language. The warning says so.
 * It is a warning only (spec #291 decision 6).
 */
describe("a consent sentence with no translation (#303)", () => {
  const signupComponent = createRegisteredPageComponent({
    type: "signupBlock",
    label: "Signup",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Get the newsletter" },
      consentNote: {
        control: "text",
        label: "Consent sentence",
        defaultValue: "We send you the newsletter and nothing else.",
        consent: true,
      },
    },
  });
  const pageComponents = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [signupComponent],
  );
  const withSignup: SiteDefinition = {
    ...twoPages,
    site: {
      ...twoPages.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: twoPages.pages.map((page) =>
      page.id !== "page_about"
        ? page
        : { ...page, sections: [...page.sections, signupComponent.createDefault("section_signup")] },
    ),
  };
  const consentPath = "page_about.section_signup.props.consentNote";
  const about = (definition: SiteDefinition) =>
    createContentChangeSummary({ base: definition, draft: definition, pageComponents })
      .translationNeeds?.find(({ pageId }) => pageId === "page_about");

  it("counts the consent sentence a language shows in the default language", () => {
    const need = about(withSignup)!;
    expect(need.consentInDefaultLanguage).toEqual({ count: 1, language: "en" });
    expect(translationNeedLine(need)).toMatch(
      /^About us \(French\) — \d+ texts to write\. 1 consent sentence is in English\.$/u,
    );
  });

  it("says nothing about consent once the sentence has a translation", () => {
    const translated = setTranslation(
      withSignup,
      "fr",
      consentPath,
      "Nous vous envoyons l’infolettre et rien d’autre.",
      pageComponents,
    );
    expect(about(translated)?.consentInDefaultLanguage).toBeUndefined();
  });

  it("says nothing about consent when the section is hidden in the language", () => {
    const hidden: SiteDefinition = {
      ...withSignup,
      pages: withSignup.pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_signup" ? { ...section, hiddenIn: ["fr"] } : section,
        ),
      })),
    };
    expect(about(hidden)?.consentInDefaultLanguage).toBeUndefined();
  });
});
