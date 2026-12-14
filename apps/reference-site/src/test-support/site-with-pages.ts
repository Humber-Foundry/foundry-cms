import {
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

/**
 * The reference site definition with the given pages. A route test can give
 * only the page fields it needs. The published photo set reads the site's
 * languages and each page's sections, so the rest comes from the reference
 * site.
 */
export function siteWithPages(partial: {
  pages: ReadonlyArray<Record<string, unknown>>;
}): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    pages: partial.pages.map((page) => ({ sections: [], ...page })),
  } as unknown as SiteDefinition;
}
