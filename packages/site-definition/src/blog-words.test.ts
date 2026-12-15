import { describe, expect, it } from "vitest";

import {
  assertSiteLanguagesValid,
  blogWord,
  isBaseSiteDefinition,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
  type SiteLanguages,
} from "./index";

/**
 * Issue #302, decision 5: the word `blog` in a language address is a setting
 * of each language, `site.languages.blogWords`. Absent means `blog`.
 */
const aboutPage = {
  id: "page_about",
  slug: "about",
  title: "About",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  media: [],
  sections: [],
};

function site(
  blogWords?: SiteLanguages["blogWords"],
  available: ReadonlyArray<string> = ["en", "fr"],
): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: {
        default: "en",
        available: [...available],
        addressMode: "prefixed",
        ...(blogWords === undefined ? {} : { blogWords }),
      },
    },
    pages: [...referenceSiteDefinition.pages, aboutPage],
  };
}

function refusal(definition: SiteDefinition): string | null {
  try {
    assertSiteLanguagesValid(definition, isBaseSiteDefinition);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("the blog word of a language (#302)", () => {
  it("is blog when the language has no word", () => {
    expect(blogWord(site(), "en")).toBe("blog");
    expect(blogWord(site({ fr: "blogue" }), "en")).toBe("blog");
  });

  it("is the word the language holds", () => {
    expect(blogWord(site({ fr: "blogue" }), "fr")).toBe("blogue");
  });

  it("can be set for the default language too", () => {
    const definition = site({ en: "news" });

    expect(isBaseSiteDefinition(definition)).toBe(true);
    expect(blogWord(definition, "en")).toBe("news");
  });

  it("can be the same word in two languages", () => {
    const definition = site({ en: "news", fr: "news" });

    expect(isBaseSiteDefinition(definition)).toBe(true);
    expect(refusal(definition)).toBeNull();
  });

  it("can be blog itself", () => {
    expect(isBaseSiteDefinition(site({ fr: "blog" }))).toBe(true);
  });

  it.each(["", "Blogue", "le blog", "blogue/", "-blogue", "blogue-"])(
    "refuses %j, which is not a web address word",
    (word) => {
      expect(isBaseSiteDefinition(site({ fr: word }))).toBe(false);
    },
  );

  it("refuses an empty map, because absent is the one stored form of none", () => {
    expect(isBaseSiteDefinition(site({}))).toBe(false);
  });

  it("refuses a word for a language the site does not have", () => {
    expect(refusal(site({ de: "blog" }))).toBe("site_language_unknown");
  });

  it.each(["dash", "api", "newsletter", "__foundry", "index", "404"])(
    "refuses the reserved route word %s",
    (word) => {
      expect(isBaseSiteDefinition(site({ fr: word }))).toBe(false);
    },
  );

  it("refuses a site language tag", () => {
    expect(refusal(site({ fr: "en" }))).toBe("site_blog_word_language");
    expect(refusal(site({ en: "fr" }))).toBe("site_blog_word_language");
  });

  it("refuses the web address of a page in the same language", () => {
    expect(refusal(site({ en: "about" }))).toBe("site_blog_word_page");
  });

  it("refuses a page's translated web address in that language", () => {
    const definition = setTranslation(
      site({ fr: "a-propos" }),
      "fr",
      "page_about.slug",
      "a-propos",
    );

    expect(refusal(definition)).toBe("site_blog_word_page");
  });

  it("allows a page web address of another language", () => {
    const definition = setTranslation(
      site({ en: "a-propos" }),
      "fr",
      "page_about.slug",
      "a-propos",
    );

    expect(refusal(definition)).toBeNull();
  });

  it("allows a page address in a language the page is not shown in", () => {
    const definition: SiteDefinition = {
      ...site({ fr: "about" }),
      pages: [...referenceSiteDefinition.pages, { ...aboutPage, languages: ["en"] }],
    };

    expect(refusal(definition)).toBeNull();
  });
});
