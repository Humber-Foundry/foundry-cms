import type { SiteDefinition } from "./index";

export function mediaAssetIdFromPublishedPath(src: string): string | null;
export function siteDefinitionMediaAssetIds(
  definition: SiteDefinition,
): ReadonlySet<string>;
