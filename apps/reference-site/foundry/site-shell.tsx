import {
  defaultPageHref,
  type PageHrefBuilder,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";
import { createElement, type ReactNode } from "react";

import {
  langAttribute,
  languageMarkedName,
  languageMarkedText,
  type NamePart,
} from "../components/language-text";
import { publicLinkElement } from "../components/public-link";
import {
  formatProductString,
  productStringsFor,
} from "../src/product-strings";
import {
  defaultTextLanguage,
  pageProductStringMarks,
  resolvePublicLink,
  type PublicLanguageContext,
} from "../src/public-language";

/** One site-wide text, marked with the default language when it shows default-language text. */
function siteText(
  publicLanguage: PublicLanguageContext | undefined,
  fieldPath: string,
  text: string,
): ReactNode {
  return languageMarkedText(defaultTextLanguage(publicLanguage, fieldPath), text);
}

/**
 * The parts of the wordmark link's name: the text of `homeLinkLabel` around
 * the site name, and the site name, each with its language mark. The text
 * parts are in the language of the label; the site name is in its own.
 */
function homeLinkNameParts(
  template: string,
  templateLang: string | undefined,
  siteName: string,
  siteNameLang: string | undefined,
): NamePart[] {
  const parts: Array<Omit<NamePart, "id">> = [];
  template.split("{siteName}").forEach((text, index) => {
    if (index > 0) parts.push({ text: siteName, lang: siteNameLang });
    if (text.trim() !== "") parts.push({ text: text.trim(), lang: templateLang });
  });
  return parts.map((part, index) => ({ ...part, id: `lh-home-link-label-${index + 1}` }));
}

export function SiteHeader({
  definition,
  homeHref = "/",
  blogHref = "/blog",
  currentPage = null,
  pageHref,
  language = definition.site.languages.default,
  publicLanguage,
}: {
  definition: SiteDefinition;
  homeHref?: string;
  blogHref?: string;
  /** The page this route renders, or `null` on a route with no page, such as the Blog. */
  currentPage?: SitePage | null;
  /**
   * Builds one page's public path, for a navigation link that targets a page
   * other than the home page. Defaults to `pagePath`. `homeHref` still wins
   * for the home page itself, so a preview route's own home address is kept.
   */
  pageHref?: PageHrefBuilder;
  /** The language of the page. Defaults to the default language. */
  language?: string;
  /**
   * The links and default-language text of a page with a language in its
   * address (ADR-0061). With it, the header also draws the language switch.
   */
  publicLanguage?: PublicLanguageContext;
}) {
  const resolvePageHref = defaultPageHref(homeHref, pageHref);
  const strings = productStringsFor(language).siteShell;
  const marks = pageProductStringMarks(publicLanguage, "siteShell");
  const siteId = definition.site.id;
  const siteNameLang = defaultTextLanguage(publicLanguage, `${siteId}.name`);
  const homeLinkName = languageMarkedName(
    formatProductString(strings.homeLinkLabel, { siteName: definition.site.name }),
    homeLinkNameParts(strings.homeLinkLabel, marks.homeLinkLabel, definition.site.name, siteNameLang),
  );
  const navigationName = languageMarkedName(strings.primaryNavigation, [
    { id: "lh-primary-navigation-label", text: strings.primaryNavigation, lang: marks.primaryNavigation },
  ]);
  // Each of these elements goes into the header as its own child, not in a
  // list, so it needs no key. The hidden name elements are extra children
  // only when a name has a language mark.
  const skipLink = (
    <a className="lh-skip-link" href="#main-content">
      {languageMarkedText(marks.skipToContent, strings.skipToContent)}
    </a>
  );
  const wordmark = createElement(
    "a",
    { className: "lh-wordmark", href: homeHref, ...homeLinkName.props },
    languageMarkedText(siteNameLang, definition.site.name),
    ...homeLinkName.labels,
  );
  const primaryNavigation = createElement(
    "nav",
    navigationName.props,
    definition.site.navigation.map((item) =>
      publicLinkElement(
        resolvePublicLink(
          definition,
          item.href,
          { currentPage, pageHref: resolvePageHref, blogHref },
          publicLanguage,
        ),
        [siteText(publicLanguage, `${item.id}.label`, item.label)],
        { key: item.id },
      ),
    ),
    publicLinkElement(publicLanguage?.blog ?? { href: blogHref }, [
      languageMarkedText(marks.blogLink, strings.blogLink),
    ]),
    ...navigationName.labels,
  );
  if (publicLanguage === undefined) {
    // A page with no language in its address draws the header it drew
    // before languages existed, element for element (ADR-0061).
    return (
      <header className="lh-site-header">
        {skipLink}
        {wordmark}
        {primaryNavigation}
      </header>
    );
  }
  const switchName = languageMarkedName(strings.languageSwitch, [
    { id: "lh-language-switch-label", text: strings.languageSwitch, lang: marks.languageSwitch },
  ]);
  return (
    <header className="lh-site-header">
      {skipLink}
      {wordmark}
      {primaryNavigation}
      <nav className="lh-language-switch" {...switchName.props}>
        {publicLanguage.switchLinks.map((link) => (
          <a
            key={link.language}
            href={link.href}
            hrefLang={link.language}
            lang={link.language}
            {...(link.current ? { "aria-current": "page" as const } : {})}
          >
            {link.name}
          </a>
        ))}
        {switchName.labels}
      </nav>
    </header>
  );
}

export function BlogFooter({
  definition,
  homeHref = "/",
  language = definition.site.languages.default,
  publicLanguage,
}: {
  definition: SiteDefinition;
  homeHref?: string;
  /** The language of the page. Defaults to the default language. */
  language?: string;
  /**
   * The default-language text of a blog page with a language in its address
   * (#302). With it, a footer with no translation, and a product string in
   * another language, are marked with their language (ADR-0061 section 4).
   */
  publicLanguage?: PublicLanguageContext;
}) {
  const marks = pageProductStringMarks(publicLanguage, "siteShell");
  const footerLang = defaultTextLanguage(publicLanguage, `${definition.site.id}.footer`);
  return (
    <footer className="lh-blog-footer">
      <p {...langAttribute(footerLang)}>{definition.site.footer}</p>
      <a href={homeHref} {...langAttribute(marks.backToSite)}>
        {productStringsFor(language).siteShell.backToSite}
      </a>
    </footer>
  );
}
