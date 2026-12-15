import type { Metadata } from "next";
import type { ReactNode } from "react";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";

export const metadata: Metadata = rootMetadata;

/**
 * A root layout. See ADR-0053.
 *
 * Its `<html lang>` is the default language of the published site. A layout
 * gets no query string, so it cannot check the preview capability or load
 * the revision a preview shows. A preview of a page in another language
 * puts that language on the element around the drawn site instead
 * (`PreviewLanguage`, ADR-0064).
 */
export default function PreviewLayout({ children }: { children: ReactNode }) {
  return <DefaultLanguageDocument>{children}</DefaultLanguageDocument>;
}
