import { describe, expect, it } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  conflictNote,
  errorsInLanguage,
  inlineFieldPath,
  languageName,
  recoveredLanguagesNote,
  missingTranslationsInFieldOrder,
  nextMissingTranslation,
  sectionIdOfFieldPath,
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

describe("languageName", () => {
  it("names a language in English, the dashboard language", () => {
    expect(languageName("fr")).toBe("French");
    expect(languageName("en")).toBe("English");
    expect(languageName("fr-CA")).toBe("Canadian French");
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

describe("missingTranslationsInFieldOrder", () => {
  it("lists this page's missing texts and the site's own, in field-list order", () => {
    const definition = withSecondPage();
    const missing = new Set([
      "section_proof.quote",
      "section_hero.title",
      `${definition.site.id}.footer`,
      `${definition.pages[1]!.id}.title`,
    ]);
    expect(missingTranslationsInFieldOrder(definition, homePage(definition).id, missing)).toEqual([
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
      "Text you have not saved was changed elsewhere. Some of it is in French.",
    );
  });

  it("says nothing when every conflict is in the default language", () => {
    expect(conflictNote({ "section_hero.title": "English conflict" })).toBe("");
  });
});
