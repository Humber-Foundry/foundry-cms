import {
  SAFE_RICH_TEXT_LINK_PATTERN,
  absoluteSiteUrl,
  campaignShareImageUrlPattern,
  mediaAssetIdFromPublishedPath,
  publishedMediaPath,
  seoShareImageUrlMaxLength,
  validateRichTextDocument,
  visitRichTextBlock,
  type RichTextBlock,
  type RichTextDocument,
  type RichTextLinkMark,
  type RichTextParagraph,
  type RichTextText,
} from "@humber-foundry/site-definition";

import { lengthDelimitedText, sha256Text } from "./deterministic-hash";
import {
  CampaignValidationError,
  isCampaignValidationError,
  campaignAudienceDefinition,
  type CampaignAuthoringInput,
  type CampaignChannelConfiguration,
  type CampaignEditableInput,
  type CampaignArtifact,
  type CampaignRevision,
  type RenderedCampaign,
  type RenderedCampaignLanguage,
} from "./campaign-types";
import {
  campaignEmailStringsIn,
  campaignLanguageCompleteness,
  campaignLanguageView,
  campaignRevisionLanguages,
} from "./campaign-languages";

function requireText(value: unknown, maximum: number): string {
  if (typeof value !== "string") throw new CampaignValidationError();
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum) {
    throw new CampaignValidationError();
  }
  return normalized;
}

const safeLink = new RegExp(SAFE_RICH_TEXT_LINK_PATTERN, "u");

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.freeze(value);
}

export function validateCampaignChannelConfiguration(
  input: CampaignChannelConfiguration,
): CampaignChannelConfiguration {
  const senderIdentityId = requireText(input.senderIdentityId, 200);
  const complianceFooter = Object.freeze({
    version: requireText(input.complianceFooter.version, 200),
    content: requireText(input.complianceFooter.content, 2_000),
    unsubscribePlaceholder: requireText(
      input.complianceFooter.unsubscribePlaceholder,
      2_000,
    ),
  });
  if (!safeLink.test(complianceFooter.unsubscribePlaceholder)) {
    throw new CampaignValidationError(
      "campaign_unsubscribe_placeholder_invalid",
    );
  }
  if (
    input.audienceDefinition.id !== campaignAudienceDefinition.id ||
    input.audienceDefinition.version !== campaignAudienceDefinition.version
  ) {
    throw new CampaignValidationError("campaign_audience_definition_invalid");
  }
  return Object.freeze({
    senderIdentityId,
    complianceFooter,
    audienceDefinition: campaignAudienceDefinition,
  });
}

const campaignImagePattern = new RegExp(campaignShareImageUrlPattern, "u");

/**
 * Make one campaign image address absolute, or return null if it cannot be sent.
 *
 * An email is read outside the site, so every image in it must be an absolute
 * `https://` address; a path such as `/api/media/asset_hero` would resolve
 * against the reader's mail host and break. There are exactly two accepted
 * forms, matching ADR-0014: a `/api/media/<assetId>` reference the shared picker
 * stores, made absolute against the site's canonical origin so one picker fills
 * the campaign the same way it fills a page or a post; and an absolute `https://`
 * address, kept as written. Any other value — a bare path, an `http` address, a
 * media reference with no canonical origin to resolve it against, or one too
 * long — is refused, because it cannot be sent.
 */
function absoluteCampaignImageAddress(
  url: string,
  siteCanonicalOrigin: string,
): string | null {
  const assetId = mediaAssetIdFromPublishedPath(url);
  const absolute =
    assetId === null
      ? url
      : absoluteSiteUrl(siteCanonicalOrigin, publishedMediaPath(assetId));
  if (
    absolute === null ||
    !campaignImagePattern.test(absolute) ||
    absolute.length > seoShareImageUrlMaxLength
  ) {
    return null;
  }
  return absolute;
}

/**
 * Validate one campaign header or share image. Both carry the address-and-alt
 * shape a page and a post use; the address is made absolute here.
 */
