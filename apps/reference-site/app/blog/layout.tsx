import type { Metadata } from "next";
import type { ReactNode } from "react";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";

export const metadata: Metadata = rootMetadata;

/** A root layout. See ADR-0053. The blog addresses name no language yet; issue #302 adds the language blog routes. */
export default function BlogLayout({ children }: { children: ReactNode }) {
  return <DefaultLanguageDocument>{children}</DefaultLanguageDocument>;
}
