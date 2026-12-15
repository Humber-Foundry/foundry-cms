import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { homePageSlug } from "@humber-foundry/site-definition";

import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import { findPublicPage, pageRouteMetadata } from "@/src/public-page";
import {
  languagePageMetadata,
  publicLanguageRoutePage,
} from "@/src/public-language";
import {
  languageHomeSegments,
  publicPageAddress,
  siteLanguages,
} from "@/src/site-languages";

import "../public.css";

type SitePageRouteProps = {
  params: Promise<{ slug: string }>;
};

/**
 * The page at `/<segment>`. See ADR-0053 and ADR-0061.
 *
 * On a `single` site the segment is a page slug. On a `prefixed` site it is
 * a language, and the route serves that language's home page, drawn from
 * the language view. A `prefixed` site has no page without a language.
 */
async function loadSitePage(props: SitePageRouteProps) {
  const stored = await installedSite.application.queries.getPublishedSite();
  const { slug } = await props.params;
  const address = publicPageAddress(siteLanguages(stored), [slug]);
  if (address === null || address.kind !== "page") notFound();
  if (address.prefixed) {
    const found = publicLanguageRoutePage(
      stored,
      address.language,
      address.slug,
      installedSite.pageComponents,
    );
    if (found === null) notFound();
    return found;
  }
  const page = findPublicPage(stored, address.slug);
  if (page === null) {
    notFound();
  }
  return {
    definition: stored,
    page,
    language: address.language,
    publicLanguage: undefined,
  };
}

export async function generateMetadata(
  props: SitePageRouteProps,
): Promise<Metadata> {
  const { definition, page, publicLanguage } = await loadSitePage(props);
  if (publicLanguage !== undefined) {
    // A language home page. The head needs the stored definition, not the
    // language view: it must see which texts have no translation, so that
    // it can leave them out of the meta tags (ADR-0062).
    const stored = await installedSite.application.queries.getPublishedSite();
    return languagePageMetadata(
      stored,
      publicLanguage.language,
      page.id,
      installedSite.pageComponents,
    );
  }
  return pageRouteMetadata(definition, page);
}

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  const languages = siteLanguages(definition);
  if (languages.addressMode === "prefixed") {
    return languageHomeSegments(languages).map((slug) => ({ slug }));
  }
  return definition.pages
    .filter((page) => page.slug !== homePageSlug)
    .map((page) => ({ slug: page.slug }));
}

export default async function SitePageRoute(props: SitePageRouteProps) {
  const { definition, page, language, publicLanguage } =
    await loadSitePage(props);
  return (
    <>
      <PhotoFallback />
      {/* The product strings follow the language of the address, as
          `<html lang>` does (ADR-0053). */}
      <SiteRenderer
        definition={definition}
        page={page}
        language={language}
        publicLanguage={publicLanguage}
      />
      <PageViewBeacon />
    </>
  );
}
