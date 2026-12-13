/**
 * Shared by TypeScript renderers and the Node static copy step. Keep this
 * module free of runtime imports so both use the same published-photo set.
 */

/** A stored gallery reference is a site-relative path, never an external URL. */
const publishedMediaPattern = /^\/api\/media\/([^/?#]+)$/u;

/** The asset id a published media path names, or null if it is not one. */
export function mediaAssetIdFromPublishedPath(src) {
  const match = publishedMediaPattern.exec(src);
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function collectMediaAssetIds(value, into) {
  if (typeof value === "string") {
    const assetId = mediaAssetIdFromPublishedPath(value);
    if (assetId !== null) into.add(assetId);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMediaAssetIds(item, into);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectMediaAssetIds(item, into);
  }
}

/**
 * Every gallery media asset the site references: photos placed as media
 * occurrences, photos chosen for a page-component image field, and the main
 * image, thumbnail and inline images of every published blog post. It also
 * includes the photos in the translated text of every page and every
 * published post (ADR-0056). It is the set copied into static public output
 * and allowed by the public media route; authenticated preview capabilities
 * cover this set for a draft definition.
 *
 * Every page contributes, not only the home page, so a photo placed on any
 * page keeps the asset servable and protected from deletion. See ADR-0026.
 *
 * Only published posts (`targetVisibility === "public"`) contribute, so an
 * unpublished post's photos are not made publicly serveable by its presence in
 * the stored definition. See ADR-0013.
 */
export function siteDefinitionMediaAssetIds(definition) {
  const ids = new Set();
  for (const page of definition.pages) {
    for (const occurrence of page.media ?? []) {
      ids.add(occurrence.asset.assetId);
    }
    collectMediaAssetIds(page.sections, ids);
    collectTranslatedMediaAssetIds(page.translations, ids);
  }
  for (const post of definition.blog?.posts ?? []) {
    if (post.targetVisibility !== "public") continue;
    collectMediaAssetIds(post.mainImage, ids);
    collectMediaAssetIds(post.seo?.shareImage, ids);
    collectMediaAssetIds(post.body, ids);
    collectTranslatedMediaAssetIds(post.translations, ids);
  }
  return ids;
}

/**
 * The photos in the translated text of a page or post (ADR-0056). A
 * translated rich-text field can hold a photo that no default-language field
 * uses. Only the `value` counts: the `basis` is the default-language text the
 * translation was made from, and no page shows it. Site-level translations
 * are not read, because every site field is plain text and holds no photo.
 */
function collectTranslatedMediaAssetIds(translations, into) {
  if (typeof translations !== "object" || translations === null) return;
  for (const entries of Object.values(translations)) {
    if (typeof entries !== "object" || entries === null) continue;
    for (const entry of Object.values(entries)) {
      if (typeof entry === "object" && entry !== null) {
        collectMediaAssetIds(entry.value, into);
      }
    }
  }
}
