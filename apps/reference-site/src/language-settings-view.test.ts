import { describe, expect, it } from "vitest";

import {
  addressModeConfirmLines,
  addressModeSentence,
  defaultLanguageLock,
  languagesSentence,
} from "./language-settings-view";

/**
 * Issue #376: Settings says the language settings in plain words, and the
 * address mode confirm names this site's own addresses.
 */

describe("the language settings in plain words", () => {
  it("names a one-language site and its addresses", () => {
    const languages = { default: "en", available: ["en"], addressMode: "single" } as const;

    expect(languagesSentence(languages)).toBe("This site is in English.");
    expect(addressModeSentence(languages)).toBe(
      "Visitors use the addresses you have today.",
    );
  });

  it("names the default language of a two-language site", () => {
    const languages = {
      default: "en",
      available: ["en", "fr"],
      addressMode: "single",
    } as const;

    expect(languagesSentence(languages)).toBe(
      "This site is in English and French. English is the default language.",
    );
    expect(addressModeSentence(languages)).toBe(
      "Visitors use the addresses you have today. They show the English pages. The French pages have no address yet. Turn on language addresses to show them.",
    );
  });

  it("explains language addresses", () => {
    expect(
      addressModeSentence({
        default: "en",
        available: ["en", "fr"],
        addressMode: "prefixed",
      }),
    ).toBe(
      "Each page address starts with its language, such as /en/ and /fr/. The address / shows a list of the languages.",
    );
  });
});

describe("the default language lock", () => {
  it("is open while the site has no translations", () => {
    expect(defaultLanguageLock(0)).toBeNull();
  });

  it("says why it is locked", () => {
    expect(defaultLanguageLock(3)).toBe(
      "The default language cannot change, because the site has 3 translated texts. The default language holds the text every translation was written from.",
    );
  });
});

describe("the address mode confirm", () => {
  it("names each address that stops working when language addresses turn on", () => {
    expect(
      addressModeConfirmLines("prefixed", [
        { from: "/", to: "/en/" },
        { from: "/about-us", to: "/en/about-us" },
        { from: "/blog", to: "/en/blog" },
        { from: "/blog/open-day", to: "/en/blog/open-day" },
      ]),
    ).toEqual([
      "/ will show a list of the languages. The home page moves to /en/.",
      "/about-us will show “page not found”. It moves to /en/about-us.",
      "/blog will show “page not found”. It moves to /en/blog.",
      "/blog/open-day will show “page not found”. It moves to /en/blog/open-day.",
    ]);
  });

  it("names each language address that stops working when they turn off", () => {
    expect(
      addressModeConfirmLines("single", [
        { from: "/en/", to: "/" },
        { from: "/en/about-us", to: "/about-us" },
        { from: "/fr/", to: null },
        { from: "/fr/a-propos", to: null },
        { from: "/en/blog", to: "/blog" },
        { from: "/fr/blog", to: null },
      ]),
    ).toEqual([
      "/ will show the home page instead of the list of languages.",
      "/en/ will show “page not found”. It moves to /.",
      "/en/about-us will show “page not found”. It moves to /about-us.",
      "/fr/ will show “page not found”. It has no address of its own any more.",
      "/fr/a-propos will show “page not found”. It has no address of its own any more.",
      "/en/blog will show “page not found”. It moves to /blog.",
      "/fr/blog will show “page not found”. It has no address of its own any more.",
    ]);
  });
});
