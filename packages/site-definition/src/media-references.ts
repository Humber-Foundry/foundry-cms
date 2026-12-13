import { publishedMediaPath } from "./seo";
import { mediaAssetIdFromPublishedPath } from "./media-references-core.mjs";

export {
  mediaAssetIdFromPublishedPath,
  siteDefinitionMediaAssetIds,
} from "./media-references-core.mjs";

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
