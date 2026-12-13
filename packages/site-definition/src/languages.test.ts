import { describe, expect, it } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  findTranslation,
  homePage,
  isBaseSiteDefinition,
  isSiteDefinition,
  isTranslationOutOfDate,
  languageView,
  listTranslatableSiteFields,
  referenceSiteDefinition,
  serializeSiteDefinitionRichTextForPublication,
  serializeTranslatedRichTextForPublication,
  setTranslation,
  TranslationRefusedError,
  type SiteDefinition,
} from "./index";

const homeId = homePage(referenceSiteDefinition).id;
const siteId = referenceSiteDefinition.site.id;

/**
 * The reference site with two languages and a second page, before any
 * translation is written. The about page links to nothing, so taking it out of
 * a language leaves no link without a page.
 */
function twoLanguageSite(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: [
      home,
      {
        id: "page_about",
        slug: "about",
        title: "About us",
        seo: { title: "", description: "", keywords: [], shareImage: null },
        sections: [],
      },
    ],
  };
}

/** The two-language site with French text in a few fields. */
function translatedSite(): SiteDefinition {
  let definition = twoLanguageSite();
  definition = setTranslation(definition, "fr", `${siteId}.name`, "Référence Foundry");
  definition = setTranslation(definition, "fr", "section_hero.title", "Une bonne idée, utile.");
  definition = setTranslation(
    definition,
    "fr",
    "section_contact.body",
    createRichTextDocumentFromPlainText("Écrivez-nous."),
  );
  definition = setTranslation(definition, "fr", "page_about.slug", "a-propos");
  return definition;
}

function withHiddenProof(definition: SiteDefinition): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id !== homeId
        ? page
        : {
            ...page,
            sections: page.sections.map((section) =>
              section.id === "section_proof"
                ? { ...section, hiddenIn: ["fr"] }
                : section,
            ),
          },
    ),
  };
}

describe("the language view", () => {
  it("holds the French text, takes out hidden sections, and reports the default-text paths", () => {
    const definition = withHiddenProof(translatedSite());
    expect(isSiteDefinition(definition)).toBe(true);

    const { definition: french, defaultTextPaths } = languageView(definition, "fr");
    const home = homePage(french);

    expect(french.site.name).toBe("Référence Foundry");
    expect(home.sections.find(({ id }) => id === "section_hero")).toMatchObject({
      title: "Une bonne idée, utile.",
    });
    expect(home.sections.find(({ id }) => id === "section_contact")).toMatchObject({
      body: createRichTextDocumentFromPlainText("Écrivez-nous."),
    });
    expect(home.sections.map(({ id }) => id)).not.toContain("section_proof");
    expect(french.pages.find(({ id }) => id === "page_about")?.slug).toBe("a-propos");

    // Text with no French shows the English text, and its path is reported.
    expect(defaultTextPaths.has("section_hero.eyebrow")).toBe(true);
    expect(defaultTextPaths.has(`${siteId}.footer`)).toBe(true);
    // Translated text, a hidden section and a web address are not reported.
    expect(defaultTextPaths.has("section_hero.title")).toBe(false);
    expect(defaultTextPaths.has(`${siteId}.name`)).toBe(false);
    expect(defaultTextPaths.has("section_proof.quote")).toBe(false);
    expect(defaultTextPaths.has("page_about.slug")).toBe(false);

    // The view is an ordinary one-language definition.
    expect(isSiteDefinition(french)).toBe(true);
    expect(JSON.stringify(french)).not.toContain("translations");
    expect(JSON.stringify(french)).not.toContain("hiddenIn");
  });

  it("leaves a missing French SEO title and description blank (decision 16)", () => {
    const { definition: french, defaultTextPaths } = languageView(
      translatedSite(),
      "fr",
    );

    expect(homePage(french).seo.title).toBe("");
    expect(homePage(french).seo.description).toBe("");
    expect(defaultTextPaths.has(`${homeId}.seo.title`)).toBe(false);
  });

  it("shows the default language with no translation and nothing reported", () => {
    const definition = withHiddenProof(translatedSite());
    const { definition: english, defaultTextPaths } = languageView(definition, "en");

    expect(english.site.name).toBe(referenceSiteDefinition.site.name);
    expect(homePage(english).sections.map(({ id }) => id)).toContain("section_proof");
    expect(defaultTextPaths.size).toBe(0);
  });

  it("takes out a page not shown in a language, and its navigation item", () => {
    const definition = twoLanguageSite();
    const withNavigation: SiteDefinition = {
      ...definition,
      site: {
        ...definition.site,
        navigation: [
          ...definition.site.navigation,
          { id: "nav_about", label: "About", href: "page:page_about" },
        ],
      },
      pages: definition.pages.map((page) =>
        page.id === "page_about" ? { ...page, languages: ["en"] } : page,
      ),
    };
    expect(isSiteDefinition(withNavigation)).toBe(true);

    const french = languageView(withNavigation, "fr").definition;

    expect(french.pages.map(({ id }) => id)).toStrictEqual([homeId]);
    expect(french.site.navigation.map(({ id }) => id)).not.toContain("nav_about");
    expect(languageView(withNavigation, "en").definition.pages).toHaveLength(2);
  });

  it("refuses a language the site does not have", () => {
    expect(() => languageView(twoLanguageSite(), "de")).toThrow(
      "site_language_unknown",
    );
  });
});

