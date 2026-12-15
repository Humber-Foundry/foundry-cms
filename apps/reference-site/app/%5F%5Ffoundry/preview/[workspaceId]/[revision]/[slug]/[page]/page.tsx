import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { homePageSlug } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "@/foundry/page-components";
import { PreviewLanguagePage } from "@/components/preview-language-page";
import { languagePageMetadata } from "@/src/public-language";
import {
  loadRevisionPreview,
  revisionPreviewLanguagePage,
  type RevisionPreviewLinkParams,
} from "@/src/revision-preview-page";

import "../../../../../../public.css";
import "../../preview.css";

export const dynamic = "force-dynamic";

type LanguagePagePreviewProps = {
  params: Promise<{
    workspaceId: string;
    revision: string;
    slug: string;
    page: string;
  }>;
  searchParams: Promise<RevisionPreviewLinkParams>;
};

/**
 * The page at `/__foundry/preview/<workspaceId>/<revision>/<lang>/<slug>`
 * (spec #291 section 5.1, ADR-0064). It is the preview of the public page at
 * `/<lang>/<slug>` (ADR-0061).
 *
 * `loadRevisionPreview` checks the capability first, as on every preview
 * route (ADR-0029). The page is then looked up only inside that one
 * revision, in the language view of `<lang>`, by its web address in that
 * language. A revision with no language addresses has no such page, and
 * neither has a page that is not shown in `<lang>`.
 */
async function loadLanguagePagePreview(props: LanguagePagePreviewProps) {
  const params = await props.params;
  const revision = await loadRevisionPreview({
    params: Promise.resolve(params),
    searchParams: props.searchParams,
  });
  const found =
    params.page === homePageSlug
      ? null
      : revisionPreviewLanguagePage(
          revision,
          params.slug,
          params.page,
          await props.searchParams,
        );
  if (found === null) notFound();
  return { revision, found };
}

export async function generateMetadata(
  props: LanguagePagePreviewProps,
): Promise<Metadata> {
  const { revision, found } = await loadLanguagePagePreview(props);
  return {
    robots: { index: false, follow: false },
    ...languagePageMetadata(
      revision.definition,
      found.language,
      found.page.id,
      installedPageComponentRegistry,
    ),
  };
}

export default async function LanguagePagePreview(
  props: LanguagePagePreviewProps,
) {
  const { revision, found } = await loadLanguagePagePreview(props);
  return <PreviewLanguagePage revision={revision} found={found} />;
}