function validateCampaignImage(
  value: CampaignEditableInput["shareImage"],
  siteCanonicalOrigin: string,
): CampaignEditableInput["shareImage"] {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "object" || typeof value.url !== "string") {
    throw new CampaignValidationError("campaign_image_invalid");
  }
  const trimmed = value.url.trim();
  if (trimmed === "") {
    return null;
  }
  const url = absoluteCampaignImageAddress(trimmed, siteCanonicalOrigin);
  if (url === null) {
    throw new CampaignValidationError("campaign_image_invalid");
  }
  const alt = typeof value.alt === "string" ? value.alt.trim() : "";
  if (alt.length > 300) {
    throw new CampaignValidationError("campaign_image_invalid");
  }
  return Object.freeze({ url, alt });
}

/** The longest call-to-action address a campaign accepts. */
const callToActionHrefMaxLength = 2_000;

/** The longest body link the rich-text validator accepts. */
const bodyLinkMaxLength = 2_048;

/**
 * A link that starts with `/` is a path on the site. An email opens outside
 * the site, so such a link cannot open in an email.
 */
function isSitePathLink(href: string): boolean {
  return href.startsWith("/");
}

/**
 * Make a link that starts with `/` absolute with `absoluteSiteUrl`, the helper
 * that makes a gallery picture absolute. An `https`, `mailto` or `#` link is
 * kept as written. Without the site's address, a link that starts with `/` is
 * refused (`campaign_link_needs_site_address`), because a bare path must never
 * be written into an email. A full address that is too long is refused too.
 */
function absoluteCampaignLink(
  href: string,
  siteCanonicalOrigin: string,
  maximum: number,
): string {
  if (!isSitePathLink(href)) {
    return href;
  }
  const absolute = absoluteSiteUrl(siteCanonicalOrigin, href as `/${string}`);
  if (absolute === null) {
    throw new CampaignValidationError("campaign_link_needs_site_address");
  }
  if (absolute.length > maximum || !safeLink.test(absolute)) {
    throw new CampaignValidationError();
  }
  return absolute;
}

/**
 * Give every body link and every body picture of a document to `change`, and
 * return the document with the values it gives back. Every function that reads
 * or changes body links uses it. It covers each block that holds links:
 * paragraph, heading, blockquote and both lists.
 */
function mapEmailContentAddresses(
  document: RichTextDocument,
  change: Readonly<{
    link: (href: string) => string;
    image: (src: string) => string;
  }>,
): RichTextDocument {
  const texts = (children: ReadonlyArray<RichTextText>): RichTextText[] =>
    children.map((text) => ({
      ...text,
      marks: text.marks.map((mark) =>
        typeof mark === "object" && mark.type === "link"
          ? { ...mark, href: change.link(mark.href) }
          : mark,
      ),
    }));
  const paragraph = (block: RichTextParagraph): RichTextParagraph => ({
    ...block,
    children: texts(block.children),
  });
  const list = <
    List extends Extract<RichTextBlock, { type: "bulletList" | "orderedList" }>,
  >(
    block: List,
  ): List => ({
    ...block,
    children: block.children.map((item) => ({
      ...item,
      children: item.children.map(paragraph),
    })),
  });
  const children = document.children.map((block) =>
    visitRichTextBlock<RichTextBlock>(block, {
      paragraph,
      heading: (heading) => ({ ...heading, children: texts(heading.children) }),
      blockquote: (quote) => ({
        ...quote,
        children: quote.children.map(paragraph),
      }),
      bulletList: list,
      orderedList: list,
      image: (image) => ({ ...image, src: change.image(image.src) }),
    }),
  );
  return { ...document, children };
}

/**
 * Make every inline body image and every body link absolute, refusing any
 * that cannot be sent. The rich-text validator has already accepted each image
 * `src` and each link `href`. An image follows the same two-form rule as the
 * header and share images: a `/api/media/<assetId>` reference is made absolute
 * and any other path is refused. A link that starts with `/` is made absolute
 * (see `absoluteCampaignLink`).
 */
function absoluteEmailContent(
  document: RichTextDocument,
  siteCanonicalOrigin: string,
): RichTextDocument {
  return mapEmailContentAddresses(document, {
    link: (href) =>
      absoluteCampaignLink(href, siteCanonicalOrigin, bodyLinkMaxLength),
    image: (src) => {
      const absolute = absoluteCampaignImageAddress(src, siteCanonicalOrigin);
      if (absolute === null) {
        throw new CampaignValidationError("campaign_image_invalid");
      }
      return absolute;
    },
  });
}

