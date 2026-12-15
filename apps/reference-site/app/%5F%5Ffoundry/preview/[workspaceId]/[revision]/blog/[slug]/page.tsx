import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { languageView } from "@humber-foundry/site-definition";

import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { PreviewLanguage } from "@/components/preview-language-page";
import { PreviewProvenance } from "@/components/preview-provenance";
import { installedPageComponentRegistry } from "@/foundry/page-components";
import {
  blogPostMetadata,
  findBlogPost,
} from "@/src/blog-post-page";
import {
  buildRevisionPreviewLinks,
  loadRevisionPreview,
} from "@/src/revision-preview-page";
import { dashboardLanguage } from "@/src/dashboard-language";
import { siteLanguages } from "@/src/site-languages";

import "../../../../../../public.css";
import "../../preview.css";

export const dynamic = "force-dynamic";

type BlogPostPreviewProps = {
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

async function loadPostPreview(props: BlogPostPreviewProps) {
  const params = await props.params;
  const revision = await loadRevisionPreview({
    params: Promise.resolve(params),
    searchParams: props.searchParams,
  });
  const post = findBlogPost(revision.definition, params.slug);
  if (post === null) {
    notFound();
  }
  return { revision, post };
}

export async function generateMetadata(
  props: BlogPostPreviewProps,
): Promise<Metadata> {
  const { revision, post } = await loadPostPreview(props);
  return {
    robots: { index: false, follow: false },
    ...blogPostMetadata(revision.definition, post),
  };
}

export default async function BlogPostPreviewPage(
  props: BlogPostPreviewProps,
) {
  const { revision, post } = await loadPostPreview(props);
  // The blog has no language addresses yet (#302), so a post is in the
  // default language. On a revision with language addresses, the post is
  // drawn on the default-language view, so a navigation item to a page not
  // shown in that language is left out, and every page link goes to the
  // default-language page of this preview. The post carries the default
  // language, and the panel the dashboard language (ADR-0064).
  const languages = siteLanguages(revision.definition);
  const prefixed = languages.addressMode === "prefixed";
  const links = buildRevisionPreviewLinks(
    revision,
    await props.searchParams,
    prefixed ? languages.default : undefined,
  );
  const definition = prefixed
    ? languageView(
        revision.definition,
        languages.default,
        installedPageComponentRegistry,
      ).definition
    : revision.definition;
  const drawnPost = (
    <BlogPostRenderer
      definition={definition}
      post={post}
      preview
      homeHref={links.homeHref}
      blogHref={links.blogHref}
      pageHref={links.pageHref}
      mediaDelivery="authenticated"
      mediaAccessToken={links.accessToken}
    />
  );
  return (
    <>
      <PreviewProvenance
        revision={revision}
        heading="Exact saved post preview"
        showMcpReview={false}
        lang={prefixed ? dashboardLanguage : undefined}
      />
      {prefixed ? (
        <PreviewLanguage language={languages.default}>{drawnPost}</PreviewLanguage>
      ) : (
        drawnPost
      )}
    </>
  );
}
