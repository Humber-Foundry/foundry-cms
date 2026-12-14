import {
  defaultPageHref,
  type PageHrefBuilder,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";
import type { ReactNode } from "react";

import { publicLinkElement } from "../components/public-link";
import { formatProductString, productStringsFor } from "../src/product-strings";
import {
  defaultTextLanguage,
  resolvePublicLink,
  type PublicLanguageLinks,
} from "../src/public-language";

/** One site-wide text, marked with the default language when it shows default-language text. */
function siteText(
  publicLanguage: PublicLanguageLinks | undefined,
  fieldPath: string,
  text: string,
): ReactNode {
  const lang = defaultTextLanguage(publicLanguage, fieldPath);
  return lang === undefined ? text : <span lang={lang}>{text}</span>;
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
  publicLanguage?: PublicLanguageLinks;
}) {
  const resolvePageHref = defaultPageHref(homeHref, pageHref);
  const strings = productStringsFor(language).siteShell;
  const siteId = definition.site.id;
  // These three elements carry no key: each one goes into the header as its
  // own child, not as a list.
  const header = [
    <a className="lh-skip-link" href="#main-content">{strings.skipToContent}</a>,
    <a
      className="lh-wordmark"
      href={homeHref}
      aria-label={formatProductString(strings.homeLinkLabel, {
        siteName: definition.site.name,
      })}
    >
      {siteText(publicLanguage, `${siteId}.name`, definition.site.name)}
    </a>,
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
    </nav>,
  ];
  if (publicLanguage === undefined) {
    // A page with no language in its address draws the header it drew
    // before languages existed, element for element (ADR-0061).
    return <header className="lh-site-header">{header[0]}{header[1]}{header[2]}</header>;
  }
  return (
    <header className="lh-site-header">
      {header[0]}
      {header[1]}
      {header[2]}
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
