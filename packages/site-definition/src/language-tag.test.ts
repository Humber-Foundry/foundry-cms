import { describe, expect, it } from "vitest";

import {
  isLanguageTag,
  normalizeLanguageTag,
  siteDefinitionSchema,
} from "./index";

/** Tags in the stored form: the form a Site Definition holds (ADR-0056). */
const storedForm = ["en", "fr", "fr-CA", "es-419", "zh-Hant", "zh-Hant-TW", "haw"];

/**
 * Values that are not in the stored form. Some of them become stored form
 * after `normalizeLanguageTag`; the rest stay refused.
 */
const notStoredForm = [
  "",
  "f",
  "FR",
  "fr-ca",
  "zh-hant-tw",
  "english",
  "abcd",
  "fr_CA",
  "fr-",
  "-fr",
  "fr--CA",
  "en-1",
  "fr-a1",
  "de-DE-1996",
  "en-x-test",
  "en-US-u-ca-gregory",
  "blog",
  "dash",
  " fr",
  "fr ",
  "<b>",
  `fr-${"a".repeat(40)}`,
];

describe("isLanguageTag: the one check of the stored language-tag form (#424)", () => {
  it("accepts a tag in the stored form", () => {
    for (const tag of storedForm) {
      expect(isLanguageTag(tag), tag).toBe(true);
    }
  });

  it("refuses a value that is not in the stored form", () => {
    for (const value of [...notStoredForm, 7, null, undefined, {}, ["fr"]]) {
      expect(isLanguageTag(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("is the rule the Site Definition schema uses for every language tag", () => {
    const schemaShape = new RegExp(siteDefinitionSchema.$defs.languageTag.pattern, "u");
    for (const value of [...storedForm, ...notStoredForm]) {
      expect(isLanguageTag(value), value).toBe(schemaShape.test(value));
    }
  });
});

describe("normalizeLanguageTag: the one input step before the check (#424)", () => {
  it("writes each part of a tag in its stored case", () => {
    expect(normalizeLanguageTag("FR")).toBe("fr");
    expect(normalizeLanguageTag("Fr")).toBe("fr");
    expect(normalizeLanguageTag("fr-ca")).toBe("fr-CA");
    expect(normalizeLanguageTag("FR-ca")).toBe("fr-CA");
    expect(normalizeLanguageTag("EN-us")).toBe("en-US");
    expect(normalizeLanguageTag("zh-hant-tw")).toBe("zh-Hant-TW");
    expect(normalizeLanguageTag("ZH-HANT")).toBe("zh-Hant");
    expect(normalizeLanguageTag("es-419")).toBe("es-419");
  });

  it("returns a tag in the stored form unchanged", () => {
    for (const tag of storedForm) {
      expect(normalizeLanguageTag(tag), tag).toBe(tag);
    }
  });

  it("returns every tag of the stored form unchanged, for every language part", () => {
    // Every two- and three-letter language, alone and with a script and a
    // region of each kind. Each one is in the stored form.
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const languages: string[] = [];
    for (const first of letters) {
      for (const second of letters) {
        languages.push(first + second);
        for (const third of letters) languages.push(first + second + third);
      }
    }
    const suffixes = ["", "-Latn", "-CA", "-419", "-Hant-TW", "-Cyrl-001"];
    let checked = 0;
    for (const language of languages) {
      for (const suffix of suffixes) {
        const tag = language + suffix;
        expect(isLanguageTag(tag)).toBe(true);
        if (normalizeLanguageTag(tag) !== tag) {
          expect.fail(`normalizeLanguageTag changed ${tag}`);
        }
        checked += 1;
      }
    }
    expect(checked).toBe((26 * 26 + 26 * 26 * 26) * suffixes.length);
  });

  it("gives the same result when it runs twice", () => {
    for (const value of [...storedForm, ...notStoredForm]) {
      const once = normalizeLanguageTag(value);
      expect(normalizeLanguageTag(once), value).toBe(once);
    }
  });

  it("changes only ASCII letters, so a non-ASCII letter is still refused", () => {
    // U+212A KELVIN SIGN lower-cases to an ASCII `k`, U+0130 LATIN CAPITAL
    // LETTER I WITH DOT ABOVE to `i` and a dot, and U+0131 LATIN SMALL LETTER
    // DOTLESS I upper-cases to an ASCII `I`.
    const normalized: ReadonlyArray<readonly [string, string]> = [
      ["KO", "Ko"],
      ["Ka-CA", "Ka-CA"],
      ["İT", "İt"],
      ["zh-Ηant", "zh-Ηant"],
      ["zh-HanK", "zh-HanK"],
      ["fr-KA", "fr-KA"],
      ["fr-cı", "fr-cı"],
      ["fr-ıa", "fr-ıa"],
    ];
    for (const [value, expected] of normalized) {
      expect(normalizeLanguageTag(value), value).toBe(expected);
      expect(isLanguageTag(normalizeLanguageTag(value)), value).toBe(false);
    }
  });

  it("gives a valid tag only for a value of ASCII letters, digits and hyphens", () => {
    // Every value of one to four characters from this set. It mixes ASCII
    // letters with letters whose case mapping gives an ASCII letter.
    const characters = ["e", "N", "k", "K", "K", "ı", "İ", "ſ", "-", "1"];
    let values = [""];
    let checked = 0;
    for (let length = 1; length <= 4; length += 1) {
      values = values.flatMap((value) => characters.map((character) => value + character));
      for (const value of values) {
        if (isLanguageTag(normalizeLanguageTag(value)) && !/^[A-Za-z0-9-]+$/u.test(value)) {
          expect.fail(`normalizeLanguageTag made ${JSON.stringify(value)} a valid tag`);
        }
        checked += 1;
      }
    }
    expect(checked).toBe(10 + 100 + 1_000 + 10_000);
  });

  it("does not turn a value the check refuses into some other valid tag", () => {
    // Only the case of a letter may change. A value that is still not in the
    // stored form after that is refused by the check.
    for (const value of notStoredForm) {
      const normalized = normalizeLanguageTag(value);
      expect(normalized.toLowerCase(), value).toBe(value.toLowerCase());
    }
    for (const value of ["english", "de-DE-1996", "en-x-test", "en-1", "fr_CA", " fr", "fr "]) {
      expect(isLanguageTag(normalizeLanguageTag(value)), value).toBe(false);
    }
  });
});
