import {
  homePageSlug,
  isSectionShownInLanguage,
  isShownInLanguage,
  pageFieldPath,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { newsletterSignupComponent } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * The consent sentence that one newsletter signup block shows on one page in
 * one language.
 *
 * - `pageId` and `block` name the page and the block (its section id).
 * - `pageLanguage` is the language of the page.
 * - `addresses` are the paths that draw this page in `pageLanguage`, with no
 *   trailing slash, except the root `/`.
 * - `wording` is the sentence, trimmed, exactly as the block shows it.
 * - `wordingLanguage` is the language the sentence is written in. It is the
 *   page language when this block has a translation of its sentence. Else the
 *   block shows its default-language sentence, so it is the default language
 *   (spec #291 section 5.2). It is this block's own value: another block with
 *   the same words never changes it.
 */
export type NewsletterConsentBlock = Readonly<{
  pageId: string;
  block: string;
  pageLanguage: string;
  addresses: ReadonlyArray<string>;
  wording: string;
  wordingLanguage: string;
}>;

/**
 * Why the signup route refuses a consent sentence. Each value is a fixed
 * code, so it can be logged with no sentence and no address in it.
 *
 * - `page_has_no_signup`: no newsletter block is shown at the reported page.
 * - `language_not_page_language`: the form reports a language that is not
 *   the language of the reported page.
 * - `sentence_not_shown`: no block on that page (or not the reported block)
 *   shows the sentence in that language.
 * - `sentence_language_ambiguous`: a form that names no block reports a
 *   sentence that two blocks on the page show in different languages. The
 *   route cannot tell which language the person saw, so it records nothing.
 */
export type NewsletterConsentRefusal =
  | "page_has_no_signup"
  | "language_not_page_language"
  | "sentence_not_shown"
  | "sentence_language_ambiguous";

export type NewsletterConsentMatch =
  | Readonly<{
      outcome: "shown";
      pageLanguage: string;
      wording: string;
      wordingLanguage: string;
    }>
  | Readonly<{ outcome: "refused"; reason: NewsletterConsentRefusal }>;

/** A path with no trailing slash, except the root. */
function addressKey(path: string): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // A badly encoded path matches no page.
  }
  return decoded.length > 1 && decoded.endsWith("/")
    ? decoded.slice(0, -1)
    : decoded;
}

/**
 * The paths that draw `page` in `language`. They follow the public routes
 * (ADR-0053): `/` and `/<slug>` in the default language; `/<lang>/` and
 * `/<lang>/<slug>` on a `prefixed` site, with the page's slug in that
 * language.
 */
function pageAddresses(
  definition: SiteDefinition,
  page: SitePage,
  language: string,
): ReadonlyArray<string> {
  const { default: defaultLanguage, addressMode } = definition.site.languages;
  const translatedSlug =
    language === defaultLanguage || page.slug === homePageSlug
      ? undefined
      : page.translations?.[language]?.[pageFieldPath(page, "slug")]?.value;
  const slug = typeof translatedSlug === "string" ? translatedSlug : page.slug;
  const addresses: string[] = [];
  if (language === defaultLanguage) {
    addresses.push(slug === homePageSlug ? "/" : `/${slug}`);
  }
  if (addressMode === "prefixed") {
    addresses.push(slug === homePageSlug ? `/${language}` : `/${language}/${slug}`);
  }
  return addresses;
}

/**
 * Every newsletter signup block of `definition`, once for each language that
 * shows it, with the consent sentence it shows there.
 *
 * A site owner writes the sentence on each newsletter signup block, and can
 * translate it into each site language (spec #291 section 5.7). The sentence
 * a person agreed to is whatever that block said, on the page they were on, in
 * the language of that page. The signup route checks the sentence the form
 * reports against this list before it records any consent. So a caller cannot
 * write words of their own into somebody's consent record, or claim a sentence
 * that another page or another block showed.
 *
 * It reads the stored translations directly and does not build a language
 * view. It must give the same sentences as `languageView` draws: a page that
 * is not shown in a language, and a section hidden in it, show no sentence; a
 * translation, even a blank one, takes the place of the default sentence.
 * The test compares the two.
 */
export function newsletterConsentBlocksOf(
  definition: SiteDefinition,
): ReadonlyArray<NewsletterConsentBlock> {
  const { default: defaultLanguage, available } = definition.site.languages;
  const blocks: NewsletterConsentBlock[] = [];
  for (const pageLanguage of available) {
    for (const page of definition.pages) {
      if (!isShownInLanguage(page, pageLanguage)) continue;
      const translations =
        pageLanguage === defaultLanguage ? undefined : page.translations?.[pageLanguage];
      let addresses: ReadonlyArray<string> | undefined;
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
        addresses ??= pageAddresses(definition, page, pageLanguage);
        blocks.push({
          pageId: page.id,
          block: section.id,
          pageLanguage,
          addresses,
          wording: note.trim(),
          wordingLanguage: translation === undefined ? defaultLanguage : pageLanguage,
        });
      }
    }
  }
  return blocks;
}

let installedBlocks: ReadonlyArray<NewsletterConsentBlock> | undefined;

/**
 * Every newsletter signup block this site shows, in each of its languages.
 * The installed definition does not change while a Worker runs, so the list
 * is made once, on the first signup.
 */
export function newsletterConsentBlocks(): ReadonlyArray<NewsletterConsentBlock> {
  installedBlocks ??= newsletterConsentBlocksOf(installedSiteDefinition);
  return installedBlocks;
}

/**
 * The sentence a person saw, checked against the page the form reports.
 *
 * - `path` is the path of the reported page. It decides the page and its
 *   language.
 * - `language`, when the form sends it, must be that page language.
 * - `block`, when the form sends it, must be a newsletter block on that page
 *   that shows the sentence.
 * - With no `block`, every block on the page that shows the sentence must
 *   show it in the same language. Else the language the person saw is not
 *   known, and the sentence is refused.
 */
export function matchNewsletterConsent(
  blocks: ReadonlyArray<NewsletterConsentBlock>,
  reported: Readonly<{
    path: string;
    language?: string;
    block?: string;
    wording: string;
  }>,
): NewsletterConsentMatch {
  const path = addressKey(reported.path);
  const onPage = blocks.filter((candidate) => candidate.addresses.includes(path));
  const first = onPage[0];
  if (first === undefined) {
    return { outcome: "refused", reason: "page_has_no_signup" };
  }
  if (reported.language !== undefined && reported.language !== first.pageLanguage) {
    return { outcome: "refused", reason: "language_not_page_language" };
  }
  const wording = reported.wording.trim();
  const showing = onPage.filter(
    (candidate) =>
      candidate.wording === wording &&
      (reported.block === undefined || candidate.block === reported.block),
  );
  const shown = showing[0];
  if (shown === undefined) {
    return { outcome: "refused", reason: "sentence_not_shown" };
  }
  if (showing.some((candidate) => candidate.wordingLanguage !== shown.wordingLanguage)) {
    return { outcome: "refused", reason: "sentence_language_ambiguous" };
  }
  return {
    outcome: "shown",
    pageLanguage: shown.pageLanguage,
    wording: shown.wording,
    wordingLanguage: shown.wordingLanguage,
  };
}
