import type { Metadata } from "next";

import { homePage } from "@humber-foundry/site-definition";

import { LanguageChooser } from "@/components/language-chooser";
import { PreviewLanguage } from "@/components/preview-language-page";
import { PreviewProvenance } from "@/components/preview-provenance";
import { SiteRenderer } from "@/components/site-renderer";
import { languageChooserMetadata } from "@/src/public-language";
import { pageRouteMetadata } from "@/src/public-page";
import {
  buildRevisionPreviewLinks,
  loadRevisionPreview,
  type RevisionPreviewPageProps,
} from "@/src/revision-preview-page";
import { dashboardLanguage } from "@/src/dashboard-language";
import { siteLanguages } from "@/src/site-languages";

import "../../../../public.css";
import "./preview.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(
  props: RevisionPreviewPageProps,
): Promise<Metadata> {
  const revision = await loadRevisionPreview(props);
  return {
    robots: { index: false, follow: false },
    ...(siteLanguages(revision.definition).addressMode === "prefixed"
      ? languageChooserMetadata(revision.definition)
      : pageRouteMetadata(revision.definition, homePage(revision.definition))),
  };
}

/**
 * The preview of `/`. On a revision with language addresses it is the
 * language chooser, as on the public site (ADR-0061), and each language
 * links to its home page inside this preview (#301, ADR-0064). The chooser
 * is in the revision's default language.
 */
export default async function RevisionPreviewPage(
  props: RevisionPreviewPageProps,
) {
  const revision = await loadRevisionPreview(props);
  const links = buildRevisionPreviewLinks(revision, await props.searchParams);
  const languages = siteLanguages(revision.definition);
  if (languages.addressMode === "prefixed") {
    return (
      <>
        <PreviewProvenance revision={revision} lang={dashboardLanguage} />
        <PreviewLanguage language={languages.default}>
          <LanguageChooser
            definition={revision.definition}
            addresses={links.languageAddresses}
          />
        </PreviewLanguage>
      </>
    );
  }
  return (
    <>
      <PreviewProvenance revision={revision} />
      <SiteRenderer
        definition={revision.definition}
        page={homePage(revision.definition)}
        mediaDelivery="authenticated"
        mediaAccessToken={links.accessToken}
        homeHref={links.homeHref}
        blogHref={links.blogHref}
        blogPostHref={links.blogPostHref}
        pageHref={links.pageHref}
      />
    </>
  );
}
