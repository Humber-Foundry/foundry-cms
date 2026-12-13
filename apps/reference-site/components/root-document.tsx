import type { Metadata } from "next";
import type { ReactNode } from "react";

import { installedSite } from "@/foundry/site-definition.server";
import { siteLanguages } from "@/src/site-languages";

import "../app/globals.css";

/**
 * The `<html>` and `<body>` of every page. See ADR-0053.
 *
 * The app has no single root layout. Each top-level route has its own root
 * layout, and each one renders this component with the language of its
 * pages. So the language of an address can set `<html lang>` on a static
 * file, which one shared root layout cannot do.
 */
export function RootDocument({
  lang,
  children,
}: Readonly<{ lang: string; children: ReactNode }>) {
  return (
    <html lang={lang}>
      <body>{children}</body>
    </html>
  );
}

/** The metadata every root layout starts from. A page can replace it. */
export const rootMetadata: Metadata = {
  title: "Foundry CMS",
  description: "A schema-bound website powered by Foundry CMS.",
};

/**
 * The document of a route whose addresses name no language: the home page at
 * `/`, the blog and the preview. Its `lang` is the site's default language.
 */
export async function DefaultLanguageDocument({
  children,
}: Readonly<{ children: ReactNode }>) {
  const definition = await installedSite.application.queries.getPublishedSite();
  return (
    <RootDocument lang={siteLanguages(definition).default}>
      {children}
    </RootDocument>
  );
}
