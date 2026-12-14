import { describe, expect, it } from "vitest";

import { publicStringOverrides } from "../foundry/public-strings";
import {
  formatPublicString,
  productPublicStrings,
  resolvePublicStrings,
} from "./public-strings";

const placeholders = (text: string) =>
  [...text.matchAll(/\{([a-zA-Z]+)\}/gu)].map((match) => match[1]).sort();

describe("the product string catalogue", () => {
  const { en, fr } = productPublicStrings;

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

describe("resolvePublicStrings", () => {
  it("gives the product strings of a language the product ships", () => {
    expect(resolvePublicStrings("fr", {})).toEqual(productPublicStrings.fr);
    expect(resolvePublicStrings("en", {})).toEqual(productPublicStrings.en);
  });

  it("gives a regional language the strings of its base language", () => {
    expect(resolvePublicStrings("fr-CA", {})).toEqual(productPublicStrings.fr);
  });

  it("gives a language the product does not ship the en strings", () => {
    expect(resolvePublicStrings("de", {})).toEqual(productPublicStrings.en);
  });

  it("uses an installation override of one string in place of the product string", () => {
    const strings = resolvePublicStrings("fr", {
      fr: { siteShell: { blogLink: "Carnet" } },
    });
    expect(strings.siteShell.blogLink).toBe("Carnet");
    expect(strings.siteShell.skipToContent).toBe(
      productPublicStrings.fr.siteShell.skipToContent,
    );
    expect(strings.contactForm).toEqual(productPublicStrings.fr.contactForm);
  });

  it("applies an override for a regional language after one for its base language", () => {
    const strings = resolvePublicStrings("fr-CA", {
      fr: { siteShell: { blogLink: "Carnet", backToSite: "Retour" } },
      "fr-CA": { siteShell: { blogLink: "Blogue" } },
    });
    expect(strings.siteShell.blogLink).toBe("Blogue");
    expect(strings.siteShell.backToSite).toBe("Retour");
  });

  it("does not use an override made for another language", () => {
    const strings = resolvePublicStrings("en", {
      fr: { siteShell: { blogLink: "Carnet" } },
    });
    expect(strings.siteShell.blogLink).toBe("Blog");
  });

  it("does not change the product catalogue when it applies an override", () => {
    resolvePublicStrings("en", { en: { siteShell: { blogLink: "Journal" } } });
    expect(productPublicStrings.en.siteShell.blogLink).toBe("Blog");
  });
});

describe("formatPublicString", () => {
  it("puts each value in place of its placeholder", () => {
    expect(formatPublicString("{siteName} home", { siteName: "Foundry" })).toBe(
      "Foundry home",
    );
  });

  it("leaves a placeholder with no value as it is", () => {
    expect(formatPublicString("{siteName} home", {})).toBe("{siteName} home");
  });
});

describe("the reference installation", () => {
  it("overrides no product string", () => {
    expect(publicStringOverrides).toEqual({});
  });
});
