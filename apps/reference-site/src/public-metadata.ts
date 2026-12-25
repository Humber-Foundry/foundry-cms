import type { Metadata } from "next";

import type { ResolvedSeo } from "@humber-foundry/site-definition";

export type PublicMetadataOptions = Readonly<{
  siteName: string;
  /**
   * `article` for one blog post, `website` for everything else. Open Graph
   * uses it to decide how a link preview is laid out.
   */
  kind: "article" | "website";
  /** `article:published_time`, for a post with a full date (ADR-0077). */
  publishedTime?: string;
}>;

/**
 * The share image of one route as Open Graph and Twitter take it, or
 * `undefined` when there is none. An empty alt is no description, so the tag
 * is left off rather than published empty. The home hero fallback carries no
 * alt text of its own.
 */
export function shareImages(
  seo: ResolvedSeo,
): Array<{ url: string; alt?: string }> | undefined {
  return seo.shareImage === null
    ? undefined
    : [
        seo.shareImage.alt.trim() === ""
          ? { url: seo.shareImage.url }
          : { url: seo.shareImage.url, alt: seo.shareImage.alt },
      ];
}

/**
 * Turn one route's resolved SEO values into the Next.js metadata that becomes
 * the page's `<title>`, description, canonical link, and Open Graph and
 * Twitter tags.
 *
 * This function adds no fallbacks of its own. Every blank has already been
 * filled by `resolve*Seo` in the site-definition package, so the same values
 * reach the page head, the link preview and any future channel.
 */
export function publicMetadata(
  seo: ResolvedSeo,
  { siteName, kind, publishedTime }: PublicMetadataOptions,
): Metadata {
  const images = shareImages(seo);

  return {
    title: seo.title,
    description: seo.description,
    ...(seo.keywords.length === 0 ? {} : { keywords: [...seo.keywords] }),
    ...(seo.canonicalUrl === null
      ? {}
      : {
          // Next resolves any relative metadata address against this base.
          // Every address here is already absolute, so the base only keeps
          // Next from warning and guessing a localhost origin.
          metadataBase: new URL(new URL(seo.canonicalUrl).origin),
          alternates: { canonical: seo.canonicalUrl },
        }),
    openGraph: {
      type: kind,
      ...(publishedTime === undefined ? {} : { publishedTime }),
      siteName,
      title: seo.title,
      description: seo.description,
      ...(seo.canonicalUrl === null ? {} : { url: seo.canonicalUrl }),
      ...(images === undefined ? {} : { images }),
    },
    twitter: {
      card: images === undefined ? "summary" : "summary_large_image",
      title: seo.title,
      description: seo.description,
      ...(images === undefined ? {} : { images }),
    },
  };
}
