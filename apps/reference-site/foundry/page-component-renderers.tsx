import {
  homePage,
  pageFieldPath,
  pagePath,
  type PageHrefBuilder,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
} from "@humber-foundry/site-definition";
import { createElement, type ReactNode } from "react";

import { MediaOccurrence } from "@/components/media-occurrence";
import { langAttribute, languageMarkedName, languageMarkedText } from "@/components/language-text";
import { publicLinkElement } from "@/components/public-link";
import { RichTextRenderer } from "@/components/rich-text-renderer";
import {
  defaultTextLanguage,
  pageProductStringMarks,
  resolvePublicLink,
  type PublicLanguageContext,
  type PublicLink,
} from "@/src/public-language";
import { sectionAnchor } from "@/src/section-anchor";
import { fallbackProductLanguage, productStringsFor } from "@/src/product-strings";

/**
 * Renders one field's text editable in place inside the section's own markup.
 * The editor supplies this while the section is selected; on the public site
 * and in previews it is absent and renderers fall back to the plain string.
 */
export type InlineTextRenderer = (
  path: string,
  value: string,
  options?: Readonly<{ multiline?: boolean; label?: string }>,
) => ReactNode;

/**
 * Draws one text of a registered section that is not edited in place. When
 * the editor shows another language and the text has no translation, the
 * text is dimmed with the "needs French" mark beside it, as an in-place text
 * is. The text does not become editable. `path` is the place of the text in
 * `props`, with a list item by its position, such as `cards.1.title`. The
 * editor canvas supplies this. On the public site and in previews it is
 * absent and the renderer draws the plain string (#341).
 */
export type MissingTranslationTextRenderer = (path: string, value: string) => ReactNode;

/**
 * Renders one image field editable in place: the photo the field holds, with a
 * "Change photo" control on the image itself that opens the shared picker and
 * swaps the photo through the normal draft flow (ADR-0012). The editor supplies
 * this only while the section is selected; the public site and previews leave it
 * absent, and renderers draw the plain `<img>`.
 */
export type InlineImageRenderer = (
  path: string,
  displaySrc: string,
  options: Readonly<{ alt: string }>,
) => ReactNode;

export type PageComponentRenderContext = Readonly<{
  section: PageSection;
  definition?: SiteDefinition;
  mediaDelivery?: "authenticated" | "published";
  mediaAccessToken?: string;
  callToActionBody?: ReactNode;
  inlineText?: InlineTextRenderer;
  missingTranslationText?: MissingTranslationTextRenderer;
  inlineImage?: InlineImageRenderer;
  /**
   * True on editing surfaces (the canvas, browse mode and the Design
   * preview), which render inside the authenticated dashboard. A component
   * that embeds a third party must draw a placeholder here: every dashboard
   * document carries a Content Security Policy that refuses a frame or
   * script from any other host (ADR-0049). The public site and the exact
   * preview render the embed live.
   */
  editingSurface?: boolean;
  /**
   * The page this section belongs to, and how to resolve a `SiteHref` on it —
   * the same three values `SiteHeader` reads. Defaults to the home page and
   * the production builders, which is exactly right on every canvas today:
   * the visual editor only ever shows the home page (#159 opens this to any
   * page). `SiteRenderer` passes the real values for the public site and a
   * revision preview.
   */
  currentPage?: SitePage;
  pageHref?: PageHrefBuilder;
  blogHref?: string;
  /**
   * How this section's photos load. `SiteRenderer` passes `"eager"` for the
   * sections at the top of the page (see `photoLoadingFor`). The default is
   * `"lazy"`.
   */
  photoLoading?: "lazy" | "eager";
  /**
   * The language of the page, for the product strings a component shows
   * (`src/product-strings.ts`). `SiteRenderer` passes it. When it is absent,
   * a server-drawn section uses the default language of `definition`, as the
   * site header does. A public form is a client component and uses `en`
   * (ADR-0060, section 5).
   */
  language?: string;
  /**
   * The links and the default-language text of a public page with a
   * language in its address (ADR-0061). `SiteRenderer` passes it. It is
   * absent on a `single` site, in a preview and in the editor, where no text
   * is marked and every link resolves as before.
   *
   * A registered component can mark its own text with `propText` or
   * `propLanguage`. See `foundry/README.md`.
   */
  publicLanguage?: PublicLanguageContext;
}>;

