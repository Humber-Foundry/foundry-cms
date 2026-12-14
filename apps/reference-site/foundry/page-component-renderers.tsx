import {
  homePage,
  pagePath,
  resolveSiteHref,
  type PageHrefBuilder,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
} from "@humber-foundry/site-definition";
import type { ReactNode } from "react";

import { MediaOccurrence } from "@/components/media-occurrence";
import { RichTextRenderer } from "@/components/rich-text-renderer";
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
 * The address a hero or call-to-action button's stored href resolves to.
 *
 * This is the one place either renderer turns a stored `SiteHref` into a
 * real address, through the shared `resolveSiteHref` — the same function
 * `SiteHeader` uses for navigation. Neither renderer prints a raw stored
 * value. Without a `definition` (a bare unit test rendering one section on
 * its own) the href is returned as written, since there is nothing to
 * resolve a page id against.
 */
function resolveActionHref(
  definition: SiteDefinition | undefined,
  href: SiteHref,
  currentPage: SitePage | undefined,
  pageHref: PageHrefBuilder | undefined,
  blogHref: string | undefined,
): string {
  if (definition === undefined) return href;
  return resolveSiteHref(definition, href, {
    currentPage: currentPage ?? homePage(definition),
    pageHref: pageHref ?? pagePath,
    blogHref: blogHref ?? "/blog",
  });
}

/**
 * Wraps one field's text so it renders editable where it stands when the editor
 * supplies an inline-text renderer, and as the plain string it always was on
 * the public site and in previews.
 */
function inlineOr(inlineText: InlineTextRenderer | undefined) {
  return (
    path: string,
    value: string,
    options?: Readonly<{ multiline?: boolean; label?: string }>,
  ): ReactNode => (inlineText === undefined ? value : inlineText(path, value, options));
}

export const renderHeroPageComponent: PageComponentRenderer = ({
  section,
  definition,
  mediaDelivery = "published",
  mediaAccessToken,
  inlineText,
  currentPage,
  pageHref,
  blogHref,
  photoLoading,
}) => {
  if (section.type !== "hero") throw new TypeError("hero_page_component_required");
  const t = inlineOr(inlineText);
  const occurrence = sectionOccurrence(section, definition);
  return (
    <section className="hero" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p>
      <h1 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h1>
      <p className="hero-summary">{t("summary", section.summary, { multiline: true, label: "Summary" })}</p>
      {occurrence === null ? null : <MediaOccurrence className="site-media site-media-hero" occurrence={occurrence} delivery={mediaDelivery} accessToken={mediaAccessToken} loading={photoLoading} />}
      <div className="action-row">
        <a className="button button-primary" href={resolveActionHref(definition, section.primaryAction.href, currentPage, pageHref, blogHref)}>{section.primaryAction.label}</a>
        <a className="text-link" href={resolveActionHref(definition, section.secondaryAction.href, currentPage, pageHref, blogHref)}>{section.secondaryAction.label}<span aria-hidden="true"> ↘</span></a>
      </div>
    </section>
  );
};

export const renderServicesPageComponent: PageComponentRenderer = ({
  section,
  definition,
  mediaDelivery = "published",
  mediaAccessToken,
  inlineText,
  photoLoading,
}) => {
  if (section.type !== "services") throw new TypeError("services_page_component_required");
  const t = inlineOr(inlineText);
  const occurrence = sectionOccurrence(section, definition);
  return (
    <section className="services" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <div className="section-heading"><p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p><h2 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h2><p>{t("introduction", section.introduction, { multiline: true, label: "Introduction" })}</p></div>
      {occurrence === null ? null : <MediaOccurrence className="site-media site-media-detail" occurrence={occurrence} delivery={mediaDelivery} accessToken={mediaAccessToken} loading={photoLoading} />}
      <ol className="service-list">{section.items.map((item) => <li key={item.id}><span className="service-number" aria-hidden="true">{item.number}</span><div><h3>{item.title}</h3><p>{item.description}</p></div></li>)}</ol>
    </section>
  );
};

export const renderProofPageComponent: PageComponentRenderer = ({ section, definition, inlineText, language = definition?.site.languages.default ?? fallbackProductLanguage }) => {
  if (section.type !== "proof") throw new TypeError("proof_page_component_required");
  const t = inlineOr(inlineText);
  return (
    <section className="proof" data-component-variant={section.variant} id={sectionAnchor(section)} aria-label={productStringsFor(language).proofSection.label}>
      <figure><blockquote>“{t("quote", section.quote, { multiline: true, label: "Quote" })}”</blockquote><figcaption>{t("attribution", section.attribution, { label: "Attribution" })}</figcaption></figure>
      <dl className="metrics">{section.metrics.map((metric) => <div key={metric.id}><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}</dl>
    </section>
  );
};

export const renderCallToActionPageComponent: PageComponentRenderer = ({
  section,
  definition,
  callToActionBody,
  inlineText,
  currentPage,
  pageHref,
  blogHref,
  photoLoading,
}) => {
  if (section.type !== "callToAction") throw new TypeError("call_to_action_page_component_required");
  const t = inlineOr(inlineText);
  return (
    <section className="contact" data-component-variant={section.variant} id={sectionAnchor(section)} aria-labelledby={`${section.id}_title`}>
      <p className="eyebrow">{t("eyebrow", section.eyebrow, { label: "Eyebrow" })}</p><h2 id={`${section.id}_title`}>{t("title", section.title, { label: "Title" })}</h2>
      <div className="rich-text">{callToActionBody ?? <RichTextRenderer document={section.body} headingOffset={1} eagerPhotos={photoLoading === "eager" ? "all" : "none"} />}</div>
      <a className="button button-light" href={resolveActionHref(definition, section.action.href, currentPage, pageHref, blogHref)}>{section.action.label}</a>
    </section>
  );
};
