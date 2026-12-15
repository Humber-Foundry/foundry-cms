import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OutOfDateTranslation } from "@humber-foundry/site-definition";

import { notCheckedLabel } from "./translation-check";
import { TranslationFieldMarks } from "./translation-field-mark";

const outOfDateMark = "English changed — check this";

function render(check: OutOfDateTranslation): string {
  return renderToStaticMarkup(
    <TranslationFieldMarks
      path="post_a.title"
      check={check}
      checkOpen={false}
      onToggleCheck={() => undefined}
      outOfDateMark={outOfDateMark}
      missing={false}
      missingLabel="needs French"
      sameLabel="Same in French"
      disabled={false}
      onSame={() => undefined}
    />,
  );
}

/**
 * The page editor's field list and the post composer show the same marks.
 * A translation with no basis was never checked against any default-language
 * text, so its mark says "Not checked yet" and not that the default text
 * changed (#391).
 */
describe("the out-of-date mark of a form field (#391)", () => {
  it("says the default text changed when the translation has a basis", () => {
    const markup = render({ basis: "Old title", current: "Title", value: "Titre" });

    expect(markup).toContain(outOfDateMark);
    expect(markup).not.toContain(notCheckedLabel);
  });

  it("says Not checked yet when the translation has no basis", () => {
    const markup = render({ current: "Title", value: "Titre" });

    expect(markup).toContain(notCheckedLabel);
    expect(markup).not.toContain(outOfDateMark);
    expect(markup).not.toMatch(/up to date/iu);
  });
});
