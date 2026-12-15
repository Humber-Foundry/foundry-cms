import { describe, expect, it } from "vitest";

import {
  languageView,
  pageFieldPath,
  setTranslation,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { untranslatedTwoLanguageSite } from "./test-support/two-language-site";

import {
  findNewsletterConsentWording,
  newsletterConsentWordingsOf,
} from "./newsletter-consent-wordings";
import { installedPageComponentRegistry, newsletterSignupComponent } from "../foundry/page-components";

const englishSentence = "We send you the newsletter and nothing else.";
const frenchSentence = "Nous vous envoyons l’infolettre et rien d’autre.";
const hiddenInFrenchSentence = "This block is shown in English only.";
const untranslatedSentence = "This sentence has no French text yet.";
const englishOnlyPageSentence = "This page is in English only.";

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
    if (page.id === "page_team") {
      return { ...page, sections: [signupSection("section_team", englishOnlyPageSentence)] };
    }
    return page;
  });
  const definition = { ...base, pages };
  const about = pages.find(({ id }) => id === "page_about")!;
  return setTranslation(
    definition,
    "fr",
    `${pageFieldPath(about, "section_translated")}.props.consentNote`,
    frenchSentence,
    installedPageComponentRegistry,
  );
}

describe("newsletterConsentWordingsOf", () => {
  it("lists each sentence a page language shows, with the language of the sentence", () => {
    const wordings = newsletterConsentWordingsOf(siteWithSignups());
    expect(wordings).toEqual(
      expect.arrayContaining([
        { pageLanguage: "en", wording: englishSentence, wordingLanguage: "en" },
        { pageLanguage: "en", wording: untranslatedSentence, wordingLanguage: "en" },
        { pageLanguage: "en", wording: hiddenInFrenchSentence, wordingLanguage: "en" },
        { pageLanguage: "en", wording: englishOnlyPageSentence, wordingLanguage: "en" },
        { pageLanguage: "fr", wording: frenchSentence, wordingLanguage: "fr" },
        // A French page with no French sentence shows the English one.
        { pageLanguage: "fr", wording: untranslatedSentence, wordingLanguage: "en" },
      ]),
    );
    expect(wordings).toHaveLength(6);
  });

  it("lists the same sentences the French language view draws", () => {
    const definition = siteWithSignups();
    const view = languageView(definition, "fr", installedPageComponentRegistry);
    const drawn = view.definition.pages.flatMap((page) =>
      page.sections.flatMap((section) =>
        section.type === "registered" && section.component === newsletterSignupComponent.type
          ? [String((section.props as { consentNote?: unknown }).consentNote).trim()]
          : [],
      ),
    );
    const listed = newsletterConsentWordingsOf(definition)
      .filter(({ pageLanguage }) => pageLanguage === "fr")
      .map(({ wording }) => wording);
    expect(new Set(listed)).toEqual(new Set(drawn));
  });

  it("lists only the default language on a one-language site", () => {
    const base = siteWithSignups();
    const single = {
      ...base,
      site: {
        ...base.site,
        languages: { default: "en", available: ["en"], addressMode: "single" as const },
        translations: undefined,
      },
      pages: base.pages.map(({ translations: _t, ...page }) => page),
    } as SiteDefinition;
    const wordings = newsletterConsentWordingsOf(single);
    expect(wordings.every(({ pageLanguage }) => pageLanguage === "en")).toBe(true);
    expect(wordings).toHaveLength(4);
  });
});

describe("one sentence that is a translation on one page and default text on another", () => {
  // The French text of `section_translated` is written to be the same words
  // as the untranslated sentence of `section_untranslated`. A French page
  // then shows those words both as French text and as English text.
  function siteWithTwinSentence(): SiteDefinition {
    const definition = siteWithSignups();
    const about = definition.pages.find(({ id }) => id === "page_about")!;
    return setTranslation(
      definition,
      "fr",
      `${pageFieldPath(about, "section_translated")}.props.consentNote`,
      untranslatedSentence,
      installedPageComponentRegistry,
    );
  }

  it("records the page language whatever the order of the blocks (#303)", () => {
    const definition = siteWithTwinSentence();
    const reversed = {
      ...definition,
      pages: definition.pages.map((page) => ({ ...page, sections: [...page.sections].reverse() })),
    };
    for (const candidate of [definition, reversed]) {
      expect(
        findNewsletterConsentWording(newsletterConsentWordingsOf(candidate), "fr", untranslatedSentence),
      ).toEqual({ wording: untranslatedSentence, wordingLanguage: "fr" });
    }
  });
});

describe("findNewsletterConsentWording", () => {
  const wordings = () => newsletterConsentWordingsOf(siteWithSignups());

  it("accepts a French sentence shown on a French page, in French", () => {
    expect(findNewsletterConsentWording(wordings(), "fr", ` ${frenchSentence} `)).toEqual({
      wording: frenchSentence,
      wordingLanguage: "fr",
    });
  });

  it("accepts the English sentence a French page shows when it has no French text", () => {
    expect(findNewsletterConsentWording(wordings(), "fr", untranslatedSentence)).toEqual({
      wording: untranslatedSentence,
      wordingLanguage: "en",
    });
  });

  it("refuses a sentence that the page language does not show", () => {
    expect(findNewsletterConsentWording(wordings(), "en", frenchSentence)).toBeNull();
    expect(findNewsletterConsentWording(wordings(), "fr", englishSentence)).toBeNull();
    expect(findNewsletterConsentWording(wordings(), "fr", hiddenInFrenchSentence)).toBeNull();
    expect(findNewsletterConsentWording(wordings(), "fr", englishOnlyPageSentence)).toBeNull();
    expect(findNewsletterConsentWording(wordings(), "de", englishSentence)).toBeNull();
    expect(findNewsletterConsentWording(wordings(), "en", "We will sell your address.")).toBeNull();
  });
});
