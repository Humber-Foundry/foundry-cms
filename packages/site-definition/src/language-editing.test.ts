import { describe, expect, it } from "vitest";

import {
  applyLanguageViewChange,
  applySiteDefinitionEdits,
  clearTranslation,
  createPageComponentRegistry,
  editorLanguageView,
  pruneTranslations,
  translationChanges,
  translationSaveChanges,
  createRichTextDocumentFromPlainText,
  serializeRichTextDocument,
  createRegisteredPageComponent,
  findTranslation,
  foundationPageComponentRegistry,
  homePage,
  isBaseSiteDefinition,
  isSiteDefinitionWithPageComponents,
  languageView,
  listTranslatableSiteFields,
  referenceSiteDefinition,
  setSectionHiddenIn,
  setTranslation,
  TranslationRefusedError,
  updateEditableSiteField,
  type RegisteredPageSection,
  type SiteDefinition,
  type SitePage,
} from "./index";

/**
 * Issue #299: the editor writes translations, so the text of an
 * installation-registered section must be translatable when the caller gives
 * the component registry (ADR-0059 section 3).
 */
const cardGridComponent = createRegisteredPageComponent({
  type: "cardGrid",
  label: "Card grid",
  fields: {
    title: { control: "text", label: "Title", defaultValue: "Our work" },
    imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-workshop.svg" },
    cards: {
      control: "array",
      label: "Cards",
      minItems: 1,
      maxItems: 4,
      fields: {
        title: { control: "text", label: "Title", defaultValue: "A card" },
        href: { control: "url", label: "Link", defaultValue: "mailto:hello@example.com" },
      },
      defaultValue: [
        { title: "First card", href: "mailto:hello@example.com" },
        { title: "Second card", href: "mailto:hello@example.com" },
      ],
    },
  },
});

const registry = createPageComponentRegistry(foundationPageComponentRegistry, [
  cardGridComponent,
]);

const homeId = homePage(referenceSiteDefinition).id;

/** The reference site in English and French, with a card grid on its home page. */
function twoLanguageSiteWithCards(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === homeId
        ? {
            ...page,
            sections: [...page.sections, cardGridComponent.createDefault("section_cards")],
          }
        : page,
    ),
  };
}

function cardGrid(definition: SiteDefinition): RegisteredPageSection {
  return homePage(definition).sections.find(
    (section): section is RegisteredPageSection => section.id === "section_cards",
  )!;
}

describe("translations of registered section text", () => {
  it("lists registered text as translatable only with the registry", () => {
    const definition = twoLanguageSiteWithCards();
    const paths = (fields: ReturnType<typeof listTranslatableSiteFields>) =>
      fields.map(({ path }) => path).filter((path) => path.startsWith("section_cards."));

    expect(paths(listTranslatableSiteFields(definition))).toEqual([]);
    expect(paths(listTranslatableSiteFields(definition, registry))).toEqual([
      "section_cards.props.title",
      "section_cards.props.cards.section_cards_item_1.title",
      "section_cards.props.cards.section_cards_item_2.title",
    ]);
    expect(
      listTranslatableSiteFields(definition, registry).find(
        ({ path }) => path === "section_cards.props.title",
      )?.owner,
    ).toEqual({ kind: "page", pageId: homeId });
  });

  it("stores a registered text translation on its page and shows it in the language view", () => {
    const definition = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_cards.props.cards.section_cards_item_2.title",
      "Deuxième carte",
      registry,
    );

    expect(
      findTranslation(
        definition,
        "fr",
        "section_cards.props.cards.section_cards_item_2.title",
        registry,
      ),
    ).toEqual({ value: "Deuxième carte", basis: "Second card" });
    expect(isSiteDefinitionWithPageComponents(definition, registry)).toBe(true);
    // The base check has no registry, so it leaves a path inside a registered
    // section to the registry's check.
    expect(isBaseSiteDefinition(definition)).toBe(true);
    // The default-language text does not change.
    expect(cardGrid(definition).props.cards).toEqual([
      expect.objectContaining({ title: "First card" }),
      expect.objectContaining({ title: "Second card" }),
    ]);

    const french = languageView(definition, "fr", registry);
    expect(cardGrid(french.definition).props.cards).toEqual([
      expect.objectContaining({ title: "First card" }),
      expect.objectContaining({ title: "Deuxième carte" }),
    ]);
    expect(french.defaultTextPaths).toContain(
      "section_cards.props.cards.section_cards_item_1.title",
    );
  });

  it("refuses a translation of a registered prop that is not text", () => {
    expect(() =>
      setTranslation(
        twoLanguageSiteWithCards(),
        "fr",
        "section_cards.props.imageSrc",
        "/other.svg",
        registry,
      ),
    ).toThrow(TranslationRefusedError);
  });

  it("refuses a stored translation of a registered path the registry does not list", () => {
    const definition = twoLanguageSiteWithCards();
    const stored: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id === homeId
          ? {
              ...page,
              translations: {
                fr: { "section_cards.props.imageSrc": { value: "/x.svg", basis: "/foundry-workshop.svg" } },
              },
            }
          : page,
      ),
    };

    expect(isSiteDefinitionWithPageComponents(stored, registry)).toBe(false);
  });

  it("refuses a registered text translation the component would refuse", () => {
    const definition = twoLanguageSiteWithCards();
    const stored: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id === homeId
          ? {
              ...page,
              translations: {
                fr: { "section_cards.props.title": { value: "", basis: "Our work" } },
              },
            }
          : page,
      ),
    };

    expect(isSiteDefinitionWithPageComponents(stored, registry)).toBe(false);
  });
});

