import { homePageSlug, type SiteDefinition } from "@humber-foundry/site-definition";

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
 * What the public page routes serve at an address, from its path segments
 * (ADR-0053, ADR-0061). The routes `app/(home)`, `app/[slug]` and
 * `app/[slug]/[page]` read an address with this function, and so does the
 * newsletter signup route when it checks the page a form reports (#303). So
 * the two cannot disagree on which page an address shows.
 *
 * - `chooser`: `/` on a `prefixed` site, the language chooser. It is not a
 *   page.
 * - `page`: the page with `slug` in `language` (the home page when `slug` is
 *   empty). `prefixed` says the address starts with the language.
 *   On a `single` site: `/` and `/<slug>`, in the default language.
 *   On a `prefixed` site: `/<lang>/` and `/<lang>/<slug>`, in each language.
 * - `null`: no page route serves the address.
 *
 * The page must still exist in that language; the routes look it up.
 */
export type PublicPageAddress =
  | Readonly<{ kind: "chooser" }>
  | Readonly<{ kind: "page"; language: string; slug: string; prefixed: boolean }>;

export function publicPageAddress(
  languages: SiteLanguages,
  segments: readonly string[],
): PublicPageAddress | null {
  const [first, second] = segments;
  if (first === undefined) {
    return languages.addressMode === "prefixed"
      ? { kind: "chooser" }
      : { kind: "page", language: languages.default, slug: homePageSlug, prefixed: false };
  }
  const language = addressLanguage(languages, first);
  if (second === undefined) {
    if (language !== null) {
      return { kind: "page", language, slug: homePageSlug, prefixed: true };
    }
    return languages.addressMode === "single"
      ? { kind: "page", language: languages.default, slug: first, prefixed: false }
      : null;
  }
  if (segments.length === 2 && language !== null && second !== homePageSlug) {
    return { kind: "page", language, slug: second, prefixed: true };
  }
  return null;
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
