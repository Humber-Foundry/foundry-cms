import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  blogWord,
  homePageSlug,
  languageView,
} from "@humber-foundry/site-definition";

import { LanguageBlogIndex } from "@/components/blog-index";
import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import {
  languageBlogIndexMetadata,
  languagePageMetadata,
  publicLanguageBlogIndex,
  publicLanguageRoutePage,
} from "@/src/public-language";
import {
  addressLanguage,
  languageHomeSegments,
  publicPageAddress,
  siteLanguages,
} from "@/src/site-languages";

import "../../public.css";

/**
 * The page at `/<lang>/<slug>` of a `prefixed` site. See ADR-0053 and
 * ADR-0061.
 *
 * The first segment is the language. Its root layout (`app/[slug]/layout.tsx`)
 * sets `<html lang>` from it. `<slug>` is the page's web address in that
 * language. The page is drawn from the language view, so a page that is not
 * shown in that language is not found. A `single` site has no such address.
 *
 * When `<slug>` is the blog word of the language, this is the blog index of
 * that language at `/<lang>/<blog word>` (#302, ADR-0065). A blog word is
 * never the web address of a page in its language, so the two never meet.
 *
 * Every address is listed for prerendering, and no other is served, so each
 * page is a static file (ADR-0051).
 */
export const dynamicParams = false;

type LanguagePageRouteProps = {
  params: Promise<{ slug: string; page: string }>;
};

async function loadLanguageRoute(props: LanguagePageRouteProps) {
  const stored = await installedSite.application.queries.getPublishedSite();
  const { slug: segment, page } = await props.params;
  const address = publicPageAddress(siteLanguages(stored), [segment, page]);
  if (address === null || address.kind !== "page" || !address.prefixed) {
    notFound();
  }
  const { language, slug } = address;
  if (slug === blogWord(stored, language)) {
    const blog = publicLanguageBlogIndex(stored, language);
    if (blog === null) {
      notFound();
    }
    return { kind: "blog" as const, stored, language, ...blog };
  }
  const found = publicLanguageRoutePage(stored, language, slug, installedSite.pageComponents);
  if (found === null) {
    notFound();
  }
  return { kind: "page" as const, stored, ...found };
}

export async function generateMetadata(
  props: LanguagePageRouteProps,
): Promise<Metadata> {
  const route = await loadLanguageRoute(props);
  // The head needs the stored definition, not the language view: it must
  // see which texts have no translation, so that it can leave them out of
  // the meta tags (ADR-0062).
  return route.kind === "blog"
    ? languageBlogIndexMetadata(route.stored, route.language)
    : languagePageMetadata(
        route.stored,
        route.language,
        route.page.id,
        installedSite.pageComponents,
      );
}

/**
 * Each language segment with each page below the home page that is shown
 * in that language, at its web address in that language, then the blog
 * word of that language.
 *
 * Next.js gives this function the params of the `[slug]` layout, not the
 * params that `app/[slug]/page.tsx` lists. That layout lists none, so this
 * function lists the language segment too.
 */
export async function generateStaticParams(): Promise<
  Array<{ slug: string; page: string }>
> {
  const stored = await installedSite.application.queries.getPublishedSite();
  const languages = siteLanguages(stored);
  if (languages.addressMode !== "prefixed") return [];
  return languageHomeSegments(languages).flatMap((segment) => {
    const language = addressLanguage(languages, segment);
    if (language === null) return [];
    // A web address is never registered text, so the view needs no registry.
    return [
      ...languageView(stored, language).definition.pages
        .filter((page) => page.slug !== homePageSlug)
        .map((page) => ({ slug: segment, page: page.slug })),
      { slug: segment, page: blogWord(stored, language) },
    ];
  });
}

export default async function LanguagePageRoute(props: LanguagePageRouteProps) {
  const route = await loadLanguageRoute(props);
  return (
    <>
      <PhotoFallback />
      {route.kind === "blog" ? (
        <LanguageBlogIndex
          definition={route.definition}
          language={route.language}
          publicLanguage={route.publicLanguage}
        />
      ) : (
        <SiteRenderer
          definition={route.definition}
          page={route.page}
          language={route.language}
          publicLanguage={route.publicLanguage}
        />
      )}
      <PageViewBeacon />
    </>
  );
}