describe("a translation's basis", () => {
  it("stores a copy of the default-language value", () => {
    const definition = translatedSite();

    expect(findTranslation(definition, "fr", "section_hero.title")).toStrictEqual({
      value: "Une bonne idée, utile.",
      basis: "Turn a good idea into something people can use.",
    });
    const body = findTranslation(definition, "fr", "section_contact.body");
    const englishBody = homePage(definition).sections.find(
      ({ id }) => id === "section_contact",
    );
    expect(body?.basis).toStrictEqual(
      englishBody?.type === "callToAction" ? englishBody.body : undefined,
    );
    // The translation is stored on its owner: the page, not the site.
    expect(homePage(definition).translations?.fr?.["section_hero.title"]).toBeDefined();
    expect(definition.site.translations?.fr?.["section_hero.title"]).toBeUndefined();
    expect(definition.site.translations?.fr?.[`${siteId}.name`]).toBeDefined();
  });

  it("is out of date when the default-language value changes, and not when it stays the same", () => {
    const definition = translatedSite();
    const translation = findTranslation(definition, "fr", "section_hero.title")!;
    const current = (path: string) =>
      listTranslatableSiteFields(definition).find((field) => field.path === path)!
        .value;

    expect(isTranslationOutOfDate(translation, current("section_hero.title"))).toBe(false);
    expect(isTranslationOutOfDate(translation, "A new English title.")).toBe(true);

    const body = findTranslation(definition, "fr", "section_contact.body")!;
    // The same document with its keys in another order is the same text.
    const sameBody = JSON.parse(
      JSON.stringify(current("section_contact.body"), null, 0),
    );
    expect(isTranslationOutOfDate(body, sameBody)).toBe(false);
    expect(
      isTranslationOutOfDate(body, createRichTextDocumentFromPlainText("Changed.")),
    ).toBe(true);
  });

  it("is confirmed again when the translation is written again", () => {
    const definition = translatedSite();
    const changed: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id !== homeId
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.id === "section_hero"
                  ? { ...section, title: "A new English title." }
                  : section,
              ),
            },
      ),
    };
    const stale = findTranslation(changed, "fr", "section_hero.title")!;
    expect(isTranslationOutOfDate(stale, "A new English title.")).toBe(true);

    const confirmed = setTranslation(
      changed,
      "fr",
      "section_hero.title",
      stale.value,
    );

    expect(findTranslation(confirmed, "fr", "section_hero.title")).toStrictEqual({
      value: "Une bonne idée, utile.",
      basis: "A new English title.",
    });
  });

  it("refuses a translation in the default language, of a shared field, or of the wrong type", () => {
    const definition = twoLanguageSite();

    expect(() => setTranslation(definition, "en", "section_hero.title", "x")).toThrow(
      TranslationRefusedError,
    );
    expect(() =>
      setTranslation(definition, "fr", "action_start.href", "x"),
    ).toThrow("translation_field_invalid");
    expect(() => setTranslation(definition, "fr", "section_contact.body", "x")).toThrow(
      "translation_value_invalid",
    );
  });
});

