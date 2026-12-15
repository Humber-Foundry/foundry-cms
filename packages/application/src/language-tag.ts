/**
 * The shape of a language tag that a public form or the newsletter signup
 * may report: a BCP 47-shaped tag such as `en`, `fr` or `fr-CA`, at most 35
 * characters. The route checks that it is a language of the site. This check
 * only refuses a value that cannot be a tag at all (#303).
 */
const languageTagPattern = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;
const languageTagMaximumLength = 35;

export function isLanguageTag(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= languageTagMaximumLength &&
    languageTagPattern.test(value)
  );
}
