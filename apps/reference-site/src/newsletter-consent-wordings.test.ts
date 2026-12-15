import { describe, expect, it } from "vitest";

import {
  homePage,
  languageView,
  pageFieldPath,
  setTranslation,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { untranslatedTwoLanguageSite } from "./test-support/two-language-site";
import { publicLanguageRoutePage } from "./public-language";
import { findPublicPage } from "./public-page";
import { publicPageAddress, siteLanguages } from "./site-languages";

import {
  matchNewsletterConsent,
  newsletterConsentBlocksOf,
} from "./newsletter-consent-wordings";
import { installedPageComponentRegistry, newsletterSignupComponent } from "../foundry/page-components";

const englishSentence = "We send you the newsletter and nothing else.";
const frenchSentence = "Nous vous envoyons l’infolettre et rien d’autre.";
const hiddenInFrenchSentence = "This block is shown in English only.";
const untranslatedSentence = "This sentence has no French text yet.";
const englishOnlyPageSentence = "This page is in English only.";
const homeSentence = "Recevez l’infolettre de la page d’accueil.";

function signupSection(id: string, consentNote: string, hiddenIn?: string[]): PageSection {
  return {
    id,
    type: "registered",
    component: newsletterSignupComponent.type,
    props: {
      title: "Get the newsletter",
      body: "A short note.",
      actionLabel: "Sign up",
      consentNote,
    },
    ...(hiddenIn === undefined ? {} : { hiddenIn }),
  } as PageSection;
}

/**
 * The two-language fixture with four signup blocks on the about page and
 * one on the English-only team page:
 * - `section_translated` has a French sentence;
 * - `section_untranslated` has none, so French shows the English sentence;
 * - `section_hidden` is hidden in French;
 * - the team page is not shown in French.
 */
function siteWithSignups(): SiteDefinition {
  const base = untranslatedTwoLanguageSite();
  const pages = base.pages.map((page): SitePage => {
    if (page.id === "page_about") {
      return {
        ...page,
        sections: [
          ...page.sections,
          signupSection("section_translated", englishSentence),
          signupSection("section_untranslated", untranslatedSentence),
          signupSection("section_hidden", hiddenInFrenchSentence, ["fr"]),
        ],
      };
    }
    if (page.slug === "") {
      return { ...page, sections: [...page.sections, signupSection("section_home", englishSentence)] };
    }
    if (page.id === "page_team") {
      return { ...page, sections: [signupSection("section_team", englishOnlyPageSentence)] };
    }
    return page;
  });
  const definition = { ...base, pages };
  const about = pages.find(({ id }) => id === "page_about")!;
  const home = pages.find(({ slug }) => slug === "")!;
  const withAbout = setTranslation(
    definition,
    "fr",
    `${pageFieldPath(about, "section_translated")}.props.consentNote`,
    frenchSentence,
    installedPageComponentRegistry,
  );
  const withHome = setTranslation(
    withAbout,
    "fr",
    `${pageFieldPath(home, "section_home")}.props.consentNote`,
    homeSentence,
    installedPageComponentRegistry,
  );
  // The about page has its own web address in French.
  return setTranslation(withHome, "fr", "page_about.slug", "a-propos");
}

/** The same site with one language and addresses with no language in them. */
function oneLanguageSite(): SiteDefinition {
  const base = siteWithSignups();
  return {
    ...base,
    site: {
      ...base.site,
      languages: { default: "en", available: ["en"], addressMode: "single" as const },
      translations: undefined,
    },
    pages: base.pages.map(({ translations: _t, ...page }) => page),
  } as SiteDefinition;
}

/** The languages of the two-language fixture: a `prefixed` site. */
const prefixed = siteWithSignups().site.languages;
const singleLanguages = oneLanguageSite().site.languages;

/**
 * The page a visitor's request for `path` draws, found the way the public
 * routes find it: `publicPageAddress` reads the address, then `app/(home)`
 * takes the home page, `app/[slug]` takes a page by its slug, and
 * `app/[slug]` and `app/[slug]/[page]` take a language page through
 * `publicLanguageRoutePage`.
 */
function routePageAt(definition: SiteDefinition, path: string): SitePage | null {
  const segments = path === "/" ? [] : path.replace(/\/$/u, "").split("/").slice(1);
  const address = publicPageAddress(siteLanguages(definition), segments);
  if (address === null || address.kind !== "page") return null;
  if (address.prefixed) {
    return (
      publicLanguageRoutePage(definition, address.language, address.slug, installedPageComponentRegistry)
        ?.page ?? null
    );
  }
  return address.slug === "" ? homePage(definition) : findPublicPage(definition, address.slug);
}

describe("newsletterConsentBlocksOf", () => {
  it("lists each block once per language that shows it, with its slug and the language of its sentence", () => {
    const blocks = newsletterConsentBlocksOf(siteWithSignups());
    const entry = (
      pageId: string,
      block: string,
      pageLanguage: string,
      slug: string,
      wording: string,
      wordingLanguage: string,
    ) => ({ pageId, block, pageLanguage, slug, wording, wordingLanguage });
    const homeId = siteWithSignups().pages.find(({ slug }) => slug === "")!.id;
    expect(blocks).toEqual(
      expect.arrayContaining([
        entry(homeId, "section_home", "en", "", englishSentence, "en"),
        entry(homeId, "section_home", "fr", "", homeSentence, "fr"),
        entry("page_about", "section_translated", "en", "about", englishSentence, "en"),
        entry("page_about", "section_untranslated", "en", "about", untranslatedSentence, "en"),
        entry("page_about", "section_hidden", "en", "about", hiddenInFrenchSentence, "en"),
        entry("page_team", "section_team", "en", "team", englishOnlyPageSentence, "en"),
        entry("page_about", "section_translated", "fr", "a-propos", frenchSentence, "fr"),
        // A French page with no French sentence shows the English one.
        entry("page_about", "section_untranslated", "fr", "a-propos", untranslatedSentence, "en"),
      ]),
    );
    expect(blocks).toHaveLength(8);
  });

  it("lists the same sentences the French language view draws", () => {
    const definition = siteWithSignups();
    const view = languageView(definition, "fr", installedPageComponentRegistry);
    const drawn = view.definition.pages.flatMap((page) =>
      page.sections.flatMap((section) =>
        section.type === "registered" && section.component === newsletterSignupComponent.type
          ? [`${page.id}/${section.id}/${String((section.props as { consentNote?: unknown }).consentNote).trim()}`]
          : [],
      ),
    );
    const listed = newsletterConsentBlocksOf(definition)
      .filter(({ pageLanguage }) => pageLanguage === "fr")
      .map(({ pageId, block, wording }) => `${pageId}/${block}/${wording}`);
    expect(new Set(listed)).toEqual(new Set(drawn));
  });

  it("accepts each block at the address where a visitor's request draws its page, in each address mode", () => {
    for (const definition of [siteWithSignups(), oneLanguageSite()]) {
      const languages = siteLanguages(definition);
      const blocks = newsletterConsentBlocksOf(definition);
      for (const { pageId, block, pageLanguage, slug, wording } of blocks) {
        const path = languages.addressMode === "prefixed" ? `/${pageLanguage}/${slug}` : `/${slug}`;
        expect({ path, page: routePageAt(definition, path)?.id }).toEqual({ path, page: pageId });
        expect(matchNewsletterConsent(blocks, languages, { path, block, wording })).toMatchObject({
          outcome: "shown",
          pageLanguage,
        });
      }
    }
  });

  it("refuses every address where no public route draws a page (#303)", () => {
    const definition = siteWithSignups();
    const blocks = newsletterConsentBlocksOf(definition);
    for (const path of ["/", "/about", "/team", "/en/en/about", "/fr/about"]) {
      expect({ path, page: routePageAt(definition, path) }).toEqual({ path, page: null });
      for (const { block, wording } of blocks) {
        expect(matchNewsletterConsent(blocks, prefixed, { path, block, wording })).toMatchObject({
          outcome: "refused",
        });
      }
    }
  });

  it("lists only the default language on a one-language site", () => {
    const single = oneLanguageSite();
    const blocks = newsletterConsentBlocksOf(single);
    expect(blocks.every(({ pageLanguage }) => pageLanguage === "en")).toBe(true);
    expect(blocks.find(({ block }) => block === "section_untranslated")!.slug).toBe("about");
    expect(blocks.find(({ block }) => block === "section_home")!.slug).toBe("");
    expect(blocks).toHaveLength(5);
  });
});

describe("the same words as default text in one block and as French text in another (#303)", () => {
  // Block A (`section_untranslated`) has no French text, so a French page
  // shows its English sentence X. Block B (`section_translated`) has X typed
  // in as its French text.
  function siteWithTwinSentence(): SiteDefinition {
    const definition = siteWithSignups();
    const page = definition.pages.find(({ id }) => id === "page_about")!;
    return setTranslation(
      definition,
      "fr",
      `${pageFieldPath(page, "section_translated")}.props.consentNote`,
      untranslatedSentence,
      installedPageComponentRegistry,
    );
  }

  it("keeps each block's own language, whatever the order of the blocks", () => {
    const definition = siteWithTwinSentence();
    const reversed = {
      ...definition,
      pages: definition.pages.map((page) => ({ ...page, sections: [...page.sections].reverse() })),
    };
    for (const candidate of [definition, reversed]) {
      const french = newsletterConsentBlocksOf(candidate).filter(
        ({ pageLanguage, wording }) => pageLanguage === "fr" && wording === untranslatedSentence,
      );
      expect(
        Object.fromEntries(french.map(({ block, wordingLanguage }) => [block, wordingLanguage])),
      ).toEqual({ section_untranslated: "en", section_translated: "fr" });
    }
  });

  it("records English for a signup through block A, and French through block B", () => {
    const blocks = newsletterConsentBlocksOf(siteWithTwinSentence());
    const through = (block: string) =>
      matchNewsletterConsent(blocks, prefixed, {
        path: "/fr/a-propos",
        language: "fr",
        block,
        wording: untranslatedSentence,
      });
    expect(through("section_untranslated")).toMatchObject({ outcome: "shown", wordingLanguage: "en" });
    expect(through("section_translated")).toMatchObject({ outcome: "shown", wordingLanguage: "fr" });
  });

  it("refuses a form that names no block, because the language the person saw is not known", () => {
    expect(
      matchNewsletterConsent(newsletterConsentBlocksOf(siteWithTwinSentence()), prefixed, {
        path: "/fr/a-propos",
        language: "fr",
        wording: untranslatedSentence,
      }),
    ).toEqual({ outcome: "refused", reason: "sentence_language_ambiguous" });
  });
});

describe("matchNewsletterConsent", () => {
  const blocks = () => newsletterConsentBlocksOf(siteWithSignups());

  it("on a prefixed site, refuses / and /about and accepts /en/ and /en/about (#303)", () => {
    const at = (path: string, block: string) =>
      matchNewsletterConsent(blocks(), prefixed, { path, block, wording: englishSentence });
    // `/` is the language chooser and `/about` is not found on a prefixed
    // site, so neither page showed the sentence.
    expect(at("/", "section_home")).toEqual({ outcome: "refused", reason: "page_has_no_signup" });
    expect(at("/about", "section_translated")).toEqual({
      outcome: "refused",
      reason: "page_has_no_signup",
    });
    expect(at("/en/", "section_home")).toMatchObject({ outcome: "shown", pageLanguage: "en" });
    expect(at("/en/about", "section_translated")).toMatchObject({ outcome: "shown", pageLanguage: "en" });
  });

  it("on a one-language site, accepts / and /about (#303)", () => {
    const single = newsletterConsentBlocksOf(oneLanguageSite());
    const at = (path: string, block: string) =>
      matchNewsletterConsent(single, singleLanguages, { path, block, wording: englishSentence });
    expect(at("/", "section_home")).toMatchObject({ outcome: "shown", pageLanguage: "en" });
    expect(at("/about", "section_translated")).toMatchObject({ outcome: "shown", pageLanguage: "en" });
    expect(at("/en/about", "section_translated")).toEqual({
      outcome: "refused",
      reason: "page_has_no_signup",
    });
  });

  it("accepts a French sentence that a block on the French page shows", () => {
    expect(
      matchNewsletterConsent(blocks(), prefixed, {
        path: "/fr/a-propos/",
        language: "fr",
        block: "section_translated",
        wording: ` ${frenchSentence} `,
      }),
    ).toEqual({ outcome: "shown", pageLanguage: "fr", wording: frenchSentence, wordingLanguage: "fr" });
  });

  it("takes the page language from the address when the form sends none", () => {
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/a-propos", wording: frenchSentence }),
    ).toMatchObject({ outcome: "shown", pageLanguage: "fr" });
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/en/about", wording: englishSentence }),
    ).toMatchObject({ outcome: "shown", pageLanguage: "en" });
  });

  it("accepts the English sentence a French page shows when its block has no French text", () => {
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/a-propos", language: "fr", wording: untranslatedSentence }),
    ).toEqual({ outcome: "shown", pageLanguage: "fr", wording: untranslatedSentence, wordingLanguage: "en" });
  });

  it("checks the sentence against the reported page, not the whole site", () => {
    // The French home page shows `homeSentence`. The French about page does not.
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/a-propos", language: "fr", wording: homeSentence }),
    ).toEqual({ outcome: "refused", reason: "sentence_not_shown" });
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/", language: "fr", wording: homeSentence }),
    ).toMatchObject({ outcome: "shown", wordingLanguage: "fr" });
  });

  it("refuses a block that is not on the page, or that does not show the sentence", () => {
    expect(
      matchNewsletterConsent(blocks(), prefixed, {
        path: "/fr/a-propos",
        language: "fr",
        block: "section_home",
        wording: frenchSentence,
      }),
    ).toEqual({ outcome: "refused", reason: "sentence_not_shown" });
    expect(
      matchNewsletterConsent(blocks(), prefixed, {
        path: "/fr/a-propos",
        language: "fr",
        block: "section_untranslated",
        wording: frenchSentence,
      }),
    ).toEqual({ outcome: "refused", reason: "sentence_not_shown" });
  });

  it("refuses a page with no newsletter block, and a language that is not the page language", () => {
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/team", language: "fr", wording: englishOnlyPageSentence }),
    ).toEqual({ outcome: "refused", reason: "page_has_no_signup" });
    expect(
      matchNewsletterConsent(blocks(), prefixed, { path: "/fr/a-propos", language: "en", wording: frenchSentence }),
    ).toEqual({ outcome: "refused", reason: "language_not_page_language" });
  });

  it("refuses a sentence that the page does not show in its language", () => {
    for (const [path, wording] of [
      ["/en/about", frenchSentence],
      ["/fr/a-propos", englishSentence],
      ["/fr/a-propos", hiddenInFrenchSentence],
      ["/en/about", "We will sell your address."],
    ] as const) {
      expect(matchNewsletterConsent(blocks(), prefixed, { path, wording })).toEqual({
        outcome: "refused",
        reason: "sentence_not_shown",
      });
    }
  });
});
