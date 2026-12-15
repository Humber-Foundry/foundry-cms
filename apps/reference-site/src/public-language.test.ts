import { describe, expect, it } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  languageChooser,
  languageName,
  publicLanguageContext,
  publicLanguagePage,
} from "./public-language";
import {
  aboutPageId,
  aboutQuoteFrench,
  siteNameFrench,
  teamPageId,
  twoLanguageSite,
} from "./test-support/two-language-site";

const homeId = homePage(referenceSiteDefinition).id;
const siteId = referenceSiteDefinition.site.id;

describe("languageName", () => {
  it("names a language in that language, with a capital letter", () => {
    expect(languageName("en")).toBe("English");
    expect(languageName("fr")).toBe("Français");
  });
});

describe("publicLanguagePage", () => {
  it("finds a page by its web address in the address language", () => {
    const found = publicLanguagePage(twoLanguageSite(), "fr", "a-propos");
    expect(found?.page.id).toBe(aboutPageId);
    expect(publicLanguagePage(twoLanguageSite(), "en", "about")?.page.id).toBe(
      aboutPageId,
    );
  });

  it("does not find a page by its web address in another language", () => {
    expect(publicLanguagePage(twoLanguageSite(), "fr", "about")).toBeNull();
    expect(publicLanguagePage(twoLanguageSite(), "en", "a-propos")).toBeNull();
  });

  it("does not find a page that is not shown in the address language", () => {
    expect(publicLanguagePage(twoLanguageSite(), "fr", "team")).toBeNull();
    expect(publicLanguagePage(twoLanguageSite(), "en", "team")?.page.id).toBe(
      teamPageId,
    );
  });

  it("draws the page from the language view", () => {
    const found = publicLanguagePage(twoLanguageSite(), "fr", "a-propos")!;
    expect(found.definition.site.name).toBe(siteNameFrench);
    const [section] = found.page.sections;
    expect(section?.type === "proof" && section.quote).toBe(aboutQuoteFrench);
  });

  it("finds the home page by the empty web address", () => {
    expect(publicLanguagePage(twoLanguageSite(), "fr", "")?.page.id).toBe(homeId);
  });
});

describe("publicLanguageContext", () => {
  it("builds every page address inside the language", () => {
    const { definition } = publicLanguagePage(twoLanguageSite(), "fr", "")!;
    const links = publicLanguageContext(twoLanguageSite(), "fr", homeId);
    expect(links.homeHref).toBe("/fr/");
    const about = definition.pages.find(({ id }) => id === aboutPageId)!;
    expect(links.pageHref(about)).toBe("/fr/a-propos");
  });

  it("lists the paths that show default-language text", () => {
    const links = publicLanguageContext(twoLanguageSite(), "fr", homeId);
    expect(links.defaultText?.language).toBe("en");
    expect(links.defaultText?.paths.has("section_hero.eyebrow")).toBe(true);
    expect(links.defaultText?.paths.has("section_hero.title")).toBe(false);
    expect(publicLanguageContext(twoLanguageSite(), "en", homeId).defaultText).toBeNull();
  });

  it("links the switch to the same page id in each language", () => {
    const links = publicLanguageContext(twoLanguageSite(), "fr", aboutPageId);
    expect(links.switchLinks).toEqual([
      { language: "en", href: "/en/about", name: "English", current: false },
      { language: "fr", href: "/fr/a-propos", name: "Français", current: true },
    ]);
  });

  it("links the switch to a language's home page when the page is not shown there", () => {
    const links = publicLanguageContext(twoLanguageSite(), "en", teamPageId);
    expect(links.switchLinks).toEqual([
      { language: "en", href: "/en/team", name: "English", current: true },
      { language: "fr", href: "/fr/", name: "Français", current: false },
    ]);
  });

  it("sends a link to a page not shown in the language to the default-language page", () => {
    const links = publicLanguageContext(twoLanguageSite(), "fr", homeId);
    expect(links.pageInOtherLanguage(teamPageId)).toEqual({
      href: "/en/team",
      hreflang: "en",
      languageName: "English",
    });
  });

  it("sends such a link to the first language that shows the page when the default language does not", () => {
    const site: SiteDefinition = {
      ...twoLanguageSite(),
      pages: twoLanguageSite().pages.map((page) =>
        page.id === aboutPageId ? { ...page, languages: ["fr"] } : page,
      ),
    };
    const links = publicLanguageContext(site, "en", homeId);
    expect(links.pageInOtherLanguage(aboutPageId)).toEqual({
      href: "/fr/a-propos",
      hreflang: "fr",
      languageName: "Français",
    });
  });

  it("sends the Blog link to the blog in the page language (#302)", () => {
    expect(publicLanguageContext(twoLanguageSite(), "fr", homeId).blog).toEqual({
      href: "/fr/blog",
    });
    expect(publicLanguageContext(twoLanguageSite(), "en", homeId).blog).toEqual({
      href: "/en/blog",
    });
  });

  it("uses the blog word of the page language in the Blog link (#302)", () => {
    const site = twoLanguageSite();
    const withWord: SiteDefinition = {
      ...site,
      site: {
        ...site.site,
        languages: { ...site.site.languages, blogWords: { fr: "blogue" } },
      },
    };
    expect(publicLanguageContext(withWord, "fr", homeId).blog).toEqual({
      href: "/fr/blogue",
    });
    expect(publicLanguageContext(withWord, "en", homeId).blog).toEqual({
      href: "/en/blog",
    });
  });
});

describe("languageChooser", () => {
  it("shows the site name and description of each language, linked to its home page", () => {
    const site = setTranslation(
      twoLanguageSite(),
      "fr",
      `${siteId}.description`,
      "Un site de référence.",
    );
    expect(languageChooser(site)).toEqual([
      {
        language: "en",
        href: "/en/",
        name: referenceSiteDefinition.site.name,
        nameLanguage: "en",
        description: referenceSiteDefinition.site.description,
        descriptionLanguage: "en",
      },
      {
        language: "fr",
        href: "/fr/",
        name: siteNameFrench,
        nameLanguage: "fr",
        description: "Un site de référence.",
        descriptionLanguage: "fr",
      },
    ]);
  });

  it("marks a description with no translation with the default language", () => {
    const [, french] = languageChooser(twoLanguageSite());
    expect(french?.description).toBe(referenceSiteDefinition.site.description);
    expect(french?.descriptionLanguage).toBe("en");
  });

  it("shows the name only when a language's description is empty", () => {
    const site = setTranslation(twoLanguageSite(), "fr", `${siteId}.description`, "");
    const [, french] = languageChooser(site);
    expect(french?.description).toBeNull();
  });
});
