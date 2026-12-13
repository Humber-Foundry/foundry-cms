import { photoFallbackScript } from "@/src/photo-fallback";

/**
 * The inline photo fallback script for one public page. See
 * `src/photo-fallback.ts` and ADR-0057.
 *
 * A public page route renders it before any other content, so it runs before
 * the first photo loads.
 */
export function PhotoFallback() {
  return <script dangerouslySetInnerHTML={{ __html: photoFallbackScript }} />;
}
