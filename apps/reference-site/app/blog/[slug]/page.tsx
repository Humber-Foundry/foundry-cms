import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import {
  blogPostMetadata,
  findPublicBlogPost,
} from "@/src/blog-post-page";
import { installedSite } from "@/foundry/site-definition.server";

import "../../public.css";

type BlogPostPageProps = {
  params: Promise<{ slug: string }>;
};

/**
 * A post of a `single` site. A `prefixed` site serves its posts at
 * `/<lang>/<blog word>/<slug>` and none at `/blog/<slug>` (#302, ADR-0064).
 */
async function loadPost(props: BlogPostPageProps) {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  const { slug } = await props.params;
  const post =
    definition.site.languages.addressMode === "prefixed"
      ? null
      : findPublicBlogPost(definition, slug);
  if (post === null) {
    notFound();
  }
  return { definition, post };
}

export async function generateMetadata(
  props: BlogPostPageProps,
): Promise<Metadata> {
  const { definition, post } = await loadPost(props);
  return blogPostMetadata(definition, post);
}

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  if (definition.site.languages.addressMode === "prefixed") return [];
  return definition.blog.posts
    .filter((post) => post.targetVisibility === "public")
    .map((post) => ({ slug: post.slug }));
}

export default async function BlogPostPage(props: BlogPostPageProps) {
  const { definition, post } = await loadPost(props);
  return (
    <>
      <PhotoFallback />
      <BlogPostRenderer definition={definition} post={post} />
      <PageViewBeacon />
    </>
  );
}
