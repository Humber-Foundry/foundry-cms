import type { Metadata } from "next";
import type { ReactNode } from "react";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";

export const metadata: Metadata = rootMetadata;

/** A root layout. See ADR-0053. The preview addresses name no language yet; issue #301 adds them. */
export default function PreviewLayout({ children }: { children: ReactNode }) {
  return <DefaultLanguageDocument>{children}</DefaultLanguageDocument>;
}
