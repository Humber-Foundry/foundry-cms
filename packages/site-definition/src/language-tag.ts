/**
 * The one rule for a language tag in this repository (#424).
 *
 * A stored language tag is a BCP 47 tag in its usual case: a language of two
 * or three lowercase letters, an optional script (`Latn`) and an optional
 * region (`CA` or `419`). Examples: `en`, `fr`, `fr-CA`, `zh-Hant-TW`. A
 * longer language subtag is not accepted, so a tag can never spell a reserved
 * route word such as `blog` or `dash` (ADR-0056).
 *
 * - `languageTagPattern` is the rule. The Site Definition schema
 *   (`$defs.languageTag`) uses it, so the generated validators use it too.
 * - `isLanguageTag` checks a value against the rule. Every check of a stored
 *   tag, and of input after normalizing, calls it.
 * - `normalizeLanguageTag` is the one step for input: it puts each part of a
 *   tag in its stored case. It changes nothing else, so a value that is still
 *   not a stored tag after it is refused by `isLanguageTag`.
 */
export const languageTagPattern =
  "^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$";

const languageTagShape = new RegExp(languageTagPattern, "u");

/** True when `value` is a language tag in the stored form. */
export function isLanguageTag(value: unknown): value is string {
  return typeof value === "string" && languageTagShape.test(value);
}

/**
 * `value` with each part in its stored case: the language part in lower
 * case (`FR` to `fr`), a four-letter script part in title case (`hant` to
 * `Hant`) and a two-letter region part in upper case (`ca` to `CA`). A
 * three-digit region and every other character are not changed.
 *
 * It changes only the ASCII letters `A` to `Z` and `a` to `z`. A non-ASCII
 * letter stays as it is, even one whose case mapping is an ASCII letter, such
 * as U+212A KELVIN SIGN. So `isLanguageTag` still refuses it.
 *
 * It does not trim, remove or add anything, and it refuses nothing. Call
 * `isLanguageTag` on the result.
 */
export function normalizeLanguageTag(value: string): string {
  return value
    .split("-")
    .map((part, index) => {
      if (index === 0) return asciiLowerCase(part);
      if (/^[A-Za-z]{4}$/u.test(part)) {
        return asciiUpperCase(part.slice(0, 1)) + asciiLowerCase(part.slice(1));
      }
      if (/^[A-Za-z]{2}$/u.test(part)) return asciiUpperCase(part);
      return part;
    })
    .join("-");
}

/** `text` with each ASCII capital letter in lower case. */
function asciiLowerCase(text: string): string {
  return text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

/** `text` with each ASCII small letter in upper case. */
function asciiUpperCase(text: string): string {
  return text.replace(/[a-z]/gu, (letter) => letter.toUpperCase());
}
