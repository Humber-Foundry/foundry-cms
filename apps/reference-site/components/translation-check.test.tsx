import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createRichTextDocumentFromPlainText } from "@humber-foundry/site-definition";

import {
  notCheckedLabel,
  outOfDateLabel,
  TranslationCheck,
  translationCheckLabel,
} from "./translation-check";

/**
 * Codex round 1 on #300, finding 5: the old and the new default-language text
 * carry the default language's tag, so a screen reader reads them in that
 * language. The labels stay in English, the dashboard's language.
 */
function render(defaultLanguage: string, rich = false): string {
  return renderToStaticMarkup(
    <TranslationCheck
      check={
        rich
          ? {
              basis: createRichTextDocumentFromPlainText("Écrivez-nous."),
              current: createRichTextDocumentFromPlainText("Écrivez-nous aujourd'hui."),
              value: createRichTextDocumentFromPlainText("Write to us."),
            }
          : { basis: "Ancien titre", current: "Nouveau titre", value: "Title" }
      }
      defaultLanguage={defaultLanguage}
      disabled={false}
      onStillCorrect={() => undefined}
    />,
  );
}

/** Each element with `className`, as its opening tag. */
function openingTags(markup: string, className: string): string[] {
  return markup.match(new RegExp(`<[a-z]+ class="${className}(?: [^"]*)?"[^>]*>`, "gu")) ?? [];
}

describe("the old and the new default-language text of a check", () => {
  it("carry the default language's tag when the default language is French", () => {
    const markup = render("fr");
    const texts = openingTags(markup, "translation-check-text");

    expect(texts).toHaveLength(2);
    expect(texts.every((tag) => tag.includes('lang="fr"'))).toBe(true);
    expect(markup).toContain('<p class="translation-check-label">Old French</p>');
    expect(markup).toContain('<p class="translation-check-label">New French</p>');
  });

  it("carry the tag on rich text too", () => {
    const texts = openingTags(render("fr", true), "translation-check-text translation-check-rich");

    expect(texts).toHaveLength(2);
    expect(texts.every((tag) => tag.includes('lang="fr"'))).toBe(true);
  });
});

/**
 * #391: a translation with no basis was not checked against any
 * default-language text. The editor says "Not checked yet" and never shows
 * it as up to date.
 */
describe("a translation with no basis", () => {
  const markup = renderToStaticMarkup(
    <TranslationCheck
      check={{ current: "New title", value: "Titre" }}
      defaultLanguage="en"
      disabled={false}
      onStillCorrect={() => undefined}
    />,
  );

  it("shows \"Not checked yet\" in place of the old text", () => {
    expect(markup).toContain('<p class="translation-check-label">Old English</p>');
    expect(markup).toContain('<p class="translation-check-text">Not checked yet</p>');
    expect(markup).toContain("New title");
  });

  it("has a mark that says \"Not checked yet\"", () => {
    expect(translationCheckLabel("English", {})).toBe(notCheckedLabel);
    expect(notCheckedLabel).toBe("Not checked yet — check this");
    expect(translationCheckLabel("English", { basis: "Old title" })).toBe(
      outOfDateLabel("English"),
    );
  });

  it("is never called up to date", () => {
    expect(markup.toLowerCase()).not.toContain("up to date");
    expect(notCheckedLabel.toLowerCase()).not.toContain("up to date");
  });
});
