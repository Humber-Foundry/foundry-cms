import {
  mediaAssetIdFromPublishedPath,
  resolveMediaImageSrc,
  type MediaImageDelivery,
} from "@humber-foundry/site-definition";
import type { CSSProperties } from "react";

import { langAttribute } from "./language-text";

/**
 * `sizes` values that more than one renderer uses. Each matches a layout in
 * `app/public.css`.
 */
export const photoSizes = Object.freeze({
  /** A blog article is at most 48rem wide. */
  blogArticle: "(max-width: 48rem) 100vw, 48rem",
  /** One of two columns, or the full width on a phone. */
  halfColumn: "(max-width: 760px) 100vw, 50vw",
});

/**
 * One photo on a public page, a preview or the editor canvas.
 *
 * On the public site (published delivery), a gallery photo is drawn as a
 * `<picture>`. Its `<source>` names the photo by its gallery reference only.
 * The static copy step then replaces that reference with the photo's
 * responsive copies and gives the `<img>` the photo's real width and height
 * (ADR-0057). Without the copy step, the source and the image both load the
 * original, so the page still works. When a copy fails to load, the page's
 * photo fallback script (`src/photo-fallback.ts`) loads the original. The
 * picture has `display: contents`, so it adds no box and the page CSS styles
 * the `<img>` as before.
 *
 * Every other image is a plain `<img>`: a draft preview reads the private
 * media route, and a bundled file or an outside address has no copies.
 *
 * `sizes` says how wide the photo shows on the page, so the browser can pick
 * the smallest copy that fills it. A photo loads lazily unless `loading` is
 * `"eager"`. Use `"eager"` only for a photo near the top of the page.
 */
export function SitePhoto({
  src,
  alt,
  delivery,
  accessToken,
  sizes,
  loading = "lazy",
  className,
  style,
  width,
  height,
  lang,
}: Readonly<{
  src: string;
  alt: string;
  delivery: MediaImageDelivery;
  accessToken?: string;
  sizes: string;
  loading?: "lazy" | "eager";
  className?: string;
  style?: CSSProperties;
  width?: number;
  height?: number;
  /**
   * The language of `alt`, when it is not the page language: the default
   * language, when the image description is a missing translation (ADR-0061).
   */
  lang?: string;
}>) {
  const resolvedSrc = resolveMediaImageSrc(src, delivery, accessToken);
  const image = (
    <img
      className={className}
      style={style}
      src={resolvedSrc}
      alt={alt}
      loading={loading === "lazy" ? "lazy" : undefined}
      decoding="async"
      width={width}
      height={height}
      {...langAttribute(lang)}
    />
  );
  if (delivery !== "published" || mediaAssetIdFromPublishedPath(src) === null) {
    return image;
  }
  return (
    <picture style={{ display: "contents" }}>
      <source srcSet={resolvedSrc} sizes={sizes} />
      {image}
    </picture>
  );
}
