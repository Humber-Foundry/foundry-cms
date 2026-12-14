import { createElement, type ReactNode } from "react";

/**
 * Helpers that mark a text with its language when it is not in the page
 * language: default-language text for a missing translation, and English
 * product strings on a page in a language the product does not ship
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

/** One part of an accessible name, with the language its text is in. */
export type NamePart = Readonly<{ id: string; text: string; lang?: string }>;

/**
 * The accessible name of an element whose name has parts in more than one
 * language. An `aria-label` cannot carry `lang`, so the element gets
 * `aria-labelledby` with one hidden element for each part, and each hidden
 * element carries its own `lang`.
 *
 * - `props` go on the element.
 * - `labels` are the hidden elements. Pass them as extra children of the
 *   element.
 *
 * When no part has a language, `props` is `aria-label` with `label`, and
 * `labels` is empty. The element then has the same `aria-label` and no
 * extra children.
 */
export function languageMarkedName(
  label: string,
  parts: ReadonlyArray<NamePart>,
): Readonly<{
  props: { "aria-label"?: string; "aria-labelledby"?: string };
  labels: ReactNode[];
}> {
  if (parts.every((part) => part.lang === undefined)) {
    return { props: { "aria-label": label }, labels: [] };
  }
  return {
    props: { "aria-labelledby": parts.map((part) => part.id).join(" ") },
    labels: parts.map((part) =>
      createElement(
        "span",
        { key: part.id, id: part.id, hidden: true, ...langAttribute(part.lang) },
        part.text,
      ),
    ),
  };
}
