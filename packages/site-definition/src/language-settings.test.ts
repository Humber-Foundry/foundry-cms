import { describe, expect, it } from "vitest";

import {
  addPageToDefinition,
  addressModeChanges,
  changeSiteLanguages,
  editorLanguageView,
  languageName,
  translatedTextCount,
  mintedPageId,
  homePage,
  isBaseSiteDefinition,
  isSiteDefinition,
  LanguageSettingsError,
  sameLanguageSettings,
  referenceSiteDefinition,
  setTranslation,
  siteTranslationCount,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  type BlogPost,
  type SiteDefinition,
  type SitePage,
} from "./index";

/**
 * Issue #376: the owner changes the site languages in Settings. These tests
 * cover the rule that turns one change into a new draft definition, and the
 * refusals the owner reads.
 */

const homeId = homePage(referenceSiteDefinition).id;

/** The reference site with a second page, "About us". */
const twoPageSite = addPageToDefinition(referenceSiteDefinition, {
  pageId: mintedPageId("a".repeat(20)),
  title: "About us",
  slug: "about-us",
  startingLayout: "blank",
});
const otherPage = twoPageSite.pages.find(({ id }) => id !== homeId)!;

function withLanguages(
  definition: SiteDefinition,
  available: ReadonlyArray<string>,
  defaultLanguage = "en",
): SiteDefinition {
  return {
    ...definition,
    site: {
      ...definition.site,
      languages: {
        default: defaultLanguage,
        available,
        addressMode: "single",
      },
    },
  };
}

function withPage(
  definition: SiteDefinition,
  pageId: string,
  change: (page: SitePage) => SitePage,
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id === pageId ? change(page) : page,
    ),
  };
}

