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
  const searchParams = await props.searchParams;
  const languages = siteLanguages(revision.definition);
  if (languages.addressMode !== "prefixed") {
    const links = buildRevisionPreviewLinks(revision, searchParams);
    return (
      <>
        <PostPreviewPanel revision={revision} />
        <PreviewPost
          definition={revision.definition}
          post={post}
          links={links}
        />
      </>
    );
  }
  // The public site serves each language's blog at its blog word (#302,
  // ADR-0065), but the preview keeps its own post route,
  // `…/blog/<stored slug>`, so the preview shows a post in the default
  // language. The post is drawn on the default-language view. A
  // navigation item to a page not shown in that language is left out. Every
  // page link goes to the default-language page of this preview. The post
  // carries the default language. The panel carries the dashboard language
  // (ADR-0064).
  const links = buildRevisionPreviewLinks(
    revision,
    searchParams,
    languages.default,
  );
  const view = languageView(
    revision.definition,
    languages.default,
    installedPageComponentRegistry,
  );
  return (
    <>
      <PostPreviewPanel revision={revision} lang={dashboardLanguage} />
      <PreviewLanguage language={languages.default}>
        <PreviewPost definition={view.definition} post={post} links={links} />
      </PreviewLanguage>
    </>
  );
}

type PreviewRevision = Awaited<ReturnType<typeof loadRevisionPreview>>;

function PostPreviewPanel({
  revision,
  lang,
}: {
  revision: PreviewRevision;
  lang?: string;
}) {
  return (
    <PreviewProvenance
      revision={revision}
      heading="Exact saved post preview"
      showMcpReview={false}
      lang={lang}
    />
  );
}

function PreviewPost({
  definition,
  post,
  links,
}: {
  definition: PreviewRevision["definition"];
  post: NonNullable<ReturnType<typeof findBlogPost>>;
  links: ReturnType<typeof buildRevisionPreviewLinks>;
}) {
  return (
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
}
