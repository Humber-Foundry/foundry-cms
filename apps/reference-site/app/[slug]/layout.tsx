import type { Metadata } from "next";
import type { ReactNode } from "react";

import { RootDocument, rootMetadata } from "@/components/root-document";
import { installedSite } from "@/foundry/site-definition.server";
import { documentLanguage, siteLanguages } from "@/src/site-languages";

export const metadata: Metadata = rootMetadata;

/**
 * The root layout of every address with one segment. See ADR-0053.
 *
 * In `single` mode the segment is a page slug, so the document language is
 * the default language. In `prefixed` mode the segment is a language, and
 * `/<lang>/` gets `<html lang="<lang>">`. The layout reads its own segment,
 * so the language is fixed at build time and the page stays a static file.
 */
export default async function SegmentLayout({
  children,
  params,
}: Readonly<{ children: ReactNode; params: Promise<{ slug: string }> }>) {
  const definition = await installedSite.application.queries.getPublishedSite();
  const { slug } = await params;
  return (
    <RootDocument lang={documentLanguage(siteLanguages(definition), slug)}>
      {children}
    </RootDocument>
  );
}