describe("the editor's language view", () => {
  it("is the definition itself in the default language", () => {
    const definition = twoLanguageSiteWithCards();
    const view = editorLanguageView(definition, "en", registry);
    expect(view.definition).toBe(definition);
    expect(view.missingPaths.size).toBe(0);
  });

  it("shows each translation and marks every text with no translation as missing", () => {
    const definition = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_hero.title",
      "Une bonne idée, utile.",
      registry,
    );
    const view = editorLanguageView(definition, "fr", registry);
    const hero = homePage(view.definition).sections.find(({ id }) => id === "section_hero")!;

    expect(hero).toMatchObject({ title: "Une bonne idée, utile." });
    expect(view.missingPaths.has("section_hero.title")).toBe(false);
    expect(view.missingPaths.has("section_hero.eyebrow")).toBe(true);
    expect(view.missingPaths.has("section_cards.props.title")).toBe(true);
    // A missing SEO title still needs French in the editor.
    expect(view.missingPaths.has(`${homeId}.seo.title`)).toBe(true);
    // A web address with no translation keeps the default one (decision 4).
    expect([...view.missingPaths].some((path) => path.endsWith(".slug"))).toBe(false);
    // The stored translations stay, so the view can be turned back into a draft.
    expect(homePage(view.definition).translations).toEqual(
      homePage(definition).translations,
    );
  });

  it("does not count text in a section hidden in that language", () => {
    const definition = twoLanguageSiteWithCards();
    const hidden: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          section.id === "section_proof" ? { ...section, hiddenIn: ["fr"] } : section,
        ),
      })),
    };
    const view = editorLanguageView(hidden, "fr", registry);
    expect(view.missingPaths.has("section_proof.quote")).toBe(false);
    expect(view.missingPaths.has("section_hero.title")).toBe(true);
  });
});

