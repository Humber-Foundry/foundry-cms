import {
  publishedMediaPath,
  type SiteMediaOccurrence,
} from "@humber-foundry/site-definition";
import type { ReactNode } from "react";

import { mediaCropStyle } from "./media-crop";
import { SitePhoto } from "./site-photo";

export function MediaOccurrence({
  occurrence,
  className,
  children,
  delivery = "authenticated",
  accessToken,
  loading = "lazy",
}: {
  occurrence: SiteMediaOccurrence;
  className?: string;
  children?: ReactNode;
  delivery?: "authenticated" | "published";
  accessToken?: string;
  /** `"eager"` only for the photo at the top of the page. */
  loading?: "lazy" | "eager";
}) {
  const crop =
    occurrence.crop === null
      ? undefined
      : mediaCropStyle(occurrence.crop, occurrence.asset);
  return (
    <figure
      className={className}
      data-media-occurrence={occurrence.occurrenceId}
    >
      <div className="media-crop-frame" style={crop?.frame}>
        <SitePhoto
          src={publishedMediaPath(occurrence.asset.assetId)}
          alt=""
          delivery={delivery}
          accessToken={accessToken}
          // The photo is at most as wide as the window. A crop shows part of
          // a wider image, so the browser needs a copy that much wider.
          sizes={`${Math.ceil(100 / (occurrence.crop?.width ?? 1))}vw`}
          loading={loading}
          style={crop?.image}
          width={occurrence.asset.width}
          height={occurrence.asset.height}
        />
      </div>
      {children}
    </figure>
  );
}
