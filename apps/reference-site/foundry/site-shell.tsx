import {
  defaultPageHref,
  resolveSiteHref,
  type PageHrefBuilder,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { formatProductString, productStringsFor } from "../src/product-strings";

export function SiteHeader({
  definition,
  homeHref = "/",
  blogHref = "/blog",
  currentPage = null,
  pageHref,
  language = definition.site.languages.default,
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
}) {
  const resolvePageHref = defaultPageHref(homeHref, pageHref);
  const strings = productStringsFor(language).siteShell;
  return (
    <header className="lh-site-header">
      <a className="lh-skip-link" href="#main-content">{strings.skipToContent}</a>
      <a
        className="lh-wordmark"
        href={homeHref}
        aria-label={formatProductString(strings.homeLinkLabel, {
          siteName: definition.site.name,
        })}
      >
        {definition.site.name}
      </a>
      <nav aria-label={strings.primaryNavigation}>
        {definition.site.navigation.map((item) => (
          <a
            key={item.id}
            href={resolveSiteHref(definition, item.href, {
              currentPage,
              pageHref: resolvePageHref,
              blogHref,
            })}
          >
            {item.label}
          </a>
        ))}
        <a href={blogHref}>{strings.blogLink}</a>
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
