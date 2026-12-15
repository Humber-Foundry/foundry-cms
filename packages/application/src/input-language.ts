import { isLanguageTag, normalizeLanguageTag } from "@humber-foundry/site-definition";

/**
 * A language tag from public input, such as the page language a form sends
 * (#424). It is put in its stored case with `normalizeLanguageTag`, then
 * checked with `isLanguageTag`. It gives the normalized tag, so a stored row
 * holds the stored form. It gives `null` when the value is not a tag in the
 * stored form after normalizing.
 *
 * The public form service and the newsletter signup service call it. Their
 * routes also check that the tag is a language of the site.
 */
export function readInputLanguageTag(value: unknown): string | null {
  const tag = typeof value === "string" ? normalizeLanguageTag(value) : value;
  return isLanguageTag(tag) ? tag : null;
}
