import {
  defaultLanguageLockedMessage,
  type AddressModeChange,
} from "@humber-foundry/site-definition";

import { languageName } from "./editor-language";
import type { SiteLanguages } from "./site-languages";

/**
 * The words Settings uses for the language settings of a site (#376). The
 * dashboard is English only in v1 (decision 10).
 *
 * This module is browser-safe and does not import `server-only`.
 */

const languageList = new Intl.ListFormat("en", { type: "conjunction" });

/** Which languages the site is in, and which one is the default language. */
export function languagesSentence(languages: SiteLanguages): string {
  const names = languages.available.map(languageName);
  if (names.length === 1) return `This site is in ${names[0]}.`;
  return `This site is in ${languageList.format(names)}. ${languageName(languages.default)} is the default language.`;
}

/** Which addresses visitors use. */
export function addressModeSentence(languages: SiteLanguages): string {
  if (languages.addressMode === "prefixed") {
    const examples = languageList.format(
      languages.available.map((language) => `/${language}/`),
    );
    return `Each page address starts with its language, such as ${examples}. The address / shows a list of the languages.`;
  }
  const others = languages.available.filter(
    (language) => language !== languages.default,
  );
  if (others.length === 0) return "Visitors use the addresses you have today.";
  const otherNames = languageList.format(others.map(languageName));
  return `Visitors use the addresses you have today. They show the ${languageName(languages.default)} pages. The ${otherNames} pages have no address yet. Turn on language addresses to show them.`;
}

/**
 * Why the default language cannot change, or `null` when it can. It cannot
 * change once the site has a translation (decision 15). The sentence is the
 * one the server refuses with.
 */
export function defaultLanguageLock(translationCount: number): string | null {
  return translationCount === 0
    ? null
    : defaultLanguageLockedMessage(translationCount);
}

/**
 * The lines of the address mode confirm: what each of this site's addresses
 * shows after the change, and that blog addresses stay. Redirects are out of
 * scope for v1 (spec #291 section 8), so an old address shows "page not
 * found".
 */
export function addressModeConfirmLines(
  addressMode: SiteLanguages["addressMode"],
  changes: ReadonlyArray<AddressModeChange>,
): string[] {
  const lines: string[] = [];
  for (const { from, to } of changes) {
    // Only turning language addresses on lists `/`, and the home page then
    // moves to its language address.
    if (from === "/" && to !== null) {
      lines.push(
        `/ will show a list of the languages. The home page moves to ${to}.`,
      );
      continue;
    }
    lines.push(
      to === null
        ? `${from} will show “page not found”. It has no address of its own any more.`
        : `${from} will show “page not found”. It moves to ${to}.`,
    );
  }
  if (addressMode === "single") {
    lines.unshift("/ will show the home page instead of the list of languages.");
  }
  lines.push("Blog addresses, such as /blog, do not change.");
  return lines;
}