describe("a change made in the French view", () => {
  function frenchChange(
    definition: SiteDefinition,
    change: (view: SiteDefinition) => SiteDefinition,
  ): SiteDefinition {
    const before = editorLanguageView(definition, "fr", registry).definition;
    return applyLanguageViewChange(definition, "fr", before, change(before), registry);
  }

  function withHome(
    definition: SiteDefinition,
    sections: (sections: SitePage["sections"]) => SitePage["sections"],
  ): SiteDefinition {
    return {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id === homeId ? { ...page, sections: sections(page.sections) } : page,
      ),
    };
  }

  it("writes typed text as a translation and changes no English text", () => {
    const definition = twoLanguageSiteWithCards();
    const changed = frenchChange(definition, (view) =>
      withHome(view, (sections) =>
        sections.map((section) =>
          section.id === "section_hero"
            ? { ...section, title: "Une bonne idée, utile." }
            : section.id === "section_cards" && section.type === "registered"
              ? { ...section, props: { ...section.props, title: "Nos travaux" } }
              : section,
        ),
      ),
    );

    expect(homePage(changed).sections).toEqual(homePage(definition).sections);
    expect(findTranslation(changed, "fr", "section_hero.title", registry)).toEqual({
      value: "Une bonne idée, utile.",
      basis: "Turn a good idea into something people can use.",
    });
    expect(findTranslation(changed, "fr", "section_cards.props.title", registry)).toEqual({
      value: "Nos travaux",
      basis: "Our work",
    });
    expect(isSiteDefinitionWithPageComponents(changed, registry)).toBe(true);
  });

  it("moves a section in the shared layout and keeps the translations", () => {
    const definition = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_proof.quote",
      "Une citation.",
      registry,
    );
    const changed = frenchChange(definition, (view) =>
      withHome(view, (sections) => {
        const proof = sections.find(({ id }) => id === "section_proof")!;
        return [proof, ...sections.filter(({ id }) => id !== "section_proof")];
      }),
    );

    expect(homePage(changed).sections.map(({ id }) => id)[0]).toBe("section_proof");
    // The English text of the moved section is the English text, not the French.
    expect(homePage(changed).sections[0]).toEqual(
      homePage(definition).sections.find(({ id }) => id === "section_proof"),
    );
    expect(findTranslation(changed, "fr", "section_proof.quote", registry)?.value).toBe(
      "Une citation.",
    );
  });

  it("removes the translations of a removed section", () => {
    const definition = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_cards.props.title",
      "Nos travaux",
      registry,
    );
    const changed = frenchChange(definition, (view) =>
      withHome(view, (sections) => sections.filter(({ id }) => id !== "section_cards")),
    );

    expect(homePage(changed).translations).toBeUndefined();
    expect(isSiteDefinitionWithPageComponents(changed, registry)).toBe(true);
  });

  it("returns the change as it is in the default language", () => {
    const definition = twoLanguageSiteWithCards();
    const after = withHome(definition, (sections) => sections.slice(1));
    expect(applyLanguageViewChange(definition, "en", definition, after, registry)).toBe(after);
  });
});

describe("pruning translations", () => {
  it("keeps a registered text translation when no registry is given", () => {
    const definition = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_cards.props.title",
      "Nos travaux",
      registry,
    );
    expect(pruneTranslations(definition)).toEqual(definition);
  });
});

describe("the translation changes between two drafts", () => {
  it("lists each written and each removed translation", () => {
    const persisted = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_hero.title",
      "Titre",
      registry,
    );
    const working = clearTranslation(
      setTranslation(persisted, "fr", "section_cards.props.title", "Nos travaux", registry),
      "fr",
      "section_hero.title",
    );

    expect(translationChanges(persisted, working)).toEqual({
      written: [{ language: "fr", path: "section_cards.props.title", value: "Nos travaux" }],
      cleared: [{ language: "fr", path: "section_hero.title" }],
    });
    expect(translationChanges(working, working)).toEqual({ written: [], cleared: [] });
  });
});

describe("the translations a save carries (#299)", () => {
  // Moved from the reference site's editor-language tests: the editor and the
  // MCP write tools call this one function.
  const twoLanguages = (): SiteDefinition => ({
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  });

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

    expect(translationSaveChanges(persisted, working, undefined)).toEqual({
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
    expect(translationSaveChanges(twoLanguages(), twoLanguages(), undefined)).toEqual({
      edits: [],
      cleared: [],
    });
  });

  it("carries a translated registered-section text when given the registry", () => {
    const persisted = twoLanguageSiteWithCards();
    const working = setTranslation(
      persisted,
      "fr",
      "section_cards.props.cards.section_cards_item_1.title",
      "Première carte",
      registry,
    );

    expect(translationSaveChanges(persisted, working, registry)).toEqual({
      edits: [
        {
          path: "section_cards.props.cards.section_cards_item_1.title",
          format: "plainText",
          value: "Première carte",
          language: "fr",
        },
      ],
      cleared: [],
    });
  });

  it("does not carry registered-section text without the registry", () => {
    const persisted = setTranslation(
      twoLanguageSiteWithCards(),
      "fr",
      "section_cards.props.title",
      "Nos travaux",
      registry,
    );
    const working = clearTranslation(
      setTranslation(
        persisted,
        "fr",
        "section_cards.props.cards.section_cards_item_1.title",
        "Première carte",
        registry,
      ),
      "fr",
      "section_cards.props.title",
    );

    // Without the registry the text has no field: no write and no clear.
    expect(translationSaveChanges(persisted, working, undefined)).toEqual({
      edits: [],
      cleared: [],
    });
    // With it, both are carried.
    expect(translationSaveChanges(persisted, working, registry)).toEqual({
      edits: [
        {
          path: "section_cards.props.cards.section_cards_item_1.title",
          format: "plainText",
          value: "Première carte",
          language: "fr",
        },
      ],
      cleared: [{ language: "fr", path: "section_cards.props.title" }],
    });
  });
});

