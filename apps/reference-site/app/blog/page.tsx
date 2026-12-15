import type { Metadata } from "next";
import { notFound } from "next/navigation";

import {
  resolveBlogIndexSeo,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { BlogIndex } from "@/components/blog-index";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import { installedSite } from "@/foundry/site-definition.server";
import { BlogFooter, SiteHeader } from "@/foundry/site-shell";
import { publicMetadata } from "@/src/public-metadata";

import "../public.css";

/**
 * The blog of a `single` site. A `prefixed` site has a blog in each language
 * at `/<lang>/<blog word>` and no `/blog` (#302, ADR-0065).
 */
async function loadSingleSiteBlog(): Promise<SiteDefinition> {
  const definition = await installedSite.application.queries.getPublishedSite();
  if (definition.site.languages.addressMode === "prefixed") {
    notFound();
  }
  return definition;
}

export async function generateMetadata(): Promise<Metadata> {
  const definition = await loadSingleSiteBlog();
  return publicMetadata(resolveBlogIndexSeo(definition), {
    siteName: definition.site.name,
    kind: "website",
  });
}

export default async function BlogPage() {
  const definition = await loadSingleSiteBlog();
  return (
    <div className="site-canvas">
      <PhotoFallback />
      <SiteHeader definition={definition} />
      <BlogIndex definition={definition} />
      <BlogFooter definition={definition} />
      <PageViewBeacon />
    </div>
  );
}
