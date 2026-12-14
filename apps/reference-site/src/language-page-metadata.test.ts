import { describe, expect, it } from "vitest";

import {
  homePage,
  referenceSiteDefinition,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { languagePageMetadata, languageChooserMetadata } from "./public-language";
import {
  aboutPageId,
  siteNameFrench,
  teamPageId,
  twoLanguageSite,
  untranslatedTwoLanguageSite,
} from "./test-support/two-language-site";

/**
 * The head of a page with a language in its address (spec #291 section 5.4,
 * decision 16, ADR-0062). The acceptance case is the French About page of
 * the two-language fixture: it has no French page name and the site has no
 * French site description.
 */
const origin = "https://example.com";
const siteId = referenceSiteDefinition.site.id;
const englishName = referenceSiteDefinition.site.name;
const englishDescription = referenceSiteDefinition.site.description;

function withOrigin(
  definition: SiteDefinition,
  canonicalOrigin = origin,
): SiteDefinition {
  return { ...definition, site: { ...definition.site, canonicalOrigin } };
}

/** The fixture, with an English share image description on the About page. */
function withAboutShareImage(definition: SiteDefinition): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id === aboutPageId
        ? {
            ...page,
            seo: {
              ...page.seo,
              keywords: ["about"],
              shareImage: { url: "/api/media/asset_about", alt: "Our office" },
            },
          }
        : page,
    ),
  };
}

