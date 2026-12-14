import { createElement, type ReactNode } from "react";

import type { PublicLink } from "@/src/public-language";

/**
 * A link on the public site that may go to a page in another language.
 *
 * When the target page is in another language, the link carries `hreflang`
 * and shows the name of that language after its label, in that language:
 * "Équipe (English)" (spec #291 decision 8, ADR-0061).
 *
 * Otherwise it is the same `<a>` element the page drew before languages
 * existed, with the same props and children. This is a plain function, not a
 * component, and it sets no prop with no value, so the page data that
 * Next.js writes into a one-language page does not change (ADR-0061).
 */
export function publicLinkElement(
  link: PublicLink,
  children: ReadonlyArray<ReactNode>,
  options: Readonly<{ className?: string; key?: string }> = {},
): ReactNode {
  const props = {
    ...(options.key === undefined ? {} : { key: options.key }),
    ...(options.className === undefined ? {} : { className: options.className }),
    href: link.href,
    ...(link.hreflang === undefined ? {} : { hrefLang: link.hreflang }),
  };
  if (link.hreflang === undefined) {
    return createElement("a", props, ...children);
  }
  return createElement(
    "a",
    props,
    ...children,
    " (",
    createElement("span", { lang: link.hreflang }, link.languageName),
    ")",
  );
}

/**
 * A text in a `<span lang>` when `lang` names a language, else the text
 * unchanged. The renderer uses it for default-language text on a page in
 * another language (ADR-0061).
 */
export function languageMarkedText(lang: string | undefined, text: ReactNode): ReactNode {
  return lang === undefined ? text : createElement("span", { lang }, text);
}

/** The `lang` prop of an element, or no prop when `lang` is `undefined`. */
export function langAttribute(lang: string | undefined): { lang?: string } {
  return lang === undefined ? {} : { lang };
}
