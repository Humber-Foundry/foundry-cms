import type { ReactNode } from "react";

import type { PublicLink } from "@/src/public-language";

/**
 * A link on the public site that may go to a page in another language.
 *
 * When the target page is in another language, the link carries `hreflang`
 * and shows the name of that language after its label, in that language:
 * "Équipe (English)" (decision 8, ADR-0061). Otherwise it is a plain link.
 */
export function PublicLinkAnchor({
  link,
  className,
  children,
}: Readonly<{ link: PublicLink; className?: string; children: ReactNode }>) {
  return (
    <a className={className} href={link.href} hrefLang={link.hreflang}>
      {children}
      {link.hreflang === undefined ? null : (
        <>
          {" ("}
          <span lang={link.hreflang}>{link.languageName}</span>
          {")"}
        </>
      )}
    </a>
  );
}
