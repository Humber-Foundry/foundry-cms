import { describe, expect, it } from "vitest";

import {
  createInMemoryPublishedSiteRepository,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  mcpInitialScope,
  type McpConnectionPrincipal,
} from "@humber-foundry/application";
import {
  languageName,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  pageTranslationTexts,
  homePage,
  listTranslatableSiteFields,
  pageCompositionSlotId,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";

import {
  conflictNote,
  errorsInLanguage,
  inlineFieldPath,
  recoveredBlankTextsNote,
  recoveredLanguagesNote,
  nextMissingTranslation,
  hideOutsideLanguage,
  sectionIdOfFieldPath,
  sectionShownOnlyNote,
  translatedLanguagesByPath,
  translationExistsHint,
} from "./editor-language";
import { withSecondPage } from "./test-support/two-page-site-definition";

function twoLanguages(definition: SiteDefinition = referenceSiteDefinition): SiteDefinition {
  return {
    ...definition,
    site: {
      ...definition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
}

describe("recoveredBlankTextsNote (#516)", () => {
  const blank = (language?: string) => ({ edit: language === undefined ? {} : { language } });

  it("says nothing when no recovered text was blank", () => {
    expect(recoveredBlankTextsNote([], "en")).toBe("");
  });

  it("names no language when every blank text is in the default language", () => {
    expect(recoveredBlankTextsNote([blank(), blank()], "en")).toBe(
      " Not saved: recovered text with no visible characters. It replaced nothing in your draft.",
    );
  });

  it("names the other language when every blank text is in it", () => {
    expect(recoveredBlankTextsNote([blank("fr")], "en")).toBe(
      " Not saved: recovered text in French with no visible characters. It replaced nothing in your draft.",
    );
  });

  it("names every language, the default first, when one of them is another language", () => {
    expect(recoveredBlankTextsNote([blank("fr"), blank(), blank("fr")], "en")).toBe(
      " Not saved: recovered text in English and French with no visible characters. It replaced nothing in your draft.",
    );
  });
});

describe("recoveredLanguagesNote", () => {
  it("says nothing when every recovered text is in the default language", () => {
    expect(recoveredLanguagesNote([{ path: "a" }, { path: "b" }])).toBe("");
  });

  it("names each other language once, in the order first met", () => {
    expect(
      recoveredLanguagesNote([
        { path: "a", language: "fr" },
        { path: "b" },
        { path: "c", language: "de" },
        { path: "d", language: "fr" },
      ]),
    ).toBe(" Some are in French and German.");
    expect(recoveredLanguagesNote([{ path: "a", language: "fr" }])).toBe(
      " Some are in French.",
    );
  });
});

describe("inlineFieldPath", () => {
  const definition = withSecondPage();
  const home = homePage(definition);
  const about = definition.pages[1]!;

  it("names a built-in section's text by its field path", () => {
    const hero = home.sections.find(({ id }) => id === "section_hero")!;
    expect(inlineFieldPath(home, hero, "title")).toBe("section_hero.title");
    const intro = about.sections[0]!;
    expect(inlineFieldPath(about, intro, "quote")).toBe(`${about.id}.${intro.id}.quote`);
  });

  it("names an item of a built-in section by the item's own id", () => {
    const hero = home.sections.find(({ id }) => id === "section_hero")!;
    const services = home.sections.find(({ id }) => id === "section_services")!;
    if (hero.type !== "hero" || services.type !== "services") {
      throw new Error("expected_hero_and_services_fixtures");
    }
    expect(inlineFieldPath(home, hero, "primaryAction.label")).toBe(
      `${hero.primaryAction.id}.label`,
    );
    expect(inlineFieldPath(home, services, "items.1.title")).toBe(
      `${services.items[1]!.id}.title`,
    );
  });

  it("names a list item of a registered section by its item id, not its position", () => {
    const section = {
      id: "section_cards",
      type: "registered" as const,
      component: "cardGrid",
      props: {
        title: "Our work",
        cards: [
          { id: "section_cards_item_2", title: "Second" },
          { id: "section_cards_item_1", title: "First" },
        ],
      },
    };
    expect(inlineFieldPath(home, section, "title")).toBe("section_cards.props.title");
    expect(inlineFieldPath(home, section, "cards.0.title")).toBe(
      "section_cards.props.cards.section_cards_item_2.title",
    );
  });
});

describe("sectionIdOfFieldPath", () => {
  const definition = withSecondPage();
  const home = homePage(definition);

  it("finds the section that holds a field, also by a nested item id", () => {
    expect(sectionIdOfFieldPath(home, "section_hero.title")).toBe("section_hero");
    expect(sectionIdOfFieldPath(home, "action_start.label")).toBe("section_hero");
    expect(sectionIdOfFieldPath(home, "service_shape.title")).toBe("section_services");
  });

  it("finds no section for a page or site field", () => {
    expect(sectionIdOfFieldPath(home, `${home.id}.seo.title`)).toBeUndefined();
    expect(sectionIdOfFieldPath(home, "nav_work.label")).toBeUndefined();
  });

  it("reads the page prefix of a page below the home page", () => {
    const about = definition.pages[1]!;
    const intro = about.sections[0]!;
    expect(sectionIdOfFieldPath(about, `${about.id}.${intro.id}.quote`)).toBe(intro.id);
  });
});

describe("the editor's order of missing texts", () => {
  it("lists this page's missing texts and the site's own, in field-list order", () => {
    const definition = withSecondPage();
    const missing = new Set([
      "section_proof.quote",
      "section_hero.title",
      `${definition.site.id}.footer`,
      `${definition.pages[1]!.id}.title`,
    ]);
    const texts = pageTranslationTexts(
      definition,
      { missingPaths: missing, outOfDate: new Map() },
      homePage(definition).id,
      installedPageComponentRegistry,
    );
    expect(texts.missing).toEqual([
      `${definition.site.id}.footer`,
      "section_hero.title",
      "section_proof.quote",
    ]);
  });
});

describe("nextMissingTranslation", () => {
  const definition = withSecondPage();
  const pageId = homePage(definition).id;
  const missing = new Set(["section_hero.title", "section_proof.quote"]);

  it("starts at the first missing text", () => {
    expect(nextMissingTranslation(definition, pageId, missing, undefined)).toBe("section_hero.title");
  });

  it("goes to the missing text after the one the owner is on, then back to the first", () => {
    expect(nextMissingTranslation(definition, pageId, missing, "section_hero.title")).toBe(
      "section_proof.quote",
    );
    expect(nextMissingTranslation(definition, pageId, missing, "section_proof.quote")).toBe(
      "section_hero.title",
    );
  });

  it("goes on from a text that was just translated", () => {
    // The hero eyebrow sits before the hero title in the field list.
    expect(nextMissingTranslation(definition, pageId, missing, "section_hero.eyebrow")).toBe(
      "section_hero.title",
    );
    expect(nextMissingTranslation(definition, pageId, new Set(), undefined)).toBeUndefined();
  });
});

describe("the field errors a language view shows (#299)", () => {
  const errors = {
    "section_hero.title": "English conflict",
    '["fr","section_hero.title"]': "French conflict",
    '["fr","section_contact.title"]': "Other French conflict",
    '["de","section_hero.title"]': "German conflict",
  };

  it("shows default-language errors only in the default language", () => {
    expect(errorsInLanguage(errors, "en", "en")).toEqual({
      "section_hero.title": "English conflict",
    });
  });

  it("shows the errors of the language on screen under each field path", () => {
    expect(errorsInLanguage(errors, "fr", "en")).toEqual({
      "section_hero.title": "French conflict",
      "section_contact.title": "Other French conflict",
    });
  });
});

describe("the note a conflict shows (#299)", () => {
  it("names the languages of the texts that changed elsewhere", () => {
    expect(
      conflictNote({
        "section_hero.title": "English conflict",
        '["fr","section_proof.quote"]': "French conflict",
      }),
    ).toBe(
      "Something you have not saved was changed elsewhere. Some of it is in French.",
    );
  });

  // #456: an English conflict needs words too. The status and the
  // "Reload latest" button alone do not say that something changed elsewhere.
  it("says something changed elsewhere when every conflict is in the default language", () => {
    expect(conflictNote({ "section_hero.title": "English conflict" })).toBe(
      "Something you have not saved was changed elsewhere.",
    );
  });

  it("says something changed elsewhere for a conflict with no field named", () => {
    expect(conflictNote({})).toBe("Something you have not saved was changed elsewhere.");
  });
});

// #543: a page structure conflict is keyed by the page's slot id. The note
// names the page by its title, so the Owner knows which page it is about.
describe("the note for a page structure conflict (#543)", () => {
  const definition = withSecondPage();
  const [home, second] = definition.pages as [SitePage, SitePage];
  const structure = "The page structure changed elsewhere.";

  it("names the page whose sections changed", () => {
    expect(conflictNote({ [pageCompositionSlotId(home)]: structure }, definition.pages)).toBe(
      `Something you have not saved was changed elsewhere. It is about the sections on the page “${home.title}”.`,
    );
  });

  it("names two pages as a list", () => {
    expect(
      conflictNote(
        {
          [pageCompositionSlotId(home)]: structure,
          [pageCompositionSlotId(second)]: structure,
        },
        definition.pages,
      ),
    ).toBe(
      `Something you have not saved was changed elsewhere. It is about the sections on the pages “${home.title}” and “${second.title}”.`,
    );
  });

  it("names the language first, and then the page", () => {
    expect(
      conflictNote(
        {
          '["fr","section_proof.quote"]': "French conflict",
          [pageCompositionSlotId(second)]: structure,
        },
        definition.pages,
      ),
    ).toBe(
      `Something you have not saved was changed elsewhere. Some of it is in French. It is about the sections on the page “${second.title}”.`,
    );
  });
});

/**
 * Issue #298: the count of missing translations MCP gives for a page is the
 * count the page editor shows. Both read `editorPageFieldPaths`. The count
 * holds the page's own texts and the texts of the whole site. Issue #300 took
 * the texts of the posts out: a post counts them on its own.
 */
describe("a page's missing translations in the editor and through MCP", () => {
  const registry = installedPageComponentRegistry;

  const postId = createBlogPostId("11111111-1111-4111-8111-111111111111");
  const withPost: SiteDefinition = twoLanguages({
    ...referenceSiteDefinition,
    blog: {
      ...referenceSiteDefinition.blog,
      posts: [
        {
          id: postId,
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
  });

  /** Every text translated, except the ones at `untranslated`. */
  function translatedExcept(untranslated: ReadonlyArray<string>): SiteDefinition {
    let definition = withPost;
    for (const field of listTranslatableSiteFields(definition, registry)) {
      if (untranslated.includes(field.path) || field.value === "") continue;
      definition = setTranslation(definition, "fr", field.path, field.value, registry);
    }
    return definition;
  }

  function editorCount(definition: SiteDefinition, pageId: string): number {
    const view = editorLanguageView(definition, "fr", registry);
    return pageTranslationTexts(definition, view, pageId, registry).missing.length;
  }

  async function mcpCounts(definition: SiteDefinition) {
    const principal: McpConnectionPrincipal = {
      connectionId: "connection-counts",
      actorId: "actor-counts",
      clientId: "https://client.example/mcp.json",
      siteId: definition.site.id,
      scopes: [mcpInitialScope],
    };
    const read = createMcpReadApplication({
      site: createSiteApplication({
        siteId: definition.site.id,
        publishedSites: createInMemoryPublishedSiteRepository([
          createPublishedSiteBundle(definition),
        ]),
      }),
      siteMetadata: {
        canonicalUrl: "https://foundry.example",
        locale: "en-CA",
        timeZone: "America/Vancouver",
        async getLiveRelease() {
          return null;
        },
      },
      connections: {
        async findCurrentConnection() {
          return { ...principal, status: "active" as const };
        },
        async recordInvocation() {},
      },
      cursors: {
        async encode() {
          return "unused";
        },
        async decode() {
          throw new Error("unused");
        },
      },
      pageComponents: registry,
      now: () => "2026-12-14T12:00:00.000Z",
    });
    const site = (await read.getSite(principal, { language: "fr" })) as {
      result: {
        translationCounts: ReadonlyArray<{
          kind: string;
          contentId: string;
          missing: number;
          outOfDate: number;
        }>;
      };
    };
    return (kind: string, contentId: string) =>
      site.result.translationCounts.find(
        (entry) => entry.kind === kind && entry.contentId === contentId,
      );
  }

  it("counts an untranslated site name on the page, the same in both", async () => {
    const definition = translatedExcept([`${referenceSiteDefinition.site.id}.name`]);
    const homeId = homePage(definition).id;

    expect(editorCount(definition, homeId)).toBe(1);
    expect((await mcpCounts(definition))("page", homeId)).toMatchObject({
      missing: 1,
    });
  });

  it("counts an untranslated post title on the post and on no page, the same in both", async () => {
    const definition = translatedExcept([`${postId}.title`]);
    const counts = await mcpCounts(definition);

    for (const page of definition.pages) {
      expect(editorCount(definition, page.id)).toBe(0);
      expect(counts("page", page.id)).toMatchObject({ missing: 0 });
    }
    expect(counts("post", postId)).toMatchObject({ missing: 1 });
  });

  it("never sends Next missing text to a post text, which the Pages editor does not show", () => {
    const definition = translatedExcept(["section_hero.title", `${postId}.title`]);
    const view = editorLanguageView(definition, "fr", registry);
    const homeId = homePage(definition).id;

    expect(view.missingPaths.has(`${postId}.title`)).toBe(true);
    expect(
      nextMissingTranslation(view.definition, homeId, view.missingPaths, undefined),
    ).toBe("section_hero.title");
    expect(
      nextMissingTranslation(
        view.definition,
        homeId,
        view.missingPaths,
        "section_hero.title",
      ),
    ).toBe("section_hero.title");
    expect(
      nextMissingTranslation(view.definition, homeId, new Set([`${postId}.title`]), undefined),
    ).toBeUndefined();
  });
});

/** Issue #300: the editor's words about translations and section languages. */
describe("the language controls of the editor", () => {
  const threeLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr", "de"], addressMode: "prefixed" },
    },
  };
  const homeId = homePage(referenceSiteDefinition).id;

  it("names the languages a default-language text has a translation in", () => {
    const definition = setTranslation(
      setTranslation(threeLanguages, "fr", "section_hero.title", "Titre"),
      "de",
      "section_hero.title",
      "Titel",
    );

    expect(translatedLanguagesByPath(definition).get("section_hero.title")).toEqual([
      "fr",
      "de",
    ]);
    expect(translatedLanguagesByPath(definition).has("section_hero.summary")).toBe(false);
    expect(translationExistsHint(["fr"])).toBe(
      "French exists for this text. It will be marked for checking.",
    );
    expect(translationExistsHint(["fr", "de"])).toBe(
      "French and German exist for this text. They will be marked for checking.",
    );
  });

  it("hides a section added in French in every other language (decision 13)", () => {
    const hidden = hideOutsideLanguage(threeLanguages, homeId, "section_hero", "fr");

    expect(
      homePage(hidden).sections.find(({ id }) => id === "section_hero")?.hiddenIn,
    ).toEqual(["en", "de"]);
  });

  it("says where a hidden section is shown", () => {
    const section = { ...homePage(threeLanguages).sections[0]!, hiddenIn: ["en", "de"] };

    expect(sectionShownOnlyNote(section, threeLanguages.site.languages)).toBe(
      "Shown in French only",
    );
    expect(
      sectionShownOnlyNote({ ...section, hiddenIn: ["en"] }, threeLanguages.site.languages),
    ).toBe("Shown in French and German only");
  });
});
