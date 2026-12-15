import type { ReactNode } from "react";
import type { SiteDefinition, SitePage } from "@humber-foundry/site-definition";

import { SiteRenderer } from "@/components/site-renderer";
import { dashboardLanguage } from "@/src/dashboard-language";
import type { PublicLanguageContext } from "@/src/public-language";

import {
  PreviewProvenance,
  type PreviewProvenanceRevision,
} from "./preview-provenance";

import "./preview-language.css";

/**
 * The element that gives the drawn site its language inside a preview
 * (ADR-0064).
 *
 * A preview's `<html lang>` is the default language of the published site:
 * its root layout gets no query string, so it cannot load the revision. This
 * element carries the language of the page instead. It has
 * `display: contents` (`preview-language.css`), so it adds no box and the
 * page keeps its layout. A default-language text inside it keeps its own
 * `lang` mark.
 *
 * It wraps the drawn site only. The preview's own panel stays outside it and
 * carries the dashboard language itself, because `<html lang>` can be
 * another language.
 */
export function PreviewLanguage({
  language,
  children,
}: Readonly<{ language: string; children: ReactNode }>) {
  return (
    <div className="lh-preview-language" lang={language}>
      {children}
    </div>
  );
}

/**
 * What `PreviewLanguagePage` draws: the page that
 * `revisionPreviewLanguagePage` found, and the preview links it reads.
 */
export type PreviewLanguagePageFound = Readonly<{
  definition: SiteDefinition;
  page: SitePage;
  language: string;
  publicLanguage: PublicLanguageContext;
  links: Readonly<{
    accessToken: string | undefined;
    blogPostHref: (slug: string) => string;
  }>;
}>;

/**
 * One page of a revision with `prefixed` addresses, at
 * `/__foundry/preview/<workspaceId>/<revision>/<lang>/<slug>` (#301).
 */
export function PreviewLanguagePage({
  revision,
  found,
}: Readonly<{
  revision: PreviewProvenanceRevision;
  found: PreviewLanguagePageFound;
}>) {
  return (
    <>
      <PreviewProvenance revision={revision} lang={dashboardLanguage} />
      <PreviewLanguage language={found.language}>
        <SiteRenderer
          definition={found.definition}
          page={found.page}
          language={found.language}
          publicLanguage={found.publicLanguage}
          mediaDelivery="authenticated"
          mediaAccessToken={found.links.accessToken}
          blogPostHref={found.links.blogPostHref}
        />
      </PreviewLanguage>
    </>
  );
}
