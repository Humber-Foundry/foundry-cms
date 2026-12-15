import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * The default language of the site. The newsletter pages and the
 * confirmation email use it when a signup names no language: a signup from
 * before #303, or a page that sent none (spec #291 decision 9).
 *
 * The installed definition is the one the published site is built from.
 */
export const newsletterLanguage = installedSiteDefinition.site.languages.default;

/**
 * The languages of the site. A confirmation link may name one of them for
 * its page (#303).
 */
export const newsletterLanguages: ReadonlyArray<string> =
  installedSiteDefinition.site.languages.available;
