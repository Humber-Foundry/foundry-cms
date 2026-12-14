import { describe, expect, it } from "vitest";

import {
  clearTranslation,
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
  serializeRichTextDocument,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  inlineFieldPath,
  languageName,
  recoveredLanguagesNote,
  missingTranslationsInFieldOrder,
  nextMissingTranslation,
  sectionIdOfFieldPath,
  translationSaveChanges,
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

describe("translationSaveChanges", () => {
  it("turns written translations into edits that name their language", () => {
    const persisted = setTranslation(twoLanguages(), "fr", "section_hero.eyebrow", "Avant");
    const working = clearTranslation(
      setTranslation(
        setTranslation(persisted, "fr", "section_hero.title", "Titre"),
        "fr",
        "section_contact.body",
        createRichTextDocumentFromPlainText("Écrivez-nous."),
      ),
      "fr",
      "section_hero.eyebrow",
    );

    expect(translationSaveChanges(persisted, working)).toEqual({
      edits: [
        { path: "section_hero.title", format: "plainText", value: "Titre", language: "fr" },
        {
          path: "section_contact.body",
          format: "richText",
          value: serializeRichTextDocument(
            createRichTextDocumentFromPlainText("Écrivez-nous."),
          ),
          language: "fr",
        },
      ],
      cleared: [{ language: "fr", path: "section_hero.eyebrow" }],
    });
  });

  it("has nothing to save for a draft with no translation change", () => {
    expect(translationSaveChanges(twoLanguages(), twoLanguages())).toEqual({
      edits: [],
      cleared: [],
    });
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