export type PageComponentRenderer = (
  context: PageComponentRenderContext,
) => ReactNode;

function occurrenceFor(
  definition: SiteDefinition | undefined,
  occurrenceId: string,
) {
  const media =
    definition === undefined ? [] : homePage(definition).media ?? [];
  return media.find(
    (candidate) => candidate.occurrenceId === occurrenceId,
  ) ?? null;
}

/**
 * The media occurrence a hero or services section draws, or null when it
 * draws none. Only the home page's own hero and services sections have one.
 */
export function sectionOccurrence(
  section: PageSection,
  definition: SiteDefinition | undefined,
) {
  if (section.type === "hero" && section.id === "section_hero") {
    return occurrenceFor(definition, "occurrence_home_hero");
  }
  if (section.type === "services" && section.id === "section_services") {
    return occurrenceFor(definition, "occurrence_home_detail");
  }
  return null;
}

/**
 * The link a hero or call-to-action button's stored href resolves to.
 *
 * This is the one place either renderer turns a stored `SiteHref` into a
 * real address, through `resolvePublicLink`, which calls the shared
 * `resolveSiteHref` — the same function `SiteHeader` uses for navigation.
 * Neither renderer prints a raw stored value. Without a `definition` (a bare
 * unit test rendering one section on its own) the href is returned as
 * written, since there is nothing to resolve a page id against.
 */
function resolveActionLink(
  context: PageComponentRenderContext,
  href: SiteHref,
): PublicLink {
  const { definition, currentPage, pageHref, blogHref, publicLanguage } = context;
  if (definition === undefined) return { href };
  return resolvePublicLink(
    definition,
    href,
    {
      currentPage: currentPage ?? homePage(definition),
      pageHref: pageHref ?? pagePath,
      blogHref: blogHref ?? "/blog",
    },
    publicLanguage,
  );
}

/**
 * The language to mark one text of this section with, or `undefined` when
 * the text is in the page language. `pathInPage` is the field path without
 * the page prefix: `<sectionId>.<field>` or `<itemId>.<field>`.
 */
function textLanguage(
  context: PageComponentRenderContext,
  pathInPage: string,
): string | undefined {
  if (context.publicLanguage === undefined || context.definition === undefined) {
    return undefined;
  }
  const page = context.currentPage ?? homePage(context.definition);
  return defaultTextLanguage(context.publicLanguage, pageFieldPath(page, pathInPage));
}

/**
 * One text, marked with the default language when it shows
 * default-language text (spec #291 section 5.2). Otherwise the text as it
 * always was, with no new element.
 */
function markText(
  context: PageComponentRenderContext,
  pathInPage: string,
  text: ReactNode,
): ReactNode {
  return languageMarkedText(textLanguage(context, pathInPage), text);
}

/**
 * The language of one prop of a registered section, for a component that
 * marks its own text: the default language when the prop shows
 * default-language text, else `undefined`. `propPath` is the path inside
 * `props`: `title`, or `cards.<itemId>.title` inside a list. Put it on the
 * element that holds the text: `<p lang={propLanguage(context, "body")}>`.
 */
export function propLanguage(
  context: PageComponentRenderContext,
  propPath: string,
): string | undefined {
  return textLanguage(context, `${context.section.id}.props.${propPath}`);
}

/**
 * One prop of a registered section as text, marked with the default
 * language when it shows default-language text. A component that marks its
 * own text calls this (or `propLanguage`) for each text prop, and sets
 * `marksDefaultText: true` on its installed registration.
 */
export function propText(
  context: PageComponentRenderContext,
  propPath: string,
  value: string,
): ReactNode {
  return markText(context, `${context.section.id}.props.${propPath}`, value);
}

/** A button or text link whose target may be in another language. */
function actionLink(
  context: PageComponentRenderContext,
  href: SiteHref,
  className: string,
  ...children: ReadonlyArray<ReactNode>
): ReactNode {
  return publicLinkElement(resolveActionLink(context, href), children, { className });
}

/**
 * Wraps one field's text so it renders editable where it stands when the editor
 * supplies an inline-text renderer, and as the plain string it always was on
 * the public site and in previews. On a language page, a text that shows
 * default-language text is marked with that language. `path` is the field's
 * name inside the section.
 */
function inlineOr(context: PageComponentRenderContext) {
  const { inlineText, section } = context;
  return (
    path: string,
    value: string,
    options?: Readonly<{ multiline?: boolean; label?: string }>,
  ): ReactNode =>
    inlineText === undefined
      ? markText(context, `${section.id}.${path}`, value)
      : inlineText(path, value, options);
}

