import { describe, expect, it } from "vitest";

import { isLanguageTag } from "./language-tag";

describe("isLanguageTag (#303)", () => {
  it("takes a language tag", () => {
    for (const tag of ["en", "fr", "fr-CA", "zh-Hant-TW"]) {
      expect(isLanguageTag(tag), tag).toBe(true);
    }
  });

  it("refuses a value that cannot be a tag", () => {
    for (const value of ["", "f", "fr_CA", "<b>", "fr-", 7, null, undefined, `fr-${"a".repeat(40)}`]) {
      expect(isLanguageTag(value), String(value)).toBe(false);
    }
  });
});
