import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { homePageSlug } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "@/foundry/page-components";
import { PreviewLanguagePage } from "@/components/preview-language-page";
import { PreviewProvenance } from "@/components/preview-provenance";
import { SiteRenderer } from "@/components/site-renderer";
import { languagePageMetadata } from "@/src/public-language";
import { findPublicPage, pageRouteMetadata } from "@/src/public-page";
import {
  buildRevisionPreviewLinks,
  loadRevisionPreview,
  revisionPreviewLanguagePage,
} from "@/src/revision-preview-page";
import { siteLanguages } from "@/src/site-languages";

import "../../../../../public.css";
import "../preview.css";

export const dynamic = "force-dynamic";

type SitePagePreviewProps = {
  params: Promise<{
    workspaceId: string;
    revision: string;
    slug: string;
  }>;
  searchParams: Promise<{
    capability?: string | string[];
    bookmark?: string | string[];
    accessToken?: string | string[];
    previewId?: string | string[];
  }>;
};

/**
 * On a revision with `prefixed` addresses, `slug` is a language and the
 * route draws that language's home page (#301, ADR-0064).
 *
 * Loads the revision (capability-checked, scoped to one workspace and
 * revision, exactly as the home page preview is) and then looks for `slug`
 * only inside that revision's own page collection. An unknown slug — one
 * that belongs to another workspace, another revision, or no revision at
 * all — is refused the same way an unknown slug is refused on the public
 * site: this route never falls back to a different revision or the live
 * site to find a match. See ADR-0018 (`findPublicPage`) and the preview
 * capability boundary in `preview-capability.ts`.
 */
async function loadPagePreview(props: SitePagePreviewProps) {
  const params = await props.params;
  const revision = await loadRevisionPreview({
    params: Promise.resolve(params),
    searchParams: props.searchParams,
  });
  // On a revision with language addresses the segment is a language, and
  // this route draws that language's home page (#301). Such a revision has
  // no page without a language, as on the public site (ADR-0061).
  if (siteLanguages(revision.definition).addressMode === "prefixed") {
    const found = revisionPreviewLanguagePage(
      revision,
      params.slug,
      homePageSlug,
      await props.searchParams,
    );
    if (found === null) notFound();
    return { revision, page: found.page, language: found };
  }
  const page = findPublicPage(revision.definition, params.slug);
  if (page === null) {
    notFound();
  }
  return { revision, page, language: null };
}

export async function generateMetadata(
  props: SitePagePreviewProps,
): Promise<Metadata> {
  const { revision, page, language } = await loadPagePreview(props);
  return {
    robots: { index: false, follow: false },
    ...(language === null
      ? pageRouteMetadata(revision.definition, page)
      : languagePageMetadata(
          revision.definition,
          language.language,
          page.id,
          installedPageComponentRegistry,
        )),
  };
}

export default async function SitePagePreviewPage(
  props: SitePagePreviewProps,
) {
  const { revision, page, language } = await loadPagePreview(props);
  if (language !== null) {
    return <PreviewLanguagePage revision={revision} found={language} />;
  }
  const links = buildRevisionPreviewLinks(revision, await props.searchParams);
  return (
    <>
      <PreviewProvenance revision={revision} />
      <SiteRenderer
        definition={revision.definition}
        page={page}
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
