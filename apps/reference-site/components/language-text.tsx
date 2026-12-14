import { createElement, type ReactNode } from "react";

/**
 * Helpers that mark default-language text on a page in another language
 * (ADR-0061). Each one sets nothing when there is no language, so the page
 * data of a one-language page does not change.
 */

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

/**
 * The language of each owner text of a component that is not in the page
 * language: the default language, for a missing translation (ADR-0061).
 * `Key` names the component's text props.
 */
export type TextLanguages<Key extends string> = Readonly<Partial<Record<Key, string>>>;
