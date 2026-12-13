/**
 * Shared by TypeScript renderers and the Node static copy step. Keep this
 * module free of runtime imports, so the copy step can load it in plain Node.
 *
 * The published photo set is not here. It is `siteDefinitionMediaAssetIds` in
 * media-references.ts, which reads the language views. The copy step reads
 * that set from the build (ADR-0056).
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