type CampaignRevisionLinks = Pick<
  CampaignRevision,
  "callToAction" | "emailContent" | "translations"
>;

/**
 * Give every link of a stored revision to `change`: the call-to-action
 * address and the body links, in the default text and in each language.
 * Pictures are left as they are.
 */
function mapCampaignRevisionLinks<Revision extends CampaignRevisionLinks>(
  revision: Revision,
  change: (href: string, maximum: number) => string,
): Revision {
  const body = (document: RichTextDocument) =>
    mapEmailContentAddresses(document, {
      link: (href) => change(href, bodyLinkMaxLength),
      image: (src) => src,
    });
  const translations =
    revision.translations === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(revision.translations).map(([language, fields]) => {
            const href = fields["callToAction.href"];
            const content = fields.emailContent;
            return [
              language,
              {
                ...fields,
                ...(href === undefined || typeof href.value !== "string"
                  ? {}
                  : {
                      "callToAction.href": {
                        ...href,
                        value: change(href.value, callToActionHrefMaxLength),
                      },
                    }),
                ...(content === undefined || typeof content.value === "string"
                  ? {}
                  : { emailContent: { ...content, value: body(content.value) } }),
              },
            ];
          }),
        );
  return {
    ...revision,
    callToAction: {
      ...revision.callToAction,
      href: change(revision.callToAction.href, callToActionHrefMaxLength),
    },
    emailContent: body(revision.emailContent),
    ...(translations === undefined ? {} : { translations }),
  };
}

/** The reason code when a stored revision holds a link that cannot open. */
export const campaignLinkCannotOpenReason = "campaign_link_cannot_open";

/**
 * What the Owner reads when a stored revision holds a link that cannot open
 * in an email. The dashboard, MCP and the bulk send status all show these
 * words.
 */
export const campaignLinkCannotOpenSentence =
  "This campaign has a link that cannot open in an email. Open the campaign and save it, then send again.";

/**
 * True when a stored revision still holds a link that starts with `/`, in
 * the call to action or the body, in any language. A revision saved before
 * #304 can hold one. It cannot open in an email, so a test send, an approval,
 * a schedule and the bulk send refuse it (`campaign_link_cannot_open`) until
 * the campaign is saved again (ADR-0071).
 */
export function campaignRevisionHasLinkThatCannotOpen(
  revision: CampaignRevisionLinks,
): boolean {
  let found = false;
  mapCampaignRevisionLinks(revision, (href) => {
    if (isSitePathLink(href)) found = true;
    return href;
  });
  return found;
}

/**
 * The call-to-action address as a save writes it: a link that starts with `/`
 * made absolute, any other link as written. Without the site's address a link
 * that starts with `/` is refused (`campaign_link_needs_site_address`).
 */
export function campaignCallToActionHrefAsSaved(
  href: string,
  siteCanonicalOrigin: string,
): string {
  return absoluteCampaignLink(
    href,
    siteCanonicalOrigin,
    callToActionHrefMaxLength,
  );
}

/**
 * The text a save keeps, with every link that starts with `/` made absolute,
 * in the default text and in each language. A save calls it once, on the
 * text it writes, so that saving a campaign fixes a link that cannot open.
 * Other values are not changed.
 *
 * A translation's `basis` is the default text it was translated from. Its
 * links are made absolute the same way when the site has an address, so the
 * basis still matches the default text. Without the address a basis is kept
 * as it is: it is never sent, so it cannot refuse a save.
 */
export function campaignRevisionWithAbsoluteLinks<
  Revision extends CampaignRevisionLinks,
>(revision: Revision, siteCanonicalOrigin: string): Revision {
  if (!campaignRevisionHasLinkThatCannotOpen(revision)) {
    return revision;
  }
  const linked = mapCampaignRevisionLinks(revision, (href, maximum) =>
    absoluteCampaignLink(href, siteCanonicalOrigin, maximum),
  );
  return linked.translations === undefined
    ? linked
    : {
        ...linked,
        translations: basisWithAbsoluteLinks(
          linked.translations,
          siteCanonicalOrigin,
        ),
      };
}