function refusal(run: () => unknown): LanguageSettingsError {
  try {
    run();
  } catch (error) {
    if (error instanceof LanguageSettingsError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

const englishOnly = twoPageSite;
const englishAndFrench = withLanguages(twoPageSite, ["en", "fr"]);

describe("adding a site language", () => {
  it("adds French after the languages the site has", () => {
    const changed = changeSiteLanguages(
      englishOnly,
      { kind: "add_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages).toEqual({
      default: "en",
      available: ["en", "fr"],
      addressMode: "single",
    });
    expect(isBaseSiteDefinition(changed)).toBe(true);
    // Nothing else in the definition changes.
    expect(changed.pages).toEqual(englishOnly.pages);
  });

  it("gives the editor a French view with every French text missing", () => {
    const changed = changeSiteLanguages(
      englishOnly,
      { kind: "add_language", language: "fr" },
      isBaseSiteDefinition,
    );

    const view = editorLanguageView(changed, "fr");

    expect(view.missingPaths.has(`${otherPage.id}.title`)).toBe(true);
    expect(view.missingPaths.has(`${changed.site.id}.name`)).toBe(true);
  });

  it("shows the home page in the new language when it lists its languages", () => {
    const definition = withPage(englishOnly, homeId, (page) => ({
      ...page,
      languages: ["en"],
    }));

    const changed = changeSiteLanguages(
      definition,
      { kind: "add_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.pages.find(({ id }) => id === homeId)?.languages).toEqual([
      "en",
      "fr",
    ]);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("refuses a language the site already has", () => {
    const error = refusal(() =>
      changeSiteLanguages(
        englishAndFrench,
        { kind: "add_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_already_added");
    expect(error.message).toBe("The site is already in French.");
  });

  it("refuses a language when a page uses that language as its web address", () => {
    const definition = withPage(englishOnly, otherPage.id, (page) => ({
      ...page,
      slug: "fr",
    }));

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "add_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_slug_taken");
    expect(error.message).toBe(
      `The page “${otherPage.title}” has the web address /fr. Give it another web address, then add French.`,
    );
  });
});

describe("removing a site language", () => {
  it("removes a language with no translations", () => {
    const changed = changeSiteLanguages(
      englishAndFrench,
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages.available).toEqual(["en"]);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("takes the language out of each page, section and post language list", () => {
    const post: BlogPost = {
      id: createBlogPostId("22222222-2222-4222-8222-222222222222"),
      revision: 1,
      collectionState: "active",
      targetVisibility: "public",
      slug: "harbour-notes",
      title: "Harbour notes",
      excerpt: "Three things we learned.",
      seo: { title: "", description: "", keywords: [], shareImage: null },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Body copy."),
      languages: ["en", "fr"],
    };
    const base = withLanguages(
      withPage(
        withPage(twoPageSite, otherPage.id, (page) => ({
          ...page,
          languages: ["en", "fr"],
        })),
        homeId,
        (page) => ({
          ...page,
          sections: page.sections.map((section, index) =>
            index === 0
              ? { ...section, hiddenIn: ["fr"] }
              : index === 1
                ? { ...section, hiddenIn: ["fr", "de"] }
                : section,
          ),
        }),
      ),
      ["en", "fr", "de"],
    );
    const definition: SiteDefinition = {
      ...base,
      blog: { ...base.blog, posts: [post] },
    };
    expect(isBaseSiteDefinition(definition)).toBe(true);

    const changed = changeSiteLanguages(
      definition,
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );
    const page = changed.pages.find(({ id }) => id === otherPage.id)!;
    const home = changed.pages.find(({ id }) => id === homeId)!;

    expect(changed.site.languages.available).toEqual(["en", "de"]);
    // ["en"] is not every site language any more, so the list stays.
    expect(page.languages).toEqual(["en"]);
    expect(changed.blog.posts[0]!.languages).toEqual(["en"]);
    // A section hidden only in French is now shown everywhere: absent.
    expect("hiddenIn" in home.sections[0]!).toBe(false);
    expect(home.sections[1]!.hiddenIn).toEqual(["de"]);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("drops a language list that names every site language after the removal", () => {
    const definition = withPage(englishAndFrench, otherPage.id, (page) => ({
      ...page,
      languages: ["en", "fr"],
    }));

    const changed = changeSiteLanguages(
      definition,
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );

    // Absent means every site language, and is the only way to say it
    // (ADR-0056 section 5).
    expect(
      "languages" in changed.pages.find(({ id }) => id === otherPage.id)!,
    ).toBe(false);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("refuses to remove a language that has translations, and keeps them", () => {
    const translated = setTranslation(
      setTranslation(englishAndFrench, "fr", `${referenceSiteDefinition.site.id}.name`, "Le site"),
      "fr",
      `${otherPage.id}.title`,
      "Une page",
    );

    const error = refusal(() =>
      changeSiteLanguages(
        translated,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_has_translations");
    expect(error.message).toBe(
      "French has 2 translated texts, so it was not removed. Removing French would delete them. Take out each French text first, then remove French.",
    );
    expect(siteTranslationCount(translated, "fr")).toBe(2);
  });

  it("refuses to remove the only language a page is shown in", () => {
    const definition = withPage(englishAndFrench, otherPage.id, (page) => ({
      ...page,
      languages: ["fr"],
    }));

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_only_language");
    expect(error.message).toBe(
      `The page “${otherPage.title}” is shown only in French. Show it in another language first, then remove French.`,
    );
  });

  it("refuses to remove a language that is the only one a section is shown in", () => {
    const definition = withPage(englishAndFrench, homeId, (page) => ({
      ...page,
      sections: page.sections.map((section, index) =>
        index < 2 ? { ...section, hiddenIn: ["en"] } : section,
      ),
    }));
    expect(isBaseSiteDefinition(definition)).toBe(true);

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_only_language");
    expect(error.message).toBe(
      `On “${homePage(definition).title}”, “Hero” and “Services” are shown only in French. Show them in English or delete them first, then remove French.`,
    );
  });

  it("names the one section, and its page", () => {
    const definition = withPage(englishAndFrench, homeId, (page) => ({
      ...page,
      sections: page.sections.map((section, index) =>
        index === 1 ? { ...section, hiddenIn: ["en"] } : section,
      ),
    }));

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.message).toBe(
      `On “${homePage(definition).title}”, “Services” is shown only in French. Show it in English or delete it first, then remove French.`,
    );
  });

  it("names each section, and each page that holds one", () => {
    const definition = withPage(
      withPage(englishAndFrench, homeId, (page) => ({
        ...page,
        sections: page.sections.map((section, index) =>
          index === 0 ? { ...section, hiddenIn: ["en"] } : section,
        ),
      })),
      otherPage.id,
      (page) => ({
        ...page,
        sections: homePage(referenceSiteDefinition).sections.slice(3, 4).map(
          (section) => ({ ...section, id: "section_about_extra", hiddenIn: ["en"] }),
        ),
      }),
    );

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.message).toBe(
      `These sections are shown only in French: “Hero” on “${homePage(definition).title}” and “Call to action” on “About us”. Show them in English or delete them first, then remove French.`,
    );
  });

  it("removes a language when a section was already hidden in every language", () => {
    const definition = withPage(englishAndFrench, homeId, (page) => ({
      ...page,
      sections: page.sections.map((section, index) =>
        index === 0 ? { ...section, hiddenIn: ["en", "fr"] } : section,
      ),
    }));

    const changed = changeSiteLanguages(
      definition,
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );

    // The section was shown nowhere, and it is still shown nowhere.
    expect(homePage(changed).sections[0]!.hiddenIn).toEqual(["en"]);
  });

  it("removes a language whose translation map is empty", () => {
    const definition: SiteDefinition = {
      ...englishAndFrench,
      site: { ...englishAndFrench.site, translations: { fr: {} } },
    };

    const changed = changeSiteLanguages(
      definition,
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages.available).toEqual(["en"]);
    expect("translations" in changed.site).toBe(false);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("refuses to remove the default language", () => {
    const error = refusal(() =>
      changeSiteLanguages(
        englishAndFrench,
        { kind: "remove_language", language: "en" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_is_default");
    expect(error.message).toBe(
      "English is the default language, so it cannot be removed.",
    );
  });

  it("refuses a language the site does not have", () => {
    const error = refusal(() =>
      changeSiteLanguages(
        englishOnly,
        { kind: "remove_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_not_added");
    expect(error.message).toBe("The site is not in French.");
  });
});

describe("changing the default language", () => {
  it("changes the default language while the site has no translations", () => {
    const changed = changeSiteLanguages(
      englishAndFrench,
      { kind: "set_default_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages).toEqual({
      default: "fr",
      available: ["en", "fr"],
      addressMode: "single",
    });
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("makes French the default when its translation map is empty", () => {
    const definition: SiteDefinition = {
      ...englishAndFrench,
      pages: englishAndFrench.pages.map((page) =>
        page.id === otherPage.id ? { ...page, translations: { fr: {} } } : page,
      ),
    };

    const changed = changeSiteLanguages(
      definition,
      { kind: "set_default_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages.default).toBe("fr");
    expect(
      "translations" in changed.pages.find(({ id }) => id === otherPage.id)!,
    ).toBe(false);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("never takes out a translation map that holds a translation", () => {
    const translated = setTranslation(
      englishAndFrench,
      "fr",
      `${otherPage.id}.title`,
      "Une page",
    );

    expect(() =>
      changeSiteLanguages(
        translated,
        { kind: "set_default_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    ).toThrow(LanguageSettingsError);
    expect(siteTranslationCount(translated, "fr")).toBe(1);
  });

  it("refuses once the site has a translation (decision 15)", () => {
    const translated = setTranslation(
      englishAndFrench,
      "fr",
      `${otherPage.id}.title`,
      "Une page",
    );

    const error = refusal(() =>
      changeSiteLanguages(
        translated,
        { kind: "set_default_language", language: "fr" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("default_language_locked");
    expect(error.message).toBe(
      "The default language cannot change, because the site has 1 translated text. The default language holds the text every translation was written from.",
    );
    expect(siteTranslationCount(translated)).toBe(1);
  });

  it("replaces the only language of a one-language site (spec section 2.5)", () => {
    const definition = withPage(englishOnly, homeId, (page) => ({
      ...page,
      sections: page.sections.map((section, index) =>
        index === 0 ? { ...section, hiddenIn: ["en"] } : section,
      ),
    }));

    const changed = changeSiteLanguages(
      definition,
      { kind: "set_default_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages).toEqual({
      default: "fr",
      available: ["fr"],
      addressMode: "single",
    });
    // The section was hidden in the one language, and still is.
    expect(
      changed.pages.find(({ id }) => id === homeId)!.sections[0]!.hiddenIn,
    ).toEqual(["fr"]);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("takes out an empty translation map of the replaced language", () => {
    const definition: SiteDefinition = {
      ...englishOnly,
      site: { ...englishOnly.site, translations: { en: {} } },
    };

    const changed = changeSiteLanguages(
      definition,
      { kind: "set_default_language", language: "fr" },
      isBaseSiteDefinition,
    );

    expect("translations" in changed.site).toBe(false);
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("refuses a default language the site does not have", () => {
    const error = refusal(() =>
      changeSiteLanguages(
        englishAndFrench,
        { kind: "set_default_language", language: "de" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_not_added");
    expect(error.message).toBe("The site is not in German.");
  });
});

describe("changing the address mode", () => {
  it("switches to language addresses", () => {
    const changed = changeSiteLanguages(
      englishAndFrench,
      { kind: "set_address_mode", addressMode: "prefixed" },
      isBaseSiteDefinition,
    );

    expect(changed.site.languages).toEqual({
      default: "en",
      available: ["en", "fr"],
      addressMode: "prefixed",
    });
    expect(isBaseSiteDefinition(changed)).toBe(true);
  });

  it("refuses language addresses when a page has a language as its web address", () => {
    const definition = withPage(
      withLanguages(twoPageSite, ["en"]),
      otherPage.id,
      (page) => ({ ...page, slug: "en" }),
    );

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "set_address_mode", addressMode: "prefixed" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_slug_taken");
    expect(error.message).toBe(
      "The page “About us” has the web address /en. Give it another web address, then turn on language addresses.",
    );
  });

  it("refuses language addresses when a translated web address is a language tag", () => {
    const definition = setTranslation(
      englishAndFrench,
      "fr",
      `${otherPage.id}.slug`,
      "en",
    );

    const error = refusal(() =>
      changeSiteLanguages(
        definition,
        { kind: "set_address_mode", addressMode: "prefixed" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("language_slug_taken");
    expect(error.message).toBe(
      "The page “About us” has the web address /en in French. Give it another web address, then turn on language addresses.",
    );
  });

  it("refuses the mode the site already has", () => {
    const error = refusal(() =>
      changeSiteLanguages(
        englishAndFrench,
        { kind: "set_address_mode", addressMode: "single" },
        isBaseSiteDefinition,
      ),
    );

    expect(error.code).toBe("address_mode_unchanged");
  });

  it("lists each of this site's addresses that stops working, and where it moves", () => {
    const translated = setTranslation(
      englishAndFrench,
      "fr",
      `${otherPage.id}.slug`,
      "a-propos",
    );

    // `/` itself becomes the language chooser. The home page moves, and so
    // does the blog (#302).
    expect(addressModeChanges(translated, "prefixed")).toEqual([
      { from: "/", to: "/en/" },
      { from: "/about-us", to: "/en/about-us" },
      { from: "/blog", to: "/en/blog" },
    ]);
  });

  it("lists the language addresses that stop working when the site goes back", () => {
    const prefixed: SiteDefinition = {
      ...englishAndFrench,
      site: {
        ...englishAndFrench.site,
        languages: { ...englishAndFrench.site.languages, addressMode: "prefixed" },
      },
    };
    const translated = setTranslation(
      prefixed,
      "fr",
      `${otherPage.id}.slug`,
      "a-propos",
    );

    // `/` itself becomes the home page again.
    expect(addressModeChanges(translated, "single")).toEqual([
      { from: "/en/", to: "/" },
      { from: "/en/about-us", to: "/about-us" },
      { from: "/fr/", to: null },
      { from: "/fr/a-propos", to: null },
      { from: "/en/blog", to: "/blog" },
      { from: "/fr/blog", to: null },
    ]);
  });
});

describe("the words for languages", () => {
  it("names a language in English, the dashboard language", () => {
    expect(languageName("fr")).toBe("French");
    expect(languageName("en")).toBe("English");
    expect(languageName("fr-CA")).toBe("Canadian French");
  });

  it("counts translated texts", () => {
    expect(translatedTextCount(1)).toBe("1 translated text");
    expect(translatedTextCount(3)).toBe("3 translated texts");
  });
});

describe("the validator and sections hidden in every language", () => {
  // The validator also runs when stored content is read, so it keeps
  // accepting a section hidden in every language. Only a language change
  // refuses to make one (#376).
  it("accepts a stored section hidden in the only site language", () => {
    const definition = withPage(englishOnly, homeId, (page) => ({
      ...page,
      sections: page.sections.map((section, index) =>
        index === 0 ? { ...section, hiddenIn: ["en"] } : section,
      ),
    }));

    expect(isSiteDefinition(definition)).toBe(true);
  });
});

describe("sameLanguageSettings (#376)", () => {
  const english = {
    default: "en",
    available: ["en"],
    addressMode: "single",
  } as const;

  it("is true for the same languages, default language and address mode", () => {
    expect(sameLanguageSettings(english, { ...english, available: ["en"] })).toBe(true);
    expect(
      sameLanguageSettings(
        { default: "en", available: ["en", "fr"], addressMode: "single" },
        { default: "en", available: ["fr", "en"], addressMode: "single" },
      ),
    ).toBe(true);
  });

  it("is false when a language, the default language or the address mode differs", () => {
    expect(
      sameLanguageSettings(english, { ...english, available: ["en", "fr"] }),
    ).toBe(false);
    expect(
      sameLanguageSettings(english, { ...english, default: "fr", available: ["fr"] }),
    ).toBe(false);
    expect(
      sameLanguageSettings(english, { ...english, addressMode: "prefixed" }),
    ).toBe(false);
  });
});

describe("the blog address word of a language (#302)", () => {
  const prefixed: SiteDefinition = {
    ...englishAndFrench,
    site: {
      ...englishAndFrench.site,
      languages: { ...englishAndFrench.site.languages, addressMode: "prefixed" },
    },
  };

  function setWord(definition: SiteDefinition, language: string, word: string) {
    return changeSiteLanguages(
      definition,
      { kind: "set_blog_word", language, word },
      isBaseSiteDefinition,
    );
  }

  it("stores the word of each language, the default language too", () => {
    const changed = setWord(setWord(prefixed, "fr", "blogue"), "en", "news");
    expect(changed.site.languages.blogWords).toEqual({ fr: "blogue", en: "news" });
  });

  it("lets two languages share a word", () => {
    const changed = setWord(setWord(prefixed, "fr", "news"), "en", "news");
    expect(changed.site.languages.blogWords).toEqual({ fr: "news", en: "news" });
  });

  it("stores no word when the owner chooses blog, the word every language has without one", () => {
    const changed = setWord(setWord(prefixed, "fr", "blogue"), "fr", "blog");
    expect(changed.site.languages).not.toHaveProperty("blogWords");
    expect(setWord(setWord(prefixed, "fr", "blogue"), "en", "blog").site.languages.blogWords).toEqual({
      fr: "blogue",
    });
  });

  it("refuses a language the site is not in", () => {
    expect(refusal(() => setWord(prefixed, "de", "nachrichten")).code).toBe("language_not_added");
  });

  it.each([
    ["", "Write a blog address word, such as “news”."],
    ["Blogue", "“Blogue” cannot be a blog address word. Use lowercase letters, numbers and single hyphens, such as “news”."],
    ["mon blogue", "“mon blogue” cannot be a blog address word. Use lowercase letters, numbers and single hyphens, such as “news”."],
    ["dash", "Foundry uses the address /dash, so “dash” cannot be a blog address word. Choose another word."],
    ["fr", "“fr” is a language of the site, so it cannot be a blog address word. Choose another word."],
  ])("refuses the word %j and says why", (word, message) => {
    const error = refusal(() => setWord(prefixed, "fr", word));
    expect(error.code).toBe("blog_word_invalid");
    expect(error.message).toBe(message);
  });

  it("refuses a word longer than a web address may be", () => {
    expect(refusal(() => setWord(prefixed, "fr", "a".repeat(121))).code).toBe("blog_word_invalid");
  });

  it("refuses the web address of a page in the same language, and names the page", () => {
    const translated = setTranslation(prefixed, "fr", `${otherPage.id}.slug`, "a-propos");
    const error = refusal(() => setWord(translated, "fr", "a-propos"));
    expect(error.code).toBe("blog_word_invalid");
    expect(error.message).toBe(
      "The page “About us” has the web address /a-propos in French. Choose another word, or give the page another web address.",
    );
    expect(refusal(() => setWord(translated, "en", "about-us")).message).toBe(
      "The page “About us” has the web address /about-us. Choose another word, or give the page another web address.",
    );
  });

  it("allows the web address of a page in another language", () => {
    const translated = setTranslation(prefixed, "fr", `${otherPage.id}.slug`, "a-propos");
    expect(setWord(translated, "en", "a-propos").site.languages.blogWords).toEqual({ en: "a-propos" });
  });

  it("is saved on a site without language addresses too, where it waits until they are on", () => {
    expect(setWord(englishAndFrench, "fr", "blogue").site.languages.blogWords).toEqual({ fr: "blogue" });
  });

  it("takes out the word of a language that is removed", () => {
    const changed = changeSiteLanguages(
      setWord(setWord(prefixed, "fr", "blogue"), "en", "news"),
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );
    expect(changed.site.languages.blogWords).toEqual({ en: "news" });
    const none = changeSiteLanguages(
      setWord(prefixed, "fr", "blogue"),
      { kind: "remove_language", language: "fr" },
      isBaseSiteDefinition,
    );
    expect(none.site.languages).not.toHaveProperty("blogWords");
  });

  it("moves the word to the new language when a one-language site changes its language", () => {
    const english = setWord(englishOnly, "en", "news");
    const french = changeSiteLanguages(
      english,
      { kind: "set_default_language", language: "fr" },
      isBaseSiteDefinition,
    );
    expect(french.site.languages.blogWords).toEqual({ fr: "news" });
  });

  it("counts a changed word as a change to the language settings", () => {
    const languages = prefixed.site.languages;
    expect(sameLanguageSettings(languages, { ...languages, blogWords: { fr: "blogue" } })).toBe(false);
    expect(
      sameLanguageSettings(
        { ...languages, blogWords: { fr: "blogue", en: "news" } },
        { ...languages, blogWords: { en: "news", fr: "blogue" } },
      ),
    ).toBe(true);
  });

  it("lists the blog addresses that move when language addresses go on, and go back", () => {
    const post = postOf("open-day");
    const withPost: SiteDefinition = {
      ...englishAndFrench,
      blog: { ...englishAndFrench.blog, posts: [post] },
    };
    const onWithWord = setWord(withPost, "en", "news");
    expect(addressModeChanges(onWithWord, "prefixed")).toEqual([
      { from: "/", to: "/en/" },
      { from: "/about-us", to: "/en/about-us" },
      { from: "/blog", to: "/en/news" },
      { from: "/blog/open-day", to: "/en/news/open-day" },
    ]);
    const on = changeSiteLanguages(
      setTranslation(withPost, "fr", `${post.id}.slug`, "portes-ouvertes"),
      { kind: "set_address_mode", addressMode: "prefixed" },
      isBaseSiteDefinition,
    );
    expect(addressModeChanges(on, "single")).toEqual([
      { from: "/en/", to: "/" },
      { from: "/en/about-us", to: "/about-us" },
      { from: "/fr/", to: null },
      { from: "/fr/about-us", to: null },
      { from: "/en/blog", to: "/blog" },
      { from: "/en/blog/open-day", to: "/blog/open-day" },
      { from: "/fr/blog", to: null },
      { from: "/fr/blog/portes-ouvertes", to: null },
    ]);
  });
});

function postOf(slug: string): BlogPost {
  return {
    id: createBlogPostId("00000000-0000-4000-8000-000000000302"),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: "Open day",
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("Body."),
  };
}
