// Types for the parts of `verify-prerendered-public-pages.mjs` that
// TypeScript tests import, so they do not get an implicit `any`.

import type { SiteDefinition } from "@humber-foundry/site-definition";

type SiteLanguages = SiteDefinition["site"]["languages"];

export function publishedSiteLanguages(definition: unknown): SiteLanguages;

export function publicHtmlFiles(
  definition: unknown,
  languages: SiteLanguages,
): Array<{ source: string; target: string }>;