/** Each translation's basis with its `/` links made absolute when possible. */
function basisWithAbsoluteLinks(
  translations: NonNullable<CampaignRevision["translations"]>,
  siteCanonicalOrigin: string,
): NonNullable<CampaignRevision["translations"]> {
  const link = (href: string) =>
    isSitePathLink(href)
      ? (absoluteSiteUrl(siteCanonicalOrigin, href as `/${string}`) ?? href)
      : href;
  return Object.fromEntries(
    Object.entries(translations).map(([language, fields]) => {
      const href = fields["callToAction.href"];
      const content = fields.emailContent;
      return [
        language,
        {
          ...fields,
          ...(typeof href?.basis !== "string"
            ? {}
            : { "callToAction.href": { ...href, basis: link(href.basis) } }),
          ...(content?.basis === undefined || typeof content.basis === "string"
            ? {}
            : {
                emailContent: {
                  ...content,
                  basis: mapEmailContentAddresses(content.basis, {
                    link,
                    image: (src) => src,
                  }),
                },
              }),
        },
      ];
    }),
  );
}

/**
 * Carry a post's share image onto a campaign derived from that post.
 *
 * A post may name its share image by a path on the site. An email cannot
 * resolve a path, so the site's own address makes it absolute here. Without
 * that address the image is dropped, because a path in an email is a broken
 * picture in every inbox.
 */
export function campaignShareImageFromPost(
  postShareImage: CampaignEditableInput["shareImage"],
  siteCanonicalOrigin: string,
): CampaignEditableInput["shareImage"] {
  if (postShareImage === null) {
    return null;
  }
  const url = postShareImage.url.trim();
  if (url.startsWith("https://")) {
    return { url, alt: postShareImage.alt };
  }
  if (!url.startsWith("/")) {
    return null;
  }
  const absolute = absoluteSiteUrl(siteCanonicalOrigin, url as `/${string}`);
  return absolute === null ? null : { url: absolute, alt: postShareImage.alt };
}

