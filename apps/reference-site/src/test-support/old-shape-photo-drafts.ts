import type { SiteDefinition } from "@humber-foundry/site-definition";

import { withLegacyHomeShape } from "./legacy-site-definition-shape";
import siteWithPosts from "./single-language-site-with-posts.json";

/**
 * Stored drafts for the photo reads of #493. Each draft can hold one photo,
 * placed as the home page's hero, so a test can ask whether the draft still
 * uses it.
 *
 * - older: what a 1.6.0 release stored, one `home` object. The projection
 *   reads it.
 * - wrong shape: the `home` object with the current version. Only a
 *   hand-made row holds this. It cannot be read.
 * - refused: what a 1.7.0 release stored, with a page at `index`. Schema
 *   1.8.0 reserves that slug, so the projection refuses it. It cannot be read.
 * - no blog: a current-version draft whose pages can be read but that has
 *   no `blog`. Only a hand-made row holds this. Its photos cannot be listed.
 * - right shape: a current draft with the current shape.
 */
export type OldShapePhotoDraft = Readonly<{
  definition: Record<string, any>;
  schemaVersion: string;
}>;

export type OldShapePhotoDraftName =
  | "older"
  | "wrong shape"
  | "refused"
  | "no blog"
  | "right shape";

/** The home page's hero, holding the given photo. */
function heroOccurrence(assetId: string) {
  return {
    occurrenceId: "occurrence_home_hero",
    revision: 1,
    asset: {
      assetId,
      width: 100,
      height: 100,
      contentType: "image/png",
    },
    crop: null,
  };
}

export function oldShapePhotoDraft(
  name: OldShapePhotoDraftName,
  photoAssetId?: string,
): OldShapePhotoDraft {
  const media = photoAssetId === undefined ? [] : [heroOccurrence(photoAssetId)];
  const current = structuredClone(siteWithPosts) as Record<string, any>;
  if (name === "older") {
    const stored = withLegacyHomeShape(current as unknown as SiteDefinition);
    stored.definitionVersion = "1.6.0";
    stored.schemaVersion = "1.6.0";
    delete stored.site.languages;
    stored.home.media = media;
    return { definition: stored, schemaVersion: "1.6.0" };
  }
  if (name === "wrong shape") {
    const stored = withLegacyHomeShape(current as unknown as SiteDefinition);
    stored.home.media = media;
    return { definition: stored, schemaVersion: current.schemaVersion };
  }
  if (name === "refused") {
    current.definitionVersion = "1.7.0";
    current.schemaVersion = "1.7.0";
    delete current.site.languages;
    current.pages[0].media = media;
    current.pages[1].slug = "index";
    return { definition: current, schemaVersion: "1.7.0" };
  }
  current.pages[0].media = media;
  if (name === "no blog") delete current.blog;
  return { definition: current, schemaVersion: current.schemaVersion };
}

/** Stored definition text that is not valid JSON: only a damaged row. */
export const malformedDefinitionJson = '{"schemaVersion": "1.8.0", "pages": [';
