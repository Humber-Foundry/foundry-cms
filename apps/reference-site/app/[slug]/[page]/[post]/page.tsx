import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { blogWord, languageView } from "@humber-foundry/site-definition";

import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import {
  languageBlogPostMetadata,
  publicLanguageBlogPost,
} from "@/src/public-language";
import {
  addressLanguage,
  languageHomeSegments,
  siteLanguages,
} from "@/src/site-languages";

import "../../../public.css";

/**
 * The blog post at `/<lang>/<blog word>/<slug>` of a `prefixed` site. See
 * ADR-0064.
 *
 * The first segment is the language. Its root layout (`app/[slug]/layout.tsx`)
 * sets `<html lang>` from it. The second segment is the blog word of that
 * language, and `<slug>` is the post's web address in that language. A post
 * that is not public, or not shown in that language, is not found. A
 * `single` site has no such address: its posts stay at `/blog/<slug>`.
 *
 * Every address is listed for prerendering, and no other is served, so each
 * post is a static file (ADR-0051).
 */
export const dynamicParams = false;

type LanguageBlogPostRouteProps = {
  params: Promise<{ slug: string; page: string; post: string }>;
};

async function loadLanguageBlogPost(props: LanguageBlogPostRouteProps) {
  const stored = await installedSite.application.queries.getPublishedSite();
  const { slug: segment, page: word, post: slug } = await props.params;
  const language = addressLanguage(siteLanguages(stored), segment);
  const found =
    language === null || word !== blogWord(stored, language)
      ? null
      : publicLanguageBlogPost(stored, language, slug);
  if (language === null || found === null) {
    notFound();
  }
  return { stored, language, ...found };
}

export async function generateMetadata(
  props: LanguageBlogPostRouteProps,
): Promise<Metadata> {
  const { stored, language, post } = await loadLanguageBlogPost(props);
  // The head reads the stored definition, so that it can leave each text
  // with no translation out of the meta tags (ADR-0062).
  return languageBlogPostMetadata(stored, language, post.id);
}

/**
 * Each language segment and its blog word, with each public post shown in
 * that language, at its web address in that language.
 *
 * Next.js may give this function the params of a parent segment. Then it
 * lists only the posts below that address. With none, it lists every
 * address itself, as `app/[slug]/[page]/page.tsx` does.
 */
export async function generateStaticParams({
  params,
}: {
  params: { slug?: string; page?: string };
}): Promise<Array<{ slug: string; page: string; post: string }>> {
  const stored = await installedSite.application.queries.getPublishedSite();
  const languages = siteLanguages(stored);
  if (languages.addressMode !== "prefixed") return [];
  return languageHomeSegments(languages).flatMap((segment) => {
    const language = addressLanguage(languages, segment);
    if (language === null) return [];
    const word = blogWord(stored, language);
    if (params.slug !== undefined && params.slug !== segment) return [];
    if (params.page !== undefined && params.page !== word) return [];
    return languageView(stored, language).definition.blog.posts
      .filter((post) => post.targetVisibility === "public")
      .map((post) => ({ slug: segment, page: word, post: post.slug }));
  });
}

export default async function LanguageBlogPostRoute(props: LanguageBlogPostRouteProps) {
  const { stored, language, post, publicLanguage } = await loadLanguageBlogPost(props);
  return (
    <>
      <PhotoFallback />
      <BlogPostRenderer
        definition={stored}
        post={post}
        language={language}
        publicLanguage={publicLanguage}
      />
      <PageViewBeacon />
    </>
  );
}
