import type { Metadata } from "next";
import type { ReactNode } from "react";

import { DefaultLanguageDocument, rootMetadata } from "@/components/root-document";

export const metadata: Metadata = rootMetadata;

/** A root layout. See ADR-0053. The home page at `/` is in the default language. */
export default function HomeLayout({ children }: { children: ReactNode }) {
  return <DefaultLanguageDocument>{children}</DefaultLanguageDocument>;
}
