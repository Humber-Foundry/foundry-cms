import type { RichTextDocument } from "@humber-foundry/site-definition";

import type {
  CampaignAuthoringInput,
  CampaignEmailStrings,
  CampaignLanguages,
  CampaignRevision,
  CampaignTranslatableField,
  CampaignTranslation,
} from "./campaign-types";

/**
 * Campaigns per language (spec #291 section 5.6, decision 9, ADR-0071).
 *
 * The default language keeps its text in the ordinary campaign fields. Each
 * other language keeps its text in `revision.translations`, keyed by
 * language, then by field. The language view puts one language's text into
 * the fields, so the renderer reads an ordinary one-language campaign.
 */

/** The language of a revision written before #304. */
export const campaignLegacyLanguage = "en";

/** The footer words of a revision that stored none (written before #304). */
export const campaignLegacyEmailStrings: CampaignEmailStrings = Object.freeze({
  unsubscribe: "Unsubscribe",
});

/** Every campaign field that has a value per language. */
export const campaignTranslatableFields: ReadonlyArray<CampaignTranslatableField> =
  Object.freeze([
    "subject",
    "previewText",
    "headerImage.alt",
    "callToAction.label",
    "callToAction.href",
    "emailContent",
  ]);

/** The fields a reader reads, which a complete language must translate. */
const readerTextFields: ReadonlyArray<CampaignTranslatableField> = [
  "subject",
  "previewText",
  "headerImage.alt",
  "callToAction.label",
  "emailContent",
];

/** The languages of a revision. A revision from before #304 has `en` only. */
export function campaignRevisionLanguages(
  revision: Pick<CampaignRevision, "languages">,
): CampaignLanguages {
  return (
    revision.languages ??
    Object.freeze({
      default: campaignLegacyLanguage,
      available: Object.freeze([campaignLegacyLanguage]),
    })
  );
}

/** The footer words of a revision in one language. */
export function campaignEmailStringsIn(
  revision: Pick<CampaignRevision, "emailStrings">,
  language: string,
): CampaignEmailStrings {
  return revision.emailStrings?.[language] ?? campaignLegacyEmailStrings;
}

/** The default-language value of one translatable field. */
export function campaignDefaultValue(
  input: Pick<
    CampaignAuthoringInput,
    "subject" | "previewText" | "headerImage" | "callToAction" | "emailContent"
  >,
  field: CampaignTranslatableField,
): string | RichTextDocument {
  switch (field) {
    case "subject":
      return input.subject;
    case "previewText":
      return input.previewText;
    case "headerImage.alt":
      return input.headerImage?.alt ?? "";
    case "callToAction.label":
      return input.callToAction.label;
    case "callToAction.href":
      return input.callToAction.href;
    case "emailContent":
      return input.emailContent;
  }
}

function hasText(value: string | RichTextDocument | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  return value.children.length > 0;
}

/** Whether a translation holds text. A blank one is not written. */
export function isCampaignTranslationWritten(
  translation: CampaignTranslation | undefined,
): boolean {
  return hasText(translation?.value);
}

/**
 * Which non-default languages of a revision are complete.
 *
 * A language is complete when every field that holds text in the default
 * language is translated: the subject, the preview text, the header image
 * description, the call-to-action label and the email body, whichever the
 * default text has. An incomplete language gets no email of its own; its
 * readers get the default-language email. There is never a mixed email.
 */
export function campaignLanguageCompleteness(
  revision: CampaignRevision,
): Readonly<{
  complete: ReadonlyArray<string>;
  incomplete: ReadonlyArray<string>;
}> {
  const languages = campaignRevisionLanguages(revision);
  const needed = readerTextFields.filter((field) =>
    hasText(campaignDefaultValue(revision, field)),
  );
  const complete: string[] = [];
  const incomplete: string[] = [];
  for (const language of languages.available) {
    if (language === languages.default) continue;
    const translations = revision.translations?.[language] ?? {};
    if (
      needed.every((field) => isCampaignTranslationWritten(translations[field]))
    ) {
      complete.push(language);
    } else {
      incomplete.push(language);
    }
  }
  return Object.freeze({
    complete: Object.freeze(complete),
    incomplete: Object.freeze(incomplete),
  });
}

function translatedText(
  revision: CampaignRevision,
  language: string,
  field: CampaignTranslatableField,
): string | undefined {
  const translation = revision.translations?.[language]?.[field];
  return isCampaignTranslationWritten(translation) &&
    typeof translation!.value === "string"
    ? translation!.value
    : undefined;
}

/**
 * The revision as one language reads it: each written translation in its
 * field, and the default text where there is none. The default language is
 * the revision itself. Only the renderer and the MCP read call this; the
 * renderer calls it only for a complete language, so an email never mixes
 * languages.
 */
export function campaignLanguageView(
  revision: CampaignRevision,
  language: string,
): CampaignRevision {
  if (language === campaignRevisionLanguages(revision).default) {
    return revision;
  }
  const body = revision.translations?.[language]?.emailContent;
  const headerAlt = translatedText(revision, language, "headerImage.alt");
  return Object.freeze({
    ...revision,
    subject: translatedText(revision, language, "subject") ?? revision.subject,
    previewText:
      translatedText(revision, language, "previewText") ??
      revision.previewText,
    headerImage:
      revision.headerImage === null || revision.headerImage === undefined
        ? (revision.headerImage ?? null)
        : Object.freeze({
            url: revision.headerImage.url,
            alt: headerAlt ?? revision.headerImage.alt,
          }),
    callToAction: Object.freeze({
      label:
        translatedText(revision, language, "callToAction.label") ??
        revision.callToAction.label,
      href:
        translatedText(revision, language, "callToAction.href") ??
        revision.callToAction.href,
    }),
    emailContent:
      isCampaignTranslationWritten(body) && typeof body!.value !== "string"
        ? body!.value
        : revision.emailContent,
  });
}

/**
 * The language of the email one recipient gets: their own language when the
 * campaign has an email in it, else the default language. A subscriber with
 * no language gets the default language (decision 9).
 */
export function recipientCampaignLanguage(
  preferredLanguage: string | null | undefined,
  defaultLanguage: string,
  renderedLanguages: ReadonlyArray<string>,
): string {
  return typeof preferredLanguage === "string" &&
    renderedLanguages.includes(preferredLanguage)
    ? preferredLanguage
    : defaultLanguage;
}
