import {
  defaultPageHref,
  type PageHrefBuilder,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";
import type { ReactNode } from "react";

import { languageMarkedText } from "../components/language-text";
import { publicLinkElement } from "../components/public-link";
import { formatProductString, productStringsFor } from "../src/product-strings";
import {
  defaultTextLanguage,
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
  const siteId = definition.site.id;
  // Each of these elements goes into the header as its own child, not in a
  // list, so it needs no key.
  const skipLink = (
    <a className="lh-skip-link" href="#main-content">{strings.skipToContent}</a>
  );
  const wordmark = (
    <a
      className="lh-wordmark"
      href={homeHref}
      aria-label={formatProductString(strings.homeLinkLabel, {
        siteName: definition.site.name,
      })}
    >
      {siteText(publicLanguage, `${siteId}.name`, definition.site.name)}
    </a>
  );
  const primaryNavigation = (
    <nav aria-label={strings.primaryNavigation}>
      {definition.site.navigation.map((item) =>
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
      )}
      {publicLinkElement(publicLanguage?.blog ?? { href: blogHref }, [strings.blogLink])}
    </nav>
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
  return (
    <header className="lh-site-header">
      {skipLink}
      {wordmark}
      {primaryNavigation}
      <nav className="lh-language-switch" aria-label={strings.languageSwitch}>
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
      </nav>
    </header>
  );
}

export function BlogFooter({
  definition,
  homeHref = "/",
  language = definition.site.languages.default,
}: {
  definition: SiteDefinition;
  homeHref?: string;
  /** The language of the page. Defaults to the default language. */
  language?: string;
}) {
  return (
    <footer className="lh-blog-footer">
      <p>{definition.site.footer}</p>
      <a href={homeHref}>{productStringsFor(language).siteShell.backToSite}</a>
    </footer>
  );
}
