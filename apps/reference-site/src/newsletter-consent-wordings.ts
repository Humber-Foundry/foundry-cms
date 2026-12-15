import {
  isSectionShownInLanguage,
  isShownInLanguage,
  pageFieldPath,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { newsletterSignupComponent } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * One consent sentence that one page language shows.
 *
 * - `pageLanguage` is the language of the page that shows the sentence.
 * - `wording` is the sentence, trimmed, exactly as the page shows it.
 * - `wordingLanguage` is the language the sentence is written in. It is the
 *   page language when the block has a translation of its sentence. Else the
 *   page shows the default-language sentence, so it is the default language
 *   (spec #291 section 5.2).
 */
export type NewsletterConsentWording = Readonly<{
  pageLanguage: string;
  wording: string;
  wordingLanguage: string;
}>;

/**
 * Every consent sentence that each language of `definition` shows.
 *
 * A site owner writes the sentence on each newsletter signup block, and can
 * translate it into each site language (spec #291 section 5.7). The sentence
 * a person agreed to is whatever the block said, in the language of the page
 * they were on. The signup route checks the sentence the form reports against
 * this list before it records any consent. So a caller cannot write words of
 * their own into somebody's consent record, and the fingerprint stored with
 * that record always belongs to a sentence this site really showed in that
 * language.
 *
 * It reads the stored translations directly and does not build a language
 * view. It must give the same sentences as `languageView` draws: a page that
 * is not shown in a language, and a section hidden in it, show no sentence; a
 * translation, even a blank one, takes the place of the default sentence.
 * The test compares the two.
 */
export function newsletterConsentWordingsOf(
  definition: SiteDefinition,
): ReadonlyArray<NewsletterConsentWording> {
  const { default: defaultLanguage, available } = definition.site.languages;
  const found = new Map<string, NewsletterConsentWording>();
  for (const pageLanguage of available) {
    for (const page of definition.pages) {
      if (!isShownInLanguage(page, pageLanguage)) continue;
      const translations =
        pageLanguage === defaultLanguage ? undefined : page.translations?.[pageLanguage];
      for (const section of page.sections) {
        if (
          section.type !== "registered" ||
          section.component !== newsletterSignupComponent.type ||
          !isSectionShownInLanguage(section, pageLanguage)
        ) {
          continue;
        }
        const translation =
          translations?.[`${pageFieldPath(page, section.id)}.props.consentNote`];
        const note =
          translation === undefined
            ? (section.props as { consentNote?: unknown }).consentNote
            : translation.value;
        if (typeof note !== "string" || note.trim() === "") continue;
        const wording = note.trim();
        const key = JSON.stringify([pageLanguage, wording]);
        // The same words can be the translation on one block and the
        // default text on another. The owner wrote them as text of the page
        // language, so the page language wins, whatever the block order.
        const wordingLanguage =
          translation !== undefined || found.get(key)?.wordingLanguage === pageLanguage
            ? pageLanguage
            : defaultLanguage;
        found.set(key, { pageLanguage, wording, wordingLanguage });
      }
    }
  }
  return [...found.values()];
}

let installedWordings: ReadonlyArray<NewsletterConsentWording> | undefined;

/**
 * Every consent sentence this site shows, in each of its languages. The
 * installed definition does not change while a Worker runs, so the list is
 * made once, on the first signup.
 */
export function newsletterConsentWordings(): ReadonlyArray<NewsletterConsentWording> {
  installedWordings ??= newsletterConsentWordingsOf(installedSiteDefinition);
  return installedWordings;
}

/**
 * The sentence a person saw, when a page in `pageLanguage` really shows
 * `wording`, with the language the sentence is written in. `null` when that
 * page language shows no such sentence.
 */
export function findNewsletterConsentWording(
  wordings: ReadonlyArray<NewsletterConsentWording>,
  pageLanguage: string,
  wording: string,
): Readonly<{ wording: string; wordingLanguage: string }> | null {
  const trimmed = wording.trim();
  const match = wordings.find(
    (candidate) =>
      candidate.pageLanguage === pageLanguage && candidate.wording === trimmed,
  );
  return match === undefined
    ? null
    : { wording: match.wording, wordingLanguage: match.wordingLanguage };
}
