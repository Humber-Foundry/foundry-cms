import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { langAttribute, languageMarkedText } from "./language-text";

describe("langAttribute", () => {
  it("sets no lang prop when there is no language", () => {
    expect(langAttribute(undefined)).toEqual({});
    expect(Object.keys(langAttribute(undefined))).toEqual([]);
    expect(langAttribute("en")).toEqual({ lang: "en" });
  });
});

describe("languageMarkedText", () => {
  it("returns the text unchanged when there is no language", () => {
    expect(languageMarkedText(undefined, "About")).toBe("About");
  });

  it("puts the text in a span with the language", () => {
    expect(renderToStaticMarkup(languageMarkedText("en", "About"))).toBe('<span lang="en">About</span>');
  });
});
