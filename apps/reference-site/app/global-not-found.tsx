import type { Metadata } from "next";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";
import SiteNotFound from "@/components/site-not-found";

export const metadata: Metadata = rootMetadata;

/**
 * The page for an address no route matches. The app has one root layout per
 * top-level route, so no single layout can draw this page (ADR-0053). It is
 * in the default language. The static copy step writes it as `404.html`.
 */
export default function GlobalNotFound() {
  return (
    <DefaultLanguageDocument>
      <SiteNotFound />
    </DefaultLanguageDocument>
  );
}
