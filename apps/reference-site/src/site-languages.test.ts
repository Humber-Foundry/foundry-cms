import { describe, expect, it } from "vitest";

import { installedSiteDefinition } from "@/foundry/site-definition";
import { upgradeSiteDefinition } from "@humber-foundry/site-definition";

import {
  addressLanguage,
  documentLanguage,
  languageHomeSegments,
  publicPageAddress,
  singleLanguageSite,
  siteLanguages,
  type SiteLanguages,
} from "./site-languages";

const prefixed: SiteLanguages = {
  default: "en",
  available: ["en", "fr"],
  addressMode: "prefixed",
};

describe("site languages", () => {
  it("gives a site with no language settings one language, en, in single mode", () => {
    expect(siteLanguages(installedSiteDefinition)).toEqual(singleLanguageSite);
    expect(singleLanguageSite).toEqual({
      default: "en",
      available: ["en"],
      addressMode: "single",
    });
  });

  it("reads the stored language settings", () => {
    expect(
      siteLanguages({
        ...installedSiteDefinition,
        site: { ...installedSiteDefinition.site, languages: prefixed },
      }),
    ).toEqual(prefixed);
  });

  it("agrees with the value the 1.8.0 projection gives an older site", () => {
    const { languages: _languages, ...site } = installedSiteDefinition.site;
    const storedAt170 = {
      ...installedSiteDefinition,
      definitionVersion: "1.7.0",
      schemaVersion: "1.7.0",
      site,
    };

    expect(upgradeSiteDefinition(storedAt170).site.languages).toEqual(
      singleLanguageSite,
    );
  });

  it("reads no language from the address in single mode", () => {
    expect(addressLanguage(singleLanguageSite, "en")).toBeNull();
    expect(addressLanguage(singleLanguageSite, "about")).toBeNull();
    expect(languageHomeSegments(singleLanguageSite)).toEqual([]);
  });

  it("reads each site language from the first address segment in prefixed mode", () => {
    expect(addressLanguage(prefixed, "en")).toBe("en");
    expect(addressLanguage(prefixed, "fr")).toBe("fr");
    expect(addressLanguage(prefixed, "de")).toBeNull();
    expect(addressLanguage(prefixed, "about")).toBeNull();
    expect(languageHomeSegments(prefixed)).toEqual(["en", "fr"]);
  });

  it("gives the document the address language, else the default language", () => {
    expect(documentLanguage(singleLanguageSite, "about")).toBe("en");
    expect(documentLanguage(singleLanguageSite, undefined)).toBe("en");
    expect(documentLanguage(prefixed, "fr")).toBe("fr");
    expect(documentLanguage(prefixed, "en")).toBe("en");
    expect(documentLanguage(prefixed, "about")).toBe("en");
    expect(
      documentLanguage({ ...prefixed, default: "fr" }, undefined),
    ).toBe("fr");
  });
});

describe("publicPageAddress (#303)", () => {
  const single: SiteLanguages = { default: "en", available: ["en"], addressMode: "single" };

  it("reads a prefixed address only with a language first", () => {
    expect(publicPageAddress(prefixed, [])).toEqual({ kind: "chooser" });
    expect(publicPageAddress(prefixed, ["fr"])).toEqual({
      kind: "page",
      language: "fr",
      slug: "",
      prefixed: true,
    });
    expect(publicPageAddress(prefixed, ["en", "about"])).toEqual({
      kind: "page",
      language: "en",
      slug: "about",
      prefixed: true,
    });
    for (const segments of [["about"], ["de", "about"], ["en", "about", "x"]]) {
      expect(publicPageAddress(prefixed, segments)).toBeNull();
    }
  });

  it("reads a single address as a page in the default language", () => {
    expect(publicPageAddress(single, [])).toEqual({
      kind: "page",
      language: "en",
      slug: "",
      prefixed: false,
    });
    expect(publicPageAddress(single, ["about"])).toEqual({
      kind: "page",
      language: "en",
      slug: "about",
      prefixed: false,
    });
    expect(publicPageAddress(single, ["about", "team"])).toBeNull();
  });
});