export const renderHeroPageComponent: PageComponentRenderer = (context) => {
  const { section, definition, mediaDelivery = "published", mediaAccessToken, photoLoading } = context;
  if (section.type !== "hero") throw new TypeError("hero_page_component_required");
  const t = inlineOr(context);
  const occurrence = sectionOccurrence(section, definition);
  return (
    <section className="hero" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p>
      <h1 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h1>
      <p className="hero-summary">{t("summary", section.summary, { multiline: true, label: "Summary" })}</p>
      {occurrence === null ? null : <MediaOccurrence className="site-media site-media-hero" occurrence={occurrence} delivery={mediaDelivery} accessToken={mediaAccessToken} loading={photoLoading} />}
      <div className="action-row">
        {actionLink(context, section.primaryAction.href, "button button-primary", markText(context, `${section.primaryAction.id}.label`, section.primaryAction.label))}
        {actionLink(context, section.secondaryAction.href, "text-link", markText(context, `${section.secondaryAction.id}.label`, section.secondaryAction.label), <span aria-hidden="true"> ↘</span>)}
      </div>
    </section>
  );
};

export const renderServicesPageComponent: PageComponentRenderer = (context) => {
  const { section, definition, mediaDelivery = "published", mediaAccessToken, photoLoading } = context;
  if (section.type !== "services") throw new TypeError("services_page_component_required");
  const t = inlineOr(context);
  const occurrence = sectionOccurrence(section, definition);
  return (
    <section className="services" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <div className="section-heading"><p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p><h2 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h2><p>{t("introduction", section.introduction, { multiline: true, label: "Introduction" })}</p></div>
      {occurrence === null ? null : <MediaOccurrence className="site-media site-media-detail" occurrence={occurrence} delivery={mediaDelivery} accessToken={mediaAccessToken} loading={photoLoading} />}
      <ol className="service-list">{section.items.map((item) => <li key={item.id}><span className="service-number" aria-hidden="true">{markText(context, `${item.id}.number`, item.number)}</span><div><h3>{markText(context, `${item.id}.title`, item.title)}</h3><p>{markText(context, `${item.id}.description`, item.description)}</p></div></li>)}</ol>
    </section>
  );
};

export const renderProofPageComponent: PageComponentRenderer = (context) => {
  const { section, definition, publicLanguage, language = definition?.site.languages.default ?? fallbackProductLanguage } = context;
  if (section.type !== "proof") throw new TypeError("proof_page_component_required");
  const t = inlineOr(context);
  const label = productStringsFor(language).proofSection.label;
  // An `aria-label` cannot carry `lang`, so a marked label is a hidden
  // element that the section names with `aria-labelledby` (ADR-0061).
  const name = languageMarkedName(label, [
    {
      id: `${section.id}_label`,
      text: label,
      lang: pageProductStringMarks(publicLanguage, "proofSection").label,
    },
  ]);
  return createElement(
    "section",
    { className: "proof", "data-component-variant": section.variant, id: sectionAnchor(section), ...name.props },
    <figure><blockquote>“{t("quote", section.quote, { multiline: true, label: "Quote" })}”</blockquote><figcaption>{t("attribution", section.attribution, { label: "Attribution" })}</figcaption></figure>,
    <dl className="metrics">{section.metrics.map((metric) => <div key={metric.id}><dt>{markText(context, `${metric.id}.label`, metric.label)}</dt><dd>{markText(context, `${metric.id}.value`, metric.value)}</dd></div>)}</dl>,
    ...name.labels,
  );
};

export const renderCallToActionPageComponent: PageComponentRenderer = (context) => {
  const { section, callToActionBody, photoLoading } = context;
  if (section.type !== "callToAction") throw new TypeError("call_to_action_page_component_required");
  const t = inlineOr(context);
  return (
    <section className="contact" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p><h2 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h2>
      <div className="rich-text" {...langAttribute(textLanguage(context, `${section.id}.body`))}>{callToActionBody ?? <RichTextRenderer document={section.body} headingOffset={1} eagerPhotos={photoLoading === "eager" ? "all" : "none"} />}</div>
      {actionLink(context, section.action.href, "button button-light", markText(context, `${section.action.id}.label`, section.action.label))}
    </section>
  );
};
