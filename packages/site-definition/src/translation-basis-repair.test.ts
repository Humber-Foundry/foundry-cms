import { describe, expect, it } from "vitest";

import {
  createReferenceSiteDefinition,
  editorLanguageView,
  findTranslation,
  homePage,
  referenceSiteDefinition,
  setTranslationEntry,
  translationWork,
  upgradeSiteDefinition,
  withoutRefusedTranslationBases,
  type SiteDefinition,
} from "./index";

/**
 * #391: load and upgrade check each stored `basis` with the field's own
 * limits. A basis the field would refuse is taken out, so the site still
 * loads. The translation text is never changed or taken out, and the
 * translation then shows as out of date. A page's SEO title allows at most
 * 300 characters.
 */
const seoTitle = `${homePage(referenceSiteDefinition).id}.seo.title`;
const french = "Titre de la page d’accueil";

function twoLanguageSite(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
}

/** A stored definition whose French SEO title has the given basis. */
function storedWithBasis(basis: string): SiteDefinition {
  return setTranslationEntry(twoLanguageSite(), "fr", seoTitle, {
    value: french,
    basis,
  });
}

/** The same JSON text for the same value, whatever the key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

describe("a stored basis the field would refuse (#391)", () => {
  it("is taken out on load, and the translation text is kept", () => {
    const loaded = createReferenceSiteDefinition(
      JSON.parse(JSON.stringify(storedWithBasis("a".repeat(301)))),
    );

    expect(findTranslation(loaded, "fr", seoTitle)).toEqual({ value: french });
  });

  it("is taken out on upgrade, and the translation text is kept", () => {
    const upgraded = upgradeSiteDefinition(
      JSON.parse(JSON.stringify(storedWithBasis("a".repeat(301)))),
    );

    expect(findTranslation(upgraded, "fr", seoTitle)).toEqual({ value: french });
  });

  it("leaves the translation out of date in the editor and the translation work", () => {
    const upgraded = upgradeSiteDefinition(storedWithBasis("a".repeat(301)));

    const check = editorLanguageView(upgraded, "fr").outOfDate.get(seoTitle);
    expect(check).toBeDefined();
    expect(check!.basis).toBeUndefined();
    expect(check!.value).toBe(french);
    expect(translationWork(upgraded, "fr")).toContainEqual(
      expect.objectContaining({ path: seoTitle, status: "outOfDate", value: french }),
    );
  });

  it("never changes the translation text or any other part of the definition", () => {
    const stored = storedWithBasis("a".repeat(301));
    const repaired = withoutRefusedTranslationBases(stored);

    const { translations: _storedTranslations, ...storedHome } = homePage(stored);
    const { translations: _repairedTranslations, ...repairedHome } = homePage(repaired);
    expect(repairedHome).toEqual(storedHome);
    expect(repaired.site).toEqual(stored.site);
    expect(repaired.blog).toEqual(stored.blog);
    expect(findTranslation(repaired, "fr", seoTitle)?.value).toBe(
      findTranslation(stored, "fr", seoTitle)?.value,
    );
  });

  it("keeps a basis at the field's limit", () => {
    const upgraded = upgradeSiteDefinition(storedWithBasis("a".repeat(300)));

    expect(findTranslation(upgraded, "fr", seoTitle)).toEqual({
      value: french,
      basis: "a".repeat(300),
    });
  });
});

describe("a stored definition where every basis is accepted (#391)", () => {
  it("keeps the same canonical JSON after load and upgrade", () => {
    const stored = storedWithBasis(referenceSiteDefinition.site.name);
    const bytes = JSON.parse(JSON.stringify(stored));

    expect(canonical(upgradeSiteDefinition(bytes))).toBe(canonical(stored));
    expect(canonical(createReferenceSiteDefinition(bytes))).toBe(canonical(stored));
  });

  it("is the same object after the repair", () => {
    const stored = storedWithBasis(referenceSiteDefinition.site.name);

    expect(withoutRefusedTranslationBases(stored)).toBe(stored);
  });
});