describe("a field edit that names a language", () => {
  it("writes a translation and leaves the default-language text alone", () => {
    const definition = twoLanguageSiteWithCards();
    const edited = updateEditableSiteField(
      definition,
      { path: "section_cards.props.title", value: "Nos travaux", language: "fr" },
      registry,
    )!;

    expect(cardGrid(edited).props.title).toBe("Our work");
    expect(findTranslation(edited, "fr", "section_cards.props.title", registry)).toEqual({
      value: "Nos travaux",
      basis: "Our work",
    });
  });

  it("is an ordinary edit when it names the default language", () => {
    const edited = updateEditableSiteField(
      twoLanguageSiteWithCards(),
      { path: "section_hero.title", value: "New", language: "en" },
      registry,
    )!;
    expect(homePage(edited).sections[0]).toMatchObject({ title: "New" });
    expect(homePage(edited).translations).toBeUndefined();
  });

  it("is refused for a shared field, an unknown language or text the field refuses", () => {
    const definition = twoLanguageSiteWithCards();
    expect(
      updateEditableSiteField(definition, { path: "nav_work.href", value: "#x", language: "fr" }),
    ).toBeNull();
    expect(
      updateEditableSiteField(definition, { path: "section_hero.title", value: "x", language: "de" }),
    ).toBeNull();
    expect(
      updateEditableSiteField(definition, { path: "section_hero.title", value: " ", language: "fr" }),
    ).toBeNull();
  });

  it("is applied in a batch after the default-language edits, so basis is the new text", () => {
    const result = applySiteDefinitionEdits(
      twoLanguageSiteWithCards(),
      [
        { path: "section_hero.title", value: "Le titre", language: "fr" },
        { path: "section_hero.title", value: "The new title" },
      ],
      (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(homePage(result.definition).sections[0]).toMatchObject({ title: "The new title" });
    expect(findTranslation(result.definition, "fr", "section_hero.title")).toEqual({
      value: "Le titre",
      basis: "The new title",
    });
  });

  it("is refused in a batch when it names a language the site does not have", () => {
    const result = applySiteDefinitionEdits(
      twoLanguageSiteWithCards(),
      [{ path: "section_hero.title", value: "Titel", language: "de" }],
      (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
      registry,
    );
    expect(result).toEqual({
      ok: false,
      errors: { "section_hero.title": "This site has no other language de." },
    });
  });
});

/**
 * Issue #300: "Hide in French" in the section menu, and a section added in
 * the French view that starts hidden in the other languages (decision 13).
 */
describe("hiding a section in one language", () => {
  const twoLanguages = (): SiteDefinition => ({
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  });
  const homeId = homePage(referenceSiteDefinition).id;
  const hiddenIn = (definition: SiteDefinition) =>
    homePage(definition).sections.find(({ id }) => id === "section_hero")?.hiddenIn;

  it("adds the language to the section's list, and takes it out again", () => {
    const hidden = setSectionHiddenIn(twoLanguages(), homeId, "section_hero", "fr", true);
    expect(hiddenIn(hidden)).toEqual(["fr"]);

    const shown = setSectionHiddenIn(hidden, homeId, "section_hero", "fr", false);
    expect(hiddenIn(shown)).toBeUndefined();
    expect(homePage(shown).sections.find(({ id }) => id === "section_hero")).not.toHaveProperty(
      "hiddenIn",
    );
  });

  it("changes nothing for a section the page does not hold", () => {
    const definition = twoLanguages();
    expect(setSectionHiddenIn(definition, homeId, "section_none", "fr", true)).toBe(definition);
  });
});
