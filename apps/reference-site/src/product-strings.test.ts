import { describe, expect, it } from "vitest";

import { productStringOverrides } from "../foundry/product-strings";
import {
  formatProductString,
  productStringLanguage,
  productStringMarks,
  shippedProductStrings,
  resolveProductStrings,
  shippedLanguageFor,
} from "./product-strings";

const placeholders = (text: string) =>
  [...text.matchAll(/\{([a-zA-Z]+)\}/gu)].map((match) => match[1]).sort();

describe("the product string catalogue", () => {
  const { en, fr } = shippedProductStrings;

  it("has the same groups and the same keys in en and fr", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    for (const group of Object.keys(en) as (keyof typeof en)[]) {
      expect(Object.keys(fr[group]).sort(), group).toEqual(
        Object.keys(en[group]).sort(),
      );
    }
  });

  it("has a French text for every string, with the same placeholders", () => {
    for (const group of Object.keys(en) as (keyof typeof en)[]) {
      const english = en[group] as Record<string, string>;
      const french = fr[group] as Record<string, string>;
      for (const key of Object.keys(english)) {
        expect(french[key]!.trim(), `${group}.${key}`).not.toBe("");
        expect(placeholders(french[key]!), `${group}.${key}`).toEqual(
          placeholders(english[key]!),
        );
      }
    }
  });
});

describe("resolveProductStrings", () => {
  it("gives the product strings of a language the product ships", () => {
    expect(resolveProductStrings("fr", {})).toEqual(shippedProductStrings.fr);
    expect(resolveProductStrings("en", {})).toEqual(shippedProductStrings.en);
  });

  it("gives a regional language the strings of its base language", () => {
    expect(resolveProductStrings("fr-CA", {})).toEqual(shippedProductStrings.fr);
  });

  it("gives a language the product does not ship the en strings", () => {
    expect(resolveProductStrings("de", {})).toEqual(shippedProductStrings.en);
  });

  it("uses an installation override of one string in place of the product string", () => {
    const strings = resolveProductStrings("fr", {
      fr: { siteShell: { blogLink: "Carnet" } },
    });
    expect(strings.siteShell.blogLink).toBe("Carnet");
    expect(strings.siteShell.skipToContent).toBe(
      shippedProductStrings.fr.siteShell.skipToContent,
    );
    expect(strings.contactForm).toEqual(shippedProductStrings.fr.contactForm);
  });

  it("applies an override for a regional language after one for its base language", () => {
    const strings = resolveProductStrings("fr-CA", {
      fr: { siteShell: { blogLink: "Carnet", backToSite: "Retour" } },
      "fr-CA": { siteShell: { blogLink: "Carnet de route" } },
    });
    expect(strings.siteShell.blogLink).toBe("Carnet de route");
    expect(strings.siteShell.backToSite).toBe("Retour");
  });

  it("does not use an override made for another language", () => {
    const strings = resolveProductStrings("en", {
      fr: { siteShell: { blogLink: "Carnet" } },
    });
    expect(strings.siteShell.blogLink).toBe("Blog");
  });

  it("does not change the product catalogue when it applies an override", () => {
    resolveProductStrings("en", { en: { siteShell: { blogLink: "Journal" } } });
    expect(shippedProductStrings.en.siteShell.blogLink).toBe("Blog");
  });
});

describe("shippedLanguageFor", () => {
  it("names the shipped language whose strings a language gets", () => {
    expect(shippedLanguageFor("fr")).toBe("fr");
    expect(shippedLanguageFor("fr-CA")).toBe("fr");
    expect(shippedLanguageFor("en-GB")).toBe("en");
    expect(shippedLanguageFor("de")).toBe("en");
  });
});

describe("formatProductString", () => {
  it("puts each value in place of its placeholder", () => {
    expect(formatProductString("{siteName} home", { siteName: "Foundry" })).toBe(
      "Foundry home",
    );
  });

  it("leaves a placeholder with no value as it is", () => {
    expect(formatProductString("{siteName} home", {})).toBe("{siteName} home");
  });
});

describe("the reference installation", () => {
  it("overrides no product string", () => {
    expect(productStringOverrides).toEqual({});
  });
});

describe("productStringLanguage", () => {
  it("names the shipped language a string comes from", () => {
    expect(productStringLanguage("fr", "languageChooser", "title", {})).toBe("fr");
    expect(productStringLanguage("fr-CA", "languageChooser", "title", {})).toBe("fr");
    expect(productStringLanguage("de", "languageChooser", "title", {})).toBe("en");
  });

  it("names the language of an installation override that changes the string", () => {
    const overrides = {
      de: { languageChooser: { title: "Sprache wählen" } },
      "fr-CA": { languageChooser: { title: "Choisir une langue" } },
    };
    expect(productStringLanguage("de", "languageChooser", "title", overrides)).toBe("de");
    expect(productStringLanguage("de-AT", "languageChooser", "title", overrides)).toBe("de");
    expect(productStringLanguage("fr-CA", "languageChooser", "title", overrides)).toBe("fr-CA");
    expect(productStringLanguage("de", "siteShell", "blogLink", overrides)).toBe("en");
  });
});

describe("productStringMarks", () => {
  it("names every string of a group that a page in an unshipped language shows in English", () => {
    const keys = Object.keys(shippedProductStrings.en.siteShell);
    const marks = productStringMarks("de", "siteShell", {});
    expect(Object.keys(marks).sort()).toEqual(keys.sort());
    expect(new Set(Object.values(marks))).toEqual(new Set(["en"]));
  });

  it("names no string of a page whose language the product ships", () => {
    expect(productStringMarks("fr", "siteShell", {})).toEqual({});
    expect(productStringMarks("fr-CA", "siteShell", {})).toEqual({});
    expect(productStringMarks("en", "siteShell", {})).toEqual({});
    expect(productStringMarks("en-GB", "siteShell", {})).toEqual({});
  });

  it("leaves out a string that an installation override gives in the page language", () => {
    const overrides = { de: { siteShell: { blogLink: "Blog auf Deutsch" } } };
    const marks = productStringMarks("de", "siteShell", overrides);
    expect(marks.blogLink).toBeUndefined();
    expect(marks.skipToContent).toBe("en");
  });
});
