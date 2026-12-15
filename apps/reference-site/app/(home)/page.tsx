import type { Metadata } from "next";

import { homePage } from "@humber-foundry/site-definition";

import { LanguageChooser } from "@/components/language-chooser";
import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import { languageChooserMetadata } from "@/src/public-language";
import { pageRouteMetadata } from "@/src/public-page";
import { publicPageAddress, siteLanguages } from "@/src/site-languages";

import "../public.css";

/**
 * The page at `/`. On a `single` site it is the home page. On a `prefixed`
 * site it is the language chooser (spec #291 decision 3, ADR-0061), and each
 * language's home page is at `/<lang>/`.
 */
export async function generateMetadata(): Promise<Metadata> {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  if (publicPageAddress(siteLanguages(definition), [])?.kind === "chooser") {
    // The chooser shows the site in every language. Its head uses the
    // default-language name and description, and lists the home page of
    // each language (ADR-0062).
    return languageChooserMetadata(definition);
  }
  return pageRouteMetadata(definition, homePage(definition));
}

export default async function PublicHomePage() {
  const definition =
    await installedSite.application.queries.getPublishedSite();

  if (publicPageAddress(siteLanguages(definition), [])?.kind === "chooser") {
    // The chooser is not a page, so it sends no page view (ADR-0061).
    return <LanguageChooser definition={definition} />;
  }
  return (
    <>
      <PhotoFallback />
      <SiteRenderer definition={definition} page={homePage(definition)} />
      <PageViewBeacon />
    </>
  );
}
