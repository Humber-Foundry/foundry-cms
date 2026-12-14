import {
  homePage,
  referenceSiteDefinition,
  setTranslation,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
} from "@humber-foundry/site-definition";

/**
 * A two-language test fixture: `en` (the default) and `fr`, with `prefixed`
 * addresses.
 *
 * - The home page and `page_about` are shown in both languages. The about
 *   page has the web address `about` in English and `a-propos` in French.
 * - `page_team` is shown in English only.
 * - The home page's call to action links to `page_team`, so a French page
 *   holds a link to a page not shown in French (spec #291 decision 8).
 * - The site name, the hero title and the about page's quote have French
 *   text. Every other text has none, so it shows the English text.
 *
 * The ids are chosen to read clearly in a failure message.
 */
export const aboutPageId = "page_about";
export const teamPageId = "page_team";
export const aboutQuoteFrench = "Cette page prouve le montage de test.";
export const heroTitleFrench = "Une bonne idée, utile.";
export const siteNameFrench = "Référence Foundry";

const aboutPage: SitePage = {
  id: aboutPageId,
  slug: "about",
  title: "About",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  media: [],
  sections: [
    {
      id: "section_about_intro",
      type: "proof",
      variant: "panel",
      quote: "This page proves the fixture.",
      attribution: "Two-language fixture",
      metrics: [],
    },
  ],
};

const teamPage: SitePage = {
  id: teamPageId,
  slug: "team",
  title: "Team",
  languages: ["en"],
  seo: { title: "", description: "", keywords: [], shareImage: null },
  media: [],
  sections: [],
};

function linkContactToTeam(section: PageSection): PageSection {
  return section.type === "callToAction"
    ? { ...section, action: { ...section.action, href: `page:${teamPageId}` as SiteHref } }
    : section;
}

/** The fixture before any translation is written. */
export function untranslatedTwoLanguageSite(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: [
      { ...home, sections: home.sections.map(linkContactToTeam) },
      aboutPage,
      teamPage,
    ],
  };
}

/** The fixture with its French text. */
export function twoLanguageSite(): SiteDefinition {
  const siteId = referenceSiteDefinition.site.id;
  let definition = untranslatedTwoLanguageSite();
  definition = setTranslation(definition, "fr", `${siteId}.name`, siteNameFrench);
  definition = setTranslation(definition, "fr", "section_hero.title", heroTitleFrench);
  definition = setTranslation(definition, "fr", `${aboutPageId}.slug`, "a-propos");
  definition = setTranslation(
    definition,
    "fr",
    `${aboutPageId}.section_about_intro.quote`,
    aboutQuoteFrench,
  );
  return definition;
}
