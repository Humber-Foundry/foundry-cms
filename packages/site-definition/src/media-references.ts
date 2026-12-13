import type { SiteDefinition, Translations } from "./index";
import { languageView } from "./languages";
import { publishedMediaPath } from "./seo";
import { mediaAssetIdFromPublishedPath } from "./media-references-core.mjs";

export { mediaAssetIdFromPublishedPath } from "./media-references-core.mjs";

/**
 * The published photo set: every gallery photo that some site language shows.
 * It is the union, over every site language, of the photos in
 * `languageView(definition, language)`. So it follows what pages render, with
 * no rule of its own about translations, hidden sections or languages
 * (ADR-0056).
 *
 * In one language view, a photo counts when it is placed as a media
 * occurrence, chosen for a page-component image field, or is the main image,
 * thumbnail or an inline image of a published blog post. Every page counts,
 * not only the home page (ADR-0026). An unpublished post does not count
 * (ADR-0013). A translation's `basis` never counts, because no view holds it.
 *
 * This is the only source of the set. The static copy step reads it from the
 * build, and the public media route serves only these photos. A view that
 * cannot be made throws, so a build stops with the reason. The validator
 * refuses such a definition, so a saved draft never makes one.
 */
export function siteDefinitionMediaAssetIds(
  definition: SiteDefinition,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const language of definition.site.languages.available) {
    collectViewPhotos(languageView(definition, language).definition, ids);
  }
  return ids;
}

/**
 * The referenced photo set: every gallery photo the stored definition still
 * refers to, whether or not a language shows it now (ADR-0056).
 *
 * The published photo set answers "which photos can the public see?". This
 * set answers "which photos does the site still use?". So it also holds a
 * photo in a section or page that every language hides, and a photo in the
 * `value` of any translation. A hidden section can be shown again later, so
 * its photo must not be deleted.
 *
 * It holds, for every page and every post, published or not:
 *
 * - each placed occurrence and each photo in a page's sections;
 * - each page's share image (`seo.shareImage`);
 * - each post's main image, share image and body photos;
 * - each photo in the `value` of a translation, in any language.
 *
 * A translation's `basis` does not count: it is a copy of old
 * default-language text, not a use.
 *
 * The photo delete check and the editors' photo access use this set. It
 * never makes a language view, so it cannot fail on a definition.
 */
export function siteDefinitionReferencedMediaAssetIds(
  definition: SiteDefinition,
): ReadonlySet<string> {
  const ids = new Set<string>();
  collectTranslatedPhotos(definition.site.translations, ids);
  for (const page of definition.pages) {
    for (const occurrence of page.media ?? []) {
      ids.add(occurrence.asset.assetId);
    }
    collectMediaAssetIds(page.sections, ids);
    collectMediaAssetIds(page.seo?.shareImage, ids);
    collectTranslatedPhotos(page.translations, ids);
  }
  for (const post of definition.blog.posts) {
    collectMediaAssetIds(post.mainImage, ids);
    collectMediaAssetIds(post.seo.shareImage, ids);
    collectMediaAssetIds(post.body, ids);
    collectTranslatedPhotos(post.translations, ids);
  }
  return ids;
}

/** The photos in the `value` of each translation. Never the `basis`. */
function collectTranslatedPhotos(
  translations: Translations | undefined,
  into: Set<string>,
): void {
  for (const entries of Object.values(translations ?? {})) {
    for (const { value } of Object.values(entries)) {
      collectMediaAssetIds(value, into);
    }
  }
}

/** The photos one plain, one-language view shows. */
function collectViewPhotos(view: SiteDefinition, into: Set<string>): void {
  for (const page of view.pages) {
    for (const occurrence of page.media ?? []) {
      into.add(occurrence.asset.assetId);
    }
    collectMediaAssetIds(page.sections, into);
  }
  for (const post of view.blog.posts) {
    if (post.targetVisibility !== "public") continue;
    collectMediaAssetIds(post.mainImage, into);
    collectMediaAssetIds(post.seo.shareImage, into);
    collectMediaAssetIds(post.body, into);
  }
}

function collectMediaAssetIds(value: unknown, into: Set<string>): void {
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

/** The value an image field stores when the owner picks a gallery photo. */
export function mediaImageSrc(assetId: string): string {
  return publishedMediaPath(assetId);
}

/**
 * The asset id an image address names, whether it is stored as the site path
 * `/api/media/<assetId>` or as that path made absolute against the site's
 * canonical origin, `https://example.com/api/media/<assetId>`. A campaign
 * stores its images absolute so an email can load them, so the served set is
 * found from the absolute form here; any other address is not a gallery
 * reference and returns null.
 */
export function mediaAssetIdFromImageAddress(address: string): string | null {
  const direct = mediaAssetIdFromPublishedPath(address);
  if (direct !== null) return direct;
  try {
    return mediaAssetIdFromPublishedPath(new URL(address).pathname);
  } catch {
    return null;
  }
}

export type MediaImageDelivery = "authenticated" | "published";

/**
 * The address a renderer draws for one image field value. A gallery asset
 * reference resolves to the authenticated media route while editing or
 * previewing a draft, and to the public route once published; a static path or
 * external URL is drawn unchanged.
 */
export function resolveMediaImageSrc(
  src: string,
  delivery: MediaImageDelivery,
  accessToken?: string,
): string {
  const assetId = mediaAssetIdFromPublishedPath(src);
  if (assetId === null) return src;
  if (delivery === "authenticated") {
    const query = new URLSearchParams({
      assetId,
      accessToken: accessToken ?? "",
    });
    return `/api/foundry-cms/media?${query.toString()}`;
  }
  return publishedMediaPath(assetId);
}