export function validateCampaignInput(
  input: CampaignEditableInput,
  channelConfiguration: CampaignChannelConfiguration,
  siteCanonicalOrigin = "",
): CampaignAuthoringInput {
  try {
    if (typeof input.callToAction !== "object" || input.callToAction === null) {
      throw new CampaignValidationError();
    }
    const subject = requireText(input.subject, 200);
    const previewText = requireText(input.previewText, 1_000);
    const headerImage = validateCampaignImage(
      input.headerImage,
      siteCanonicalOrigin,
    );
    const shareImage = validateCampaignImage(
      input.shareImage,
      siteCanonicalOrigin,
    );
    const href = requireText(
      input.callToAction.href,
      callToActionHrefMaxLength,
    );
    if (!safeLink.test(href)) {
      throw new CampaignValidationError();
    }
    const callToAction = Object.freeze({
      label: requireText(input.callToAction.label, 200),
      href: absoluteCampaignLink(
        href,
        siteCanonicalOrigin,
        callToActionHrefMaxLength,
      ),
    });
    const emailContent = deepFreeze(
      absoluteEmailContent(
        validateRichTextDocument(structuredClone(input.emailContent)),
        siteCanonicalOrigin,
      ),
    );
    return Object.freeze({
      subject,
      previewText,
      headerImage,
      shareImage,
      callToAction,
      emailContent,
      ...channelConfiguration,
    });
  } catch (error) {
    if (isCampaignValidationError(error)) throw error;
    throw new CampaignValidationError();
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderTextNode(node: RichTextText): string {
  let rendered = escapeHtml(node.text);
  if (node.marks.includes("bold")) rendered = `<strong>${rendered}</strong>`;
  if (node.marks.includes("italic")) rendered = `<em>${rendered}</em>`;
  const link = node.marks.find(
    (mark): mark is RichTextLinkMark =>
      typeof mark === "object" && mark.type === "link",
  );
  return link === undefined
    ? rendered
    : `<a href="${escapeHtml(link.href)}">${rendered}</a>`;
}

const renderInline = (children: RichTextParagraph["children"]) =>
  children.map(renderTextNode).join("");
const renderListItemInline = (
  item: Readonly<{ children: ReadonlyArray<RichTextParagraph> }>,
) => renderInline(item.children[0]!.children);

function renderRichTextHtml(document: RichTextDocument): string {
  return document.children
    .map((block) =>
      visitRichTextBlock(block, {
        paragraph: (paragraph) => `<p>${renderInline(paragraph.children)}</p>`,
        heading: (heading) =>
          `<h${heading.level}>${renderInline(heading.children)}</h${heading.level}>`,
        blockquote: (blockquote) =>
          `<blockquote>${blockquote.children
            .map((paragraph) => `<p>${renderInline(paragraph.children)}</p>`)
            .join("")}</blockquote>`,
        bulletList: (list) =>
          `<ul>${list.children
            .map((item) => `<li>${renderListItemInline(item)}</li>`)
            .join("")}</ul>`,
        orderedList: (list) =>
          `<ol>${list.children
            .map((item) => `<li>${renderListItemInline(item)}</li>`)
            .join("")}</ol>`,
        // A body image reaches the email as an <img>. A source that is a path
        // on the site cannot be resolved by a mail client, the same limit
        // ADR-0008 records for a path share image; inline images in a campaign
        // body are otherwise out of this change's scope.
        image: (image) =>
          `<img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}" />`,
      }),
    )
    .join("");
}

const renderPlainInline = (children: RichTextParagraph["children"]) =>
  children
    .map((node) => {
      const link = node.marks.find(
        (mark): mark is RichTextLinkMark =>
          typeof mark === "object" && mark.type === "link",
      );
      return link === undefined ? node.text : `${node.text} (${link.href})`;
    })
    .join("");

export function renderRichTextPlain(document: RichTextDocument): string {
  return document.children
    .map((block) =>
      visitRichTextBlock(block, {
        paragraph: (paragraph) => renderPlainInline(paragraph.children),
        heading: (heading) => renderPlainInline(heading.children),
        blockquote: (blockquote) =>
          blockquote.children
            .map((paragraph) => `> ${renderPlainInline(paragraph.children)}`)
            .join("\n>\n"),
        bulletList: (list) =>
          list.children
            .map((item) => `- ${renderPlainInline(item.children[0]!.children)}`)
            .join("\n"),
        orderedList: (list) =>
          list.children
            .map(
              (item, index) =>
                `${index + 1}. ${renderPlainInline(item.children[0]!.children)}`,
            )
            .join("\n"),
        image: (image) =>
          image.alt === "" ? image.src : `${image.alt} (${image.src})`,
      }),
    )
    .join("\n\n");
}

function renderCampaignBytes(
  revision: CampaignRevision,
  language: string,
  unsubscribe: string,
) {
  // The header image is the picture at the top of the email. A revision stored
  // before campaign images existed has no such field, so it reads as
  // `undefined` rather than `null`. Treat both as "no image".
  const headerImage = revision.headerImage ?? null;
  const html = [
    "<!doctype html>",
    `<html lang="${escapeHtml(language)}"><head><meta charset="utf-8">`,
    `<title>${escapeHtml(revision.subject)}</title>`,
    // No Open Graph tag here. These bytes are only ever sent to the delivery
    // provider as the message body, and a mail client drops the head. The
    // header image reaches the reader as the picture below.
    "</head><body>",
    // The preview line stays the first thing in the body. An inbox builds its
    // preview from the first text it finds, so nothing may come before it.
    `<p>${escapeHtml(revision.previewText)}</p>`,
    headerImage === null
      ? ""
      : `<img src="${escapeHtml(headerImage.url)}" alt="${escapeHtml(
          headerImage.alt,
        )}">`,
    renderRichTextHtml(revision.emailContent),
    `<p><a href="${escapeHtml(revision.callToAction.href)}">${escapeHtml(
      revision.callToAction.label,
    )}</a></p>`,
    // The postal address is one text in every language: an address does not
    // translate. The word of the unsubscribe link is in the email's language.
    `<footer>${escapeHtml(revision.complianceFooter.content)} · ` +
      `<a href="${escapeHtml(
        revision.complianceFooter.unsubscribePlaceholder,
      )}">${escapeHtml(unsubscribe)}</a></footer>`,
    "</body></html>",
  ].join("");
  const text = [
    revision.subject,
    "",
    revision.previewText,
    "",
    renderRichTextPlain(revision.emailContent),
    "",
    `${revision.callToAction.label}: ${revision.callToAction.href}`,
    "",
    revision.complianceFooter.content,
    `${unsubscribe}: ${revision.complianceFooter.unsubscribePlaceholder}`,
    "",
  ].join("\n");
  return { html, text };
}

/**
 * The artifact pair of one language.
 *
 * The default-language pair keeps the fingerprint inputs it had before #304,
 * so a campaign with one language keeps its fingerprints and no open
 * approval is refused. Each other language names itself in its fingerprint.
 */
async function renderLanguage(
  revision: CampaignRevision,
  language: string,
  isDefault: boolean,
): Promise<RenderedCampaignLanguage> {
  const view = campaignLanguageView(revision, language);
  const bytes = renderCampaignBytes(
    view,
    language,
    campaignEmailStringsIn(revision, language).unsubscribe,
  );
  const fingerprint = (channel: "html" | "text", value: string) =>
    sha256Text(
      lengthDelimitedText([
        ...(isDefault
          ? ["foundry.campaign-artifact.v1"]
          : ["foundry.campaign-language-artifact.v1", language]),
        revision.campaignId,
        revision.id,
        channel,
        revision.schemaVersion,
        revision.rendererVersion,
        value,
      ]),
    );
  const artifact = async (
    channel: "html" | "text",
    value: string,
  ): Promise<CampaignArtifact> =>
    Object.freeze({
      channel,
      bytes: value,
      fingerprint: await fingerprint(channel, value),
      schemaVersion: revision.schemaVersion,
      rendererVersion: revision.rendererVersion,
    });
  return Object.freeze({
    language,
    subject: view.subject,
    previewText: view.previewText,
    html: await artifact("html", bytes.html),
    text: await artifact("text", bytes.text),
  });
}

export async function renderCampaignRevision(
  revision: CampaignRevision,
  eligibleSubscriberCount: number,
): Promise<RenderedCampaign> {
  const languages = campaignRevisionLanguages(revision);
  const { complete, incomplete } = campaignLanguageCompleteness(revision);
  const defaultEmail = await renderLanguage(revision, languages.default, true);
  const otherEmails = await Promise.all(
    complete.map((language) => renderLanguage(revision, language, false)),
  );
  const bytesHashes = async (email: RenderedCampaignLanguage) => [
    await sha256Text(email.html.bytes),
    await sha256Text(email.text.bytes),
  ];
  const [htmlBytesHash, textBytesHash] = await bytesHashes(defaultEmail);
  const sendFields = [
    revision.campaignId,
    revision.id,
    revision.subject,
    revision.previewText,
    htmlBytesHash!,
    textBytesHash!,
    revision.senderIdentityId,
    revision.complianceFooter.version,
    revision.audienceDefinition.id,
    String(revision.audienceDefinition.version),
    revision.schemaVersion,
    revision.rendererVersion,
  ];
  // One language keeps the send fingerprint it had before #304. With more
  // languages, the fingerprint also covers each other language's inbox lines
  // and bytes, so one approval covers every email it sends.
  const languageFields: string[] = [];
  for (const email of otherEmails) {
    languageFields.push(
      email.language,
      email.subject,
      email.previewText,
      ...(await bytesHashes(email)),
    );
  }
  const campaignFingerprint = await sha256Text(
    lengthDelimitedText(
      otherEmails.length === 0
        ? ["foundry.campaign-send.v1", ...sendFields]
        : ["foundry.campaign-send.v2", ...sendFields, ...languageFields],
    ),
  );
  return Object.freeze({
    campaignId: revision.campaignId,
    campaignRevisionId: revision.id,
    revisionNumber: revision.revisionNumber,
    html: defaultEmail.html,
    text: defaultEmail.text,
    defaultLanguage: languages.default,
    languages: Object.freeze([defaultEmail, ...otherEmails]),
    incompleteLanguages: incomplete,
    campaignFingerprint,
    eligibleSubscriberCount,
  });
}
