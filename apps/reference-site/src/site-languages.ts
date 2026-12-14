import type { SiteDefinition } from "@humber-foundry/site-definition";

/**
 * The site languages and the address mode. See ADR-0053.
 *
 * - `default` is the default language, as a BCP 47 tag.
 * - `available` lists every site language, the default language included.
 * - `addressMode` is `single` (today's addresses) or `prefixed`
 *   (`/<lang>/`, `/<lang>/<slug>`).
 *
 * This module is browser-safe and does not import `server-only`.
 */
export type SiteLanguages = Readonly<{
  default: string;
  available: readonly string[];
  addressMode: "single" | "prefixed";
}>;

/**
 * The language settings of a site with one language. The 1.8.0 projection
 * gives every site stored before 1.8.0 this value (spec #291, section 7).
 *
 * `scripts/verify-prerendered-public-pages.mjs` holds the same value for the
 * build check, because Node runs that script without the TypeScript loader.
 * `scripts/verify-prerendered-public-pages.test.mjs` checks that the two agree.
 */
export const singleLanguageSite: SiteLanguages = Object.freeze({
  default: "en",
  available: Object.freeze(["en"]),
  addressMode: "single",
});

/** The language settings of a site, from `site.languages` (schema 1.8.0). */
export function siteLanguages(definition: SiteDefinition): SiteLanguages {
  return definition.site.languages;
}

/**
 * The site language named by the first segment of an address, or `null`.
 * Only a `prefixed` site has a language in its addresses.
 */
export function addressLanguage(
  languages: SiteLanguages,
  firstSegment: string | undefined,
): string | null {
  if (languages.addressMode !== "prefixed" || firstSegment === undefined) {
    return null;
  }
  return languages.available.includes(firstSegment) ? firstSegment : null;
}

/**
 * The `lang` value of the `<html>` element: the language of the address, or
 * the default language when the address names none.
 */
export function documentLanguage(
  languages: SiteLanguages,
  firstSegment: string | undefined,
): string {
  return addressLanguage(languages, firstSegment) ?? languages.default;
}

/**
 * The first address segments that are a language home page (`/<lang>/`). A
 * `single` site has none.
 */
export function languageHomeSegments(
  languages: SiteLanguages,
): readonly string[] {
  return languages.addressMode === "prefixed" ? languages.available : [];
}

/**
 * The site languages with the default language first, then the others in
 * site order. A link to a page that is not shown in the page language looks
 * for it in this order (ADR-0061).
 */
export function languagesDefaultFirst(languages: SiteLanguages): readonly string[] {
  return [
    languages.default,
    ...languages.available.filter((language) => language !== languages.default),
  ];
}
