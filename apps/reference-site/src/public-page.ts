import type { Metadata } from "next";

import {
  findPageBySlug,
  homePageSlug,
  languageView,
  reservedPageSlugs,
  resolvePageSeo,
  type PageComponentRegistry,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { publicMetadata } from "./public-metadata";

const reservedPageSlugSet: ReadonlySet<string> = new Set(reservedPageSlugs);

/**
 * The page this installation serves at `/<slug>`, or `null` when no page
 * answers to it.
 *
 * The home page is served at `/`, through its own route, not this one. Its
 * slug is refused here even though `findPageBySlug` would find it.
 *
 * A reserved slug — `blog`, `dash`, `api`, `__foundry`, `newsletter` — is
 * refused before the page collection is searched. The schema already stops a
 * page from taking one of these slugs, and Next.js always serves a fixed
 * route ahead of this dynamic one, so this check is a second guard: even a
 * definition that reached this function with a reserved slug on a page — a
 * stored value written before the schema forbade it, for example — can never
 * render through this route.
 *
 * With a `language`, the page is found in the language view of that language
 * (ADR-0052 section 5): `slug` is the web address in that language, the page
 * returned holds that language's text, and a page not shown in that language
 * is not found. `pageComponents` lets the view translate the text of
 * registered sections (ADR-0061). With no `language`, the stored definition
 * is searched, as a `single` site and the preview do.
 */
export function findPublicPage(
  definition: SiteDefinition,
  slug: string,
  language?: string,
  pageComponents?: PageComponentRegistry,
): SitePage | null {
  if (slug === homePageSlug || reservedPageSlugSet.has(slug)) {
    return null;
  }
  const searched =
    language === undefined
      ? definition
      : languageView(definition, language, pageComponents).definition;
  return findPageBySlug(searched, slug) ?? null;
}

/** The metadata this route emits for one page. */
export function pageRouteMetadata(
  definition: SiteDefinition,
  page: SitePage,
): Metadata {
  return publicMetadata(resolvePageSeo(definition, page), {
    siteName: definition.site.name,
    kind: "website",
  });
}
