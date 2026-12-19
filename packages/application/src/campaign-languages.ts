import {
  blogPostPath,
  type BlogPost,
  type RichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  CampaignValidationError,
  type CampaignAuthoringInput,
  type CampaignEditableInput,
  type CampaignEmailStrings,
  type CampaignLanguages,
  type CampaignRevision,
  type CampaignTranslatableField,
  type CampaignTranslation,
  type CampaignTranslations,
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
  const complete: string[] = [];
  const incomplete: string[] = [];
  for (const language of languages.available) {
    if (language === languages.default) continue;
    if (campaignMissingFields(revision, language).length === 0) {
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

/**
 * The fields a language still needs before it is complete: each field that
 * holds text in the default language and has no translation yet. The default
 * language needs none.
 */
export function campaignMissingFields(
  revision: CampaignRevision,
  language: string,
): ReadonlyArray<CampaignTranslatableField> {
  if (language === campaignRevisionLanguages(revision).default) {
    return Object.freeze([]);
  }
  const translations = revision.translations?.[language] ?? {};
  return Object.freeze(
    readerTextFields.filter(
      (field) =>
        hasText(campaignDefaultValue(revision, field)) &&
        !isCampaignTranslationWritten(translations[field]),
    ),
  );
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

/**
 * The languages a revision is written for: the published site's languages,
 * kept to `restrictTo` when it is given. The default language is always kept.
 */
export function campaignLanguagesFromSite(
  siteLanguages: Readonly<{ default: string; available: ReadonlyArray<string> }>,
  restrictTo?: (language: string) => boolean,
): CampaignLanguages {
  return Object.freeze({
    default: siteLanguages.default,
    available: Object.freeze(
      siteLanguages.available.filter(
        (language) =>
          language === siteLanguages.default ||
          restrictTo === undefined ||
          restrictTo(language),
      ),
    ),
  });
}

/** The translations of a revision, kept to the non-default languages given. */
export function campaignTranslationsIn(
  translations: CampaignTranslations | undefined,
  languages: CampaignLanguages,
): CampaignTranslations | undefined {
  if (translations === undefined) return undefined;
  const kept = Object.entries(translations).filter(
    ([language, fields]) =>
      language !== languages.default &&
      languages.available.includes(language) &&
      Object.keys(fields).length > 0,
  );
  return kept.length === 0 ? undefined : Object.freeze(Object.fromEntries(kept));
}

function sameImageAddress(
  left: CampaignAuthoringInput["headerImage"] | undefined,
  right: CampaignAuthoringInput["headerImage"] | undefined,
): boolean {
  return (left?.url ?? null) === (right?.url ?? null);
}

function sameImage(
  left: CampaignAuthoringInput["shareImage"] | undefined,
  right: CampaignAuthoringInput["shareImage"] | undefined,
): boolean {
  return (
    sameImageAddress(left, right) && (left?.alt ?? null) === (right?.alt ?? null)
  );
}

/**
 * The translations of `current` with one language's text written from an
 * edit. `authored` is the validated edit, as that language reads it.
 *
 * The fields every language shares must be as the language reads them now:
 * the header image address, the share image and the call-to-action
 * address. A change to one of them is refused, because it would change the
 * email of every language (`campaign_shared_field_changed`). Each written
 * translation keeps the current default text as its `basis`.
 *
 * `hrefAsSaved` gives the stored call-to-action address as the save will
 * write it. A stored revision can hold an address that starts with `/`,
 * while the edit already holds the full address, so the two are compared
 * as saved.
 */
export function campaignTranslationsWithLanguageEdit(
  current: CampaignRevision,
  language: string,
  authored: CampaignAuthoringInput,
  hrefAsSaved: (href: string) => string = (href) => href,
): CampaignTranslations {
  const view = campaignLanguageView(current, language);
  if (
    !sameImageAddress(authored.headerImage, current.headerImage) ||
    !sameImage(authored.shareImage, current.shareImage) ||
    authored.callToAction.href !== hrefAsSaved(view.callToAction.href)
  ) {
    throw new CampaignValidationError("campaign_shared_field_changed");
  }
  const previous = current.translations?.[language] ?? {};
  const written: Partial<Record<CampaignTranslatableField, CampaignTranslation>> =
    {};
  const write = (
    field: CampaignTranslatableField,
    value: string | RichTextDocument,
  ) => {
    written[field] = Object.freeze({
      value,
      basis: campaignDefaultValue(current, field),
    });
  };
  write("subject", authored.subject);
  write("previewText", authored.previewText);
  if (current.headerImage && (authored.headerImage?.alt ?? "") !== "") {
    write("headerImage.alt", authored.headerImage!.alt);
  }
  write("callToAction.label", authored.callToAction.label);
  if (previous["callToAction.href"] !== undefined) {
    written["callToAction.href"] = previous["callToAction.href"];
  }
  write("emailContent", authored.emailContent);
  return Object.freeze({
    ...(current.translations ?? {}),
    [language]: Object.freeze(written),
  });
}

/**
 * The translations a campaign derived from `post` takes: every translation
 * the post has, in each non-default language of `languages`. Only text the
 * post really has in that language is copied, so a language the post does
 * not fully translate stays incomplete and its readers get the default
 * email. The call-to-action address of a language is the post's address in
 * that language, from the site's own address rule (ADR-0065).
 *
 * Each language's email goes through `validate`, the same check the default
 * text goes through. So a translated body's pictures are made absolute, and
 * a translated subject or preview text has the same length limits. A value
 * the check refuses refuses the whole derive, as it does for the default.
 */
export function derivedCampaignTranslations({
  post,
  site,
  languages,
  defaultInput,
  readMore,
  validate,
}: {
  post: BlogPost;
  site: SiteDefinition;
  languages: CampaignLanguages;
  defaultInput: CampaignAuthoringInput;
  readMore: (language: string) => string;
  validate: (input: CampaignEditableInput) => CampaignEditableInput;
}): CampaignTranslations | undefined {
  const result: Record<
    string,
    Partial<Record<CampaignTranslatableField, CampaignTranslation>>
  > = {};
  for (const language of languages.available) {
    if (language === languages.default) continue;
    const stored = post.translations?.[language] ?? {};
    const text = (property: string): string | undefined => {
      const value = stored[`${post.id}.${property}`]?.value;
      return typeof value === "string" && value.trim() !== ""
        ? value.trim()
        : undefined;
    };
    const fields: Partial<
      Record<CampaignTranslatableField, CampaignTranslation>
    > = {};
    const write = (
      field: CampaignTranslatableField,
      value: string | RichTextDocument | undefined,
    ) => {
      if (value === undefined) return;
      fields[field] = Object.freeze({
        value,
        basis: campaignDefaultValue(defaultInput, field),
      });
    };
    write("subject", text("title"));
    write("previewText", text("excerpt"));
    if (defaultInput.headerImage !== null) {
      write("headerImage.alt", text("mainImage.alt"));
    }
    write("callToAction.label", readMore(language));
    write(
      "callToAction.href",
      blogPostPath(site, language, text("slug") ?? post.slug),
    );
    const body = stored[`${post.id}.body`]?.value;
    if (body !== undefined && typeof body !== "string") {
      // `validate` below checks the body and makes its pictures absolute.
      write("emailContent", body);
    }
    // Check this language's whole email as the default text is checked, and
    // keep the checked value of each field it translates.
    const value = <T>(field: CampaignTranslatableField, fallback: T): T =>
      (fields[field]?.value as T | undefined) ?? fallback;
    const checked = validate({
      subject: value("subject", defaultInput.subject),
      previewText: value("previewText", defaultInput.previewText),
      headerImage:
        defaultInput.headerImage === null
          ? null
          : {
              ...defaultInput.headerImage,
              alt: value("headerImage.alt", defaultInput.headerImage.alt),
            },
      shareImage: defaultInput.shareImage,
      callToAction: {
        label: value("callToAction.label", defaultInput.callToAction.label),
        href: value("callToAction.href", defaultInput.callToAction.href),
      },
      emailContent: value("emailContent", defaultInput.emailContent),
    });
    for (const field of Object.keys(fields) as CampaignTranslatableField[]) {
      write(field, campaignDefaultValue(checked, field));
    }
    result[language] = Object.freeze(fields);
  }
  return campaignTranslationsIn(Object.freeze(result), languages);
}