describe("the validator", () => {
  type Mutable = Record<string, any>;
  function edited(change: (definition: Mutable) => void): unknown {
    const definition = structuredClone(translatedSite()) as Mutable;
    change(definition);
    return definition;
  }

  it("accepts the two-language fixture", () => {
    expect(isBaseSiteDefinition(translatedSite())).toBe(true);
  });

  it("refuses a translation key that is not a translatable path of its owner", () => {
    // A path no field has.
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.fr["section_missing.title"] = {
            value: "x",
            basis: "x",
          };
        }),
      ),
    ).toBe(false);
    // A shared field: a link is the same in every language.
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.site.translations.fr["nav_work.href"] = {
            value: "#section_hero",
            basis: "#section_services",
          };
        }),
      ),
    ).toBe(false);
    // A real page field, stored on the site instead of its page.
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.site.translations.fr["section_hero.eyebrow"] = {
            value: "x",
            basis: "x",
          };
        }),
      ),
    ).toBe(false);
    // The home page's web address is always the root of the site.
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.fr[`${homeId}.slug`] = {
            value: "accueil",
            basis: "",
          };
        }),
      ),
    ).toBe(false);
  });

  it("refuses a language that is not a site language, or is the default language", () => {
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.de = definition.pages[0].translations.fr;
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.en = definition.pages[0].translations.fr;
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].sections[0].hiddenIn = ["de"];
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[1].languages = ["de"];
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.site.languages.default = "de";
        }),
      ),
    ).toBe(false);
  });

  it("refuses a duplicate slug in one language", () => {
    const definition = edited((definition) => {
      definition.pages.push({
        id: "page_contact",
        slug: "contact",
        title: "Contact",
        seo: { title: "", description: "", keywords: [], shareImage: null },
        sections: [],
        // "a-propos" is already the about page's French web address.
        translations: { fr: { "page_contact.slug": { value: "a-propos", basis: "contact" } } },
      });
    });
    expect(isBaseSiteDefinition(definition)).toBe(false);

    // The same French address in a language where only one page has it is fine.
    const distinct = edited((definition) => {
      definition.pages.push({
        id: "page_contact",
        slug: "contact",
        title: "Contact",
        seo: { title: "", description: "", keywords: [], shareImage: null },
        sections: [],
        translations: { fr: { "page_contact.slug": { value: "nous-joindre", basis: "contact" } } },
      });
    });
    expect(isBaseSiteDefinition(distinct)).toBe(true);
  });

  it("refuses a duplicate post slug in one language", () => {
    const post = (id: string, slug: string, frenchSlug: string) => ({
      id,
      revision: 1,
      collectionState: "active",
      targetVisibility: "public",
      slug,
      title: "A post",
      excerpt: "A summary.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Some text."),
      translations: { fr: { [`${id}.slug`]: { value: frenchSlug, basis: slug } } },
    });
    const withPosts = (secondFrenchSlug: string) =>
      edited((definition) => {
        definition.blog.posts = [
          post("11111111-1111-4111-8111-111111111111", "first", "premier"),
          post("22222222-2222-4222-8222-222222222222", "second", secondFrenchSlug),
        ];
      });

    expect(isBaseSiteDefinition(withPosts("deuxieme"))).toBe(true);
    // Both posts would have the French address "premier".
    expect(isBaseSiteDefinition(withPosts("premier"))).toBe(false);
  });

  it("refuses a translated web address that breaks the slug rules", () => {
    for (const value of ["blog", "Not A Slug", ""]) {
      expect(
        isBaseSiteDefinition(
          edited((definition) => {
            definition.pages[1].translations.fr["page_about.slug"].value = value;
          }),
        ),
      ).toBe(false);
    }
  });

  it("refuses a basis or a value whose type does not match the field", () => {
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.fr["section_contact.body"].basis = "plain";
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.fr["section_hero.title"].basis =
            createRichTextDocumentFromPlainText("A document");
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].translations.fr["section_hero.title"].value =
            createRichTextDocumentFromPlainText("A document");
        }),
      ),
    ).toBe(false);
  });

  it("refuses a language tag that is a reserved route word or not a BCP 47 tag", () => {
    for (const tag of ["blog", "dash", "FR", "fr_CA"]) {
      expect(
        isBaseSiteDefinition(
          edited((definition) => {
            definition.site.languages.available.push(tag);
          }),
        ),
      ).toBe(false);
    }
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.site.languages.available.push("fr-CA");
        }),
      ),
    ).toBe(true);
  });

  it("refuses a page whose web address is a site language tag", () => {
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[1].slug = "fr";
          definition.pages[1].translations.fr["page_about.slug"].basis = "fr";
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[1].translations.fr["page_about.slug"].value = "en";
        }),
      ),
    ).toBe(false);
  });

  it("keeps an upgraded one-language page whose web address is `en`", () => {
    const definition = structuredClone(referenceSiteDefinition) as Mutable;
    definition.pages.push({
      id: "page_en",
      slug: "en",
      title: "English",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      sections: [],
    });

    expect(isBaseSiteDefinition(definition)).toBe(true);
  });

  it("requires the home page in every language", () => {
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].languages = ["en"];
        }),
      ),
    ).toBe(false);
    expect(
      isBaseSiteDefinition(
        edited((definition) => {
          definition.pages[0].languages = ["fr", "en"];
        }),
      ),
    ).toBe(true);
  });
});

