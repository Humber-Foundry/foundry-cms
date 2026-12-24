import type { PageComponentValidation } from "@humber-foundry/site-definition";

import { canvasCannotStoreTextMessage } from "./refused-text-messages";

/**
 * Why the canvas does not take a text, as a sentence the Owner reads, or
 * `null` when the check accepts it (#488).
 *
 * The canvas checks the whole section with the section's `validate`.
 * `errorKey` is the key that check gives for the edited text, such as
 * `section_hero.title` or `section_story.props.title`. When the check
 * refuses the section but not for this text, the stored section is already
 * wrong elsewhere, and the canvas sentence says that the text cannot be
 * stored here.
 *
 * A side-panel field of a section uses the same check (#506). It gives
 * `fallback`, the page field's sentence for that case.
 */
export function canvasTextRefusal(
  validation: PageComponentValidation,
  errorKey: string,
  fallback: string = canvasCannotStoreTextMessage,
): string | null {
  if (validation.ok) return null;
  return validation.errors[errorKey] ?? fallback;
}
