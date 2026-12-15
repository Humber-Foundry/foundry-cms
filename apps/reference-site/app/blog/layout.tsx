import type { Metadata } from "next";
import type { ReactNode } from "react";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";

export const metadata: Metadata = rootMetadata;

/**
 * A root layout. See ADR-0053. Only a `single` site serves `/blog`; the blog
 * of a `prefixed` site is at `/<lang>/<blog word>` (ADR-0064).
 */
export default function BlogLayout({ children }: { children: ReactNode }) {
  return <DefaultLanguageDocument>{children}</DefaultLanguageDocument>;
}
