import {
  mediaAssetIdFromPublishedPath,
  resolveMediaImageSrc,
  type MediaImageDelivery,
} from "@humber-foundry/site-definition";
import type { CSSProperties } from "react";

/**
 * One photo on a public page, a preview or the editor canvas.
 *
 * On the public site (published delivery), a gallery photo is drawn as a
 * `<picture>`. Its `<source>` names the photo by its gallery reference only.
 * The static copy step then replaces that reference with the photo's
 * responsive copies and gives the `<img>` the photo's real width and height
 * (ADR-0057). Without the copy step, the source and the image both load the
 * original, so the page still works. The picture has `display: contents`, so
 * it adds no box and the page CSS styles the `<img>` as before.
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
}>) {
  const shown = resolveMediaImageSrc(src, delivery, accessToken);
  const image = (
    <img
      className={className}
      style={style}
      src={shown}
      alt={alt}
      loading={loading === "lazy" ? "lazy" : undefined}
      decoding="async"
      width={width}
      height={height}
    />
  );
  if (delivery !== "published" || mediaAssetIdFromPublishedPath(src) === null) {
    return image;
  }
  return (
    <picture style={{ display: "contents" }}>
      <source srcSet={shown} sizes={sizes} />
      {image}
    </picture>
  );
}
