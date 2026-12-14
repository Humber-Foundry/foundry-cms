import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { homePage, homePageSlug } from "@humber-foundry/site-definition";

import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import { findPublicPage, pageRouteMetadata } from "@/src/public-page";
import {
  addressLanguage,
  documentLanguage,
  languageHomeSegments,
  siteLanguages,
} from "@/src/site-languages";

import "../public.css";

type SitePageRouteProps = {
  params: Promise<{ slug: string }>;
};

async function loadSitePage(props: SitePageRouteProps) {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  const { slug } = await props.params;
  const languages = siteLanguages(definition);
  // In `prefixed` mode this segment is a language, and the route serves that
  // language's home page (ADR-0053). The language view of #293 and the
  // `/<lang>/<slug>` route of #296 are not built yet, so a language home page
  // shows the home page's stored text, and other pages have no address.
  const language = documentLanguage(languages, slug);
  if (addressLanguage(languages, slug) !== null) {
    return { definition, page: homePage(definition), language };
  }
  const page =
    languages.addressMode === "single" ? findPublicPage(definition, slug) : null;
  if (page === null) {
    notFound();
  }
  return { definition, page, language };
}

export async function generateMetadata(
  props: SitePageRouteProps,
): Promise<Metadata> {
  const { definition, page } = await loadSitePage(props);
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
  const { definition, page, language } = await loadSitePage(props);
  return (
    <>
      <PhotoFallback />
      {/* The product strings follow the language of the address, as
          `<html lang>` does (ADR-0053). */}
      <SiteRenderer definition={definition} page={page} language={language} />
      <PageViewBeacon />
    </>
  );
}
