import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * The language of the newsletter pages and of the confirmation email.
 *
 * Their addresses name no language, and a signup records no language yet.
 * So they use the default language of the site. Spec #291 section 5.7 moves
 * them to the language of the signup (#303).
 *
 * The installed definition is the one the published site is built from.
 */
export const newsletterLanguage = installedSiteDefinition.site.languages.default;
