import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { editorPageHref } from "@/src/editor-page-selection";

import { TranslationWarning, translationWarningLine } from "./translation-warning";

const pageHref = (pageId: string, language: string) =>
  editorPageHref("/dash/pages", pageId, language);

const work = [
  { pageId: "page_home", title: "Home", path: "/", language: "fr", missing: 3, outOfDate: 0 },
  { pageId: "page_about", title: "About us", path: "/about", language: "fr", missing: 0, outOfDate: 2 },
  { pageId: "page_about", title: "About us", path: "/about", language: "de", missing: 1, outOfDate: 0 },
];

describe("translation warning (#301)", () => {
  it("writes one short line per language with its count of pages", () => {
    expect(translationWarningLine("fr", 2)).toBe("French: 2 pages need updating");
    expect(translationWarningLine("de", 1)).toBe("German: 1 page needs updating");

    const markup = renderToStaticMarkup(
      <TranslationWarning work={work} pageHref={pageHref} />,
    );
    expect(markup).toContain("<li>French: 2 pages need updating</li>");
    expect(markup).toContain("<li>German: 1 page needs updating</li>");
  });

  it("keeps the list of pages in a closed disclosure", () => {
    const markup = renderToStaticMarkup(
      <TranslationWarning work={work} pageHref={pageHref} />,
    );
    expect(markup).toContain('<details class="translation-warning-pages"><summary>');
    expect(markup).not.toContain("<details open");
  });

  it("links each page to the page editor in that language", () => {
    const markup = renderToStaticMarkup(
      <TranslationWarning work={work} pageHref={pageHref} />,
    );
    expect(markup).toContain(
      '<a href="/dash/pages?page=page_about&amp;lang=fr">About us (French) — 2 texts to check</a>',
    );
    expect(markup).toContain(
      '<a href="/dash/pages?page=page_home&amp;lang=fr">Home (French) — 3 texts to write</a>',
    );
  });

  it("draws nothing when no page needs a text", () => {
    expect(
      renderToStaticMarkup(<TranslationWarning work={[]} pageHref={pageHref} />),
    ).toBe("");
  });
});
