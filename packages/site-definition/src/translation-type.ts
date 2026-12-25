import type { Translation } from "./index";
import type { TranslatableSiteField } from "./editable-fields";
import { validateRichTextDocument, type RichTextDocument } from "./rich-text";

/**
 * The type check on one translation: its value and its basis have the text
 * type of its field. It throws when they do not.
 *
 * It is in its own file so that the build message can use it (#546).
 * `index.ts` does not export this file, so it is not part of the package API.
 */
export function requireTranslationType(
  field: Pick<TranslatableSiteField, "format">,
  translation: Translation,
): void {
  const texts =
    translation.basis === undefined
      ? [translation.value]
      : [translation.value, translation.basis];
  for (const text of texts) {
    if (field.format === "plainText") {
      if (typeof text !== "string") throw new TypeError("translation_type_invalid");
    } else {
      if (typeof text === "string") throw new TypeError("translation_type_invalid");
      validateRichTextDocument(text as RichTextDocument);
    }
  }
}
