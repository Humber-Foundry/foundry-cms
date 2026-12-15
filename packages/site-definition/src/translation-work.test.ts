import { describe, expect, it } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  homePage,
  listTranslatableSiteFields,
  referenceSiteDefinition,
  serializeRichTextDocument,
  setTranslation,
  translationWork,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "./index";

/**
 * Issue #298: an agent translates from one list. For one language, the list
 * holds every text that has no translation and every translation whose
 * default-language text changed after it was written.
 */
const homeId = homePage(referenceSiteDefinition).id;
const siteId = referenceSiteDefinition.site.id;

function twoLanguageSite(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
}

function changed(
  definition: SiteDefinition,
  path: string,
  value: string,
  format: "plainText" | "richText" = "plainText",
) {
  const result = updateEditableSiteField(
    definition,
    { path, format, value } as SiteDefinitionEdit,
  );
  if (result === null) throw new Error(`no field at ${path}`);
  return result;
}

describe("the translation work of one language", () => {
  it("lists every missing text, the same paths the editor marks", () => {
    const definition = twoLanguageSite();

    const work = translationWork(definition, "fr");

    const missing = work.filter(({ status }) => status === "missing");
    expect(new Set(missing.map(({ path }) => path))).toEqual(
      editorLanguageView(definition, "fr").missingPaths,
    );
    expect(work.every(({ status }) => status === "missing")).toBe(true);
    expect(work.find(({ path }) => path === "section_hero.title")).toEqual({
      path: "section_hero.title",
      format: "plainText",
      owner: { kind: "page", pageId: homeId },
      status: "missing",
      defaultValue: expect.any(String),
    });
  });

  it("takes a text off the list when its translation is written", () => {
    const definition = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_hero.title",
      "Une bonne idée.",
    );

    expect(
      translationWork(definition, "fr").map(({ path }) => path),
    ).not.toContain("section_hero.title");
  });

  it("lists an out-of-date translation with the old and the new default-language text", () => {
    const written = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_hero.title",
      "Une bonne idée.",
    );
    const oldText = listTranslatableSiteFields(written).find(
      ({ path }) => path === "section_hero.title",
    )!.value;
    const definition = changed(written, "section_hero.title", "A new idea.");

    expect(
      translationWork(definition, "fr").find(
        ({ path }) => path === "section_hero.title",
      ),
    ).toEqual({
      path: "section_hero.title",
      format: "plainText",
      owner: { kind: "page", pageId: homeId },
      status: "outOfDate",
      defaultValue: "A new idea.",
      basis: oldText,
      value: "Une bonne idée.",
    });
  });

  it("lists rich text as a document, and site text with the site as its owner", () => {
    const written = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_contact.body",
      createRichTextDocumentFromPlainText("Écrivez-nous."),
    );
    const definition = changed(
      written,
      "section_contact.body",
      serializeRichTextDocument(
        createRichTextDocumentFromPlainText("Write to us today."),
      ),
      "richText",
    );
    const work = translationWork(definition, "fr");

    expect(work.find(({ path }) => path === "section_contact.body")).toEqual(
      expect.objectContaining({
        format: "richText",
        status: "outOfDate",
        defaultValue: createRichTextDocumentFromPlainText("Write to us today."),
        value: createRichTextDocumentFromPlainText("Écrivez-nous."),
      }),
    );
    expect(work.find(({ path }) => path === `${siteId}.name`)).toEqual(
      expect.objectContaining({ owner: { kind: "site" }, status: "missing" }),
    );
  });

  it("leaves out a section hidden in the language", () => {
    const definition: SiteDefinition = {
      ...twoLanguageSite(),
      pages: twoLanguageSite().pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_hero" ? { ...section, hiddenIn: ["fr"] } : section,
        ),
      })),
    };

    expect(
      translationWork(definition, "fr").some(({ path }) =>
        path.startsWith("section_hero."),
      ),
    ).toBe(false);
  });

  it("is empty in the default language", () => {
    expect(translationWork(twoLanguageSite(), "en")).toEqual([]);
  });
});

/**
 * Issue #300: the editor marks a translation whose default-language text
 * changed, and shows the old and the new default-language text side by side.
 * It reads the same rule as the translation list.
 */
describe("the out-of-date translations of the editor language view", () => {
  it("lists a plain text with its old and its new default-language text", () => {
    const written = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_hero.title",
      "Une bonne idée.",
    );
    const oldText = listTranslatableSiteFields(written).find(
      ({ path }) => path === "section_hero.title",
    )!.value;
    const definition = changed(written, "section_hero.title", "A new idea.");

    expect(
      editorLanguageView(definition, "fr").outOfDate.get("section_hero.title"),
    ).toEqual({ basis: oldText, current: "A new idea.", value: "Une bonne idée." });
  });

  it("lists a rich text with both documents", () => {
    const written = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_contact.body",
      createRichTextDocumentFromPlainText("Écrivez-nous."),
    );
    const before = listTranslatableSiteFields(written).find(
      ({ path }) => path === "section_contact.body",
    )!.value;
    const definition = changed(
      written,
      "section_contact.body",
      serializeRichTextDocument(createRichTextDocumentFromPlainText("Write to us today.")),
      "richText",
    );

    expect(
      editorLanguageView(definition, "fr").outOfDate.get("section_contact.body"),
    ).toEqual({
      basis: before,
      current: createRichTextDocumentFromPlainText("Write to us today."),
      value: createRichTextDocumentFromPlainText("Écrivez-nous."),
    });
  });

  it("clears the mark when the translation is confirmed with the same text", () => {
    const written = setTranslation(
      twoLanguageSite(),
      "fr",
      "section_hero.title",
      "Une bonne idée.",
    );
    const definition = changed(written, "section_hero.title", "A new idea.");
    const confirmed = setTranslation(definition, "fr", "section_hero.title", "Une bonne idée.");

    expect(editorLanguageView(confirmed, "fr").outOfDate.size).toBe(0);
    expect(
      findTranslationBasis(confirmed, "section_hero.title"),
    ).toBe("A new idea.");
  });

  it("marks nothing in the default language, nor in a hidden section", () => {
    const written = setTranslation(twoLanguageSite(), "fr", "section_hero.title", "Une idée.");
    const definition = changed(written, "section_hero.title", "A new idea.");
    const hidden: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_hero" ? { ...section, hiddenIn: ["fr"] } : section,
        ),
      })),
    };

    expect(editorLanguageView(definition, "en").outOfDate.size).toBe(0);
    expect(editorLanguageView(hidden, "fr").outOfDate.size).toBe(0);
  });
});

function findTranslationBasis(definition: SiteDefinition, path: string) {
  return definition.pages.find(({ id }) => id === homeId)?.translations?.fr?.[path]
    ?.basis;
}