/** Every text value in the metadata, flattened, to search for English. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(texts);
  }
  return [];
}

describe("the head of the French About page", () => {
  const metadata = () =>
    languagePageMetadata(
      withAboutShareImage(withOrigin(twoLanguageSite())),
      "fr",
      aboutPageId,
    );

  it("has a title with no English text", () => {
    expect(metadata().title).toBe(siteNameFrench);
  });

  it("has no meta description, so no English layout description shows", () => {
    expect(metadata().description).toBeNull();
  });

  it("gives Open Graph the French title and no description", () => {
    const { openGraph } = metadata();
    expect(openGraph).toMatchObject({ title: siteNameFrench, siteName: siteNameFrench });
    expect(openGraph).not.toHaveProperty("description");
  });

  it("gives Twitter the French title and no description", () => {
    const { twitter } = metadata();
    expect(twitter).toMatchObject({ title: siteNameFrench });
    expect(twitter).not.toHaveProperty("description");
  });

  it("describes no share image when the description has no French", () => {
    const { openGraph, twitter } = metadata();
    const image = { url: `${origin}/api/media/asset_about` };
    expect(openGraph?.images).toEqual([image]);
    expect(twitter?.images).toEqual([image]);
  });

  it("has no English keywords", () => {
    expect(metadata()).not.toHaveProperty("keywords");
  });

  it("holds no English text anywhere", () => {
    const found = texts(metadata());
    for (const english of ["About", "Our office", "about", englishDescription]) {
      expect(found).not.toContain(english);
    }
    expect(found.join(" ")).not.toContain(englishName);
  });

  it("is canonical to its own French address", () => {
    expect(metadata().alternates?.canonical).toBe(`${origin}/fr/a-propos`);
    expect(metadata().openGraph).toMatchObject({ url: `${origin}/fr/a-propos` });
  });

  it("lists each language it is shown in, plus x-default at the chooser", () => {
    expect(metadata().alternates?.languages).toEqual({
      en: `${origin}/en/about`,
      fr: `${origin}/fr/a-propos`,
      "x-default": `${origin}/`,
    });
  });

  it("names its locale and the other languages of the page", () => {
    expect(metadata().openGraph).toMatchObject({
      locale: "fr",
      alternateLocale: ["en"],
    });
  });
});

describe("the head of a language page", () => {
  it("uses the language's own name as the title when nothing is in French", () => {
    const metadata = languagePageMetadata(
      withOrigin(untranslatedTwoLanguageSite()),
      "fr",
      aboutPageId,
    );
    expect(metadata.title).toBe("Français");
    // Next.js copies the title into og:title and twitter:title when they are
    // unset (ADR-0062 section 2), so both are the same text.
    expect(metadata.openGraph).toMatchObject({ title: "Français" });
    expect(metadata.twitter).toMatchObject({ title: "Français" });
    expect(metadata.openGraph).not.toHaveProperty("siteName");
    expect(metadata.description).toBeNull();
    const found = texts(metadata).join(" ");
    for (const english of [englishName, englishDescription, "About", "English"]) {
      expect(found).not.toContain(english);
    }
  });

  it("uses the French home page name on the home page when the site name has no French", () => {
    const home = homePage(referenceSiteDefinition).id;
    const definition = setTranslation(
      withOrigin(untranslatedTwoLanguageSite()),
      "fr",
      `${home}.title`,
      "Accueil",
    );
    const metadata = languagePageMetadata(definition, "fr", home);

    expect(metadata.title).toBe("Accueil");
    expect(metadata.openGraph).toMatchObject({ title: "Accueil" });
    expect(metadata.twitter).toMatchObject({ title: "Accueil" });
  });

  it("uses the French site name before the French home page name on the home page", () => {
    const home = homePage(referenceSiteDefinition).id;
    const definition = setTranslation(withOrigin(twoLanguageSite()), "fr", `${home}.title`, "Accueil");

    expect(languagePageMetadata(definition, "fr", home).title).toBe(siteNameFrench);
  });

  it("uses the French page name, the French site description and the French image description", () => {
    let definition = withAboutShareImage(withOrigin(twoLanguageSite()));
    definition = setTranslation(definition, "fr", `${aboutPageId}.title`, "À propos");
    definition = setTranslation(definition, "fr", `${siteId}.description`, "Un site utile.");
    definition = setTranslation(
      definition,
      "fr",
      `${aboutPageId}.seo.shareImage.alt`,
      "Notre bureau",
    );
    const metadata = languagePageMetadata(definition, "fr", aboutPageId);

    expect(metadata.title).toBe(`À propos — ${siteNameFrench}`);
    expect(metadata.description).toBe("Un site utile.");
    expect(metadata.openGraph).toMatchObject({
      title: `À propos — ${siteNameFrench}`,
      description: "Un site utile.",
      images: [{ url: `${origin}/api/media/asset_about`, alt: "Notre bureau" }],
    });
    expect(metadata.twitter).toMatchObject({
      title: `À propos — ${siteNameFrench}`,
      description: "Un site utile.",
    });
  });

  it("lists only the languages a page is shown in", () => {
    const metadata = languagePageMetadata(withOrigin(twoLanguageSite()), "en", teamPageId);

    expect(metadata.alternates?.languages).toEqual({
      en: `${origin}/en/team`,
      "x-default": `${origin}/`,
    });
    expect(metadata.openGraph).toMatchObject({ locale: "en" });
    expect(metadata.openGraph).not.toHaveProperty("alternateLocale");
  });

  it("gives the home page the address /<lang>/", () => {
    const home = homePage(referenceSiteDefinition).id;
    const metadata = languagePageMetadata(withOrigin(twoLanguageSite()), "fr", home);

    expect(metadata.alternates).toEqual({
      canonical: `${origin}/fr/`,
      languages: {
        en: `${origin}/en/`,
        fr: `${origin}/fr/`,
        "x-default": `${origin}/`,
      },
    });
  });

  it("keeps English text on an English page", () => {
    const metadata = languagePageMetadata(withOrigin(twoLanguageSite()), "en", aboutPageId);

    expect(metadata.title).toBe(`About — ${englishName}`);
    expect(metadata.description).toBe(englishDescription);
  });

  it("writes a regional language tag as an Open Graph locale", () => {
    const untranslated = withOrigin(untranslatedTwoLanguageSite());
    const definition: SiteDefinition = {
      ...untranslated,
      site: {
        ...untranslated.site,
        languages: { default: "en", available: ["en", "fr-CA"], addressMode: "prefixed" },
      },
    };
    const metadata = languagePageMetadata(definition, "fr-CA", aboutPageId);

    expect(metadata.openGraph).toMatchObject({ locale: "fr_CA", alternateLocale: ["en"] });
  });

  it("gives no address when the site has no site address", () => {
    const metadata = languagePageMetadata(withOrigin(twoLanguageSite(), ""), "fr", aboutPageId);

    expect(metadata).not.toHaveProperty("alternates");
    expect(metadata.openGraph).not.toHaveProperty("url");
    expect(metadata.openGraph).toMatchObject({ locale: "fr", alternateLocale: ["en"] });
  });
});

describe("the head of the language chooser", () => {
  it("is canonical to / and lists the home page of each language", () => {
    const metadata = languageChooserMetadata(withOrigin(twoLanguageSite()));

    expect(metadata).toMatchObject({
      title: englishName,
      description: englishDescription,
      alternates: {
        canonical: `${origin}/`,
        languages: {
          en: `${origin}/en/`,
          fr: `${origin}/fr/`,
          "x-default": `${origin}/`,
        },
      },
    });
  });

  it("has only its title and description when the site has no site address", () => {
    expect(languageChooserMetadata(withOrigin(twoLanguageSite(), ""))).toEqual({
      title: englishName,
      description: englishDescription,
    });
  });
});