describe("published rich-text files of a translation", () => {
  it("publishes the value under `_<lang>`, and never the basis", () => {
    const definition = translatedSite();
    const english = serializeSiteDefinitionRichTextForPublication(definition);
    const french = serializeTranslatedRichTextForPublication(definition);

    expect(french).toStrictEqual([
      {
        fieldPath: "section_contact.body",
        filePath: "content/rich-text/_fr/section_contact/body.md",
        markdown: "Écrivez\\-nous\\.\n",
      },
    ]);
    const basis = findTranslation(definition, "fr", "section_contact.body")!.basis;
    const englishBody = english.find(
      ({ fieldPath }) => fieldPath === "section_contact.body",
    )!.markdown;
    expect(typeof basis).toBe("object");
    for (const artifact of french) {
      expect(artifact.markdown).not.toContain(englishBody.trim());
    }
    // The default-language files keep their names.
    expect(english.map(({ filePath }) => filePath)).toContain(
      "content/rich-text/section_contact/body.md",
    );
  });

  it("publishes nothing for a field with no translation or a hidden section", () => {
    const definition = withHiddenProof(twoLanguageSite());
    expect(serializeTranslatedRichTextForPublication(definition)).toStrictEqual([]);

    const hiddenContact: SiteDefinition = {
      ...translatedSite(),
      pages: translatedSite().pages.map((page) =>
        page.id !== homeId
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.id === "section_contact"
                  ? { ...section, hiddenIn: ["fr"] }
                  : section,
              ),
            },
      ),
    };
    expect(serializeTranslatedRichTextForPublication(hiddenContact)).toStrictEqual([]);
  });
});
