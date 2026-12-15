import {
  languageName,
  type OutOfDateTranslation,
  type RichTextDocument,
  type TranslationText,
} from "@humber-foundry/site-definition";

import { RichTextRenderer } from "./rich-text-renderer";

/**
 * The words of the out-of-date mark, for example "English changed — check
 * this" (spec #291 section 4.3).
 */
export function outOfDateLabel(defaultLanguageName: string): string {
  return `${defaultLanguageName} changed — check this`;
}

/**
 * The words of the mark on a translation that was not checked against any
 * default-language text (#391). Such a translation is never shown as up to
 * date.
 */
export const notCheckedLabel = "Not checked yet — check this";

/**
 * The mark of one translation to check: `notCheckedLabel` when it has no
 * `basis`, else the out-of-date mark (`outOfDateLabel`).
 */
export function translationCheckLabel(
  defaultLanguageName: string,
  check: Pick<OutOfDateTranslation, "basis">,
): string {
  return check.basis === undefined
    ? notCheckedLabel
    : outOfDateLabel(defaultLanguageName);
}

/**
 * One default-language text. `lang` is the default language's tag, so a
 * screen reader reads it in that language. The labels around it stay in
 * English, the dashboard's language (decision 10).
 */
function TextOf({ value, lang }: { value: TranslationText; lang: string }) {
  return typeof value === "string" ? (
    <p className="translation-check-text" lang={lang}>
      {value === "" ? "(empty)" : value}
    </p>
  ) : (
    <div className="translation-check-text translation-check-rich" lang={lang}>
      <RichTextRenderer document={value as RichTextDocument} mediaDelivery="authenticated" />
    </div>
  );
}

/**
 * The check of one out-of-date translation (decision 14): the old
 * default-language text the translation was written against, and the new
 * one, side by side. "Still correct" keeps the translation and stores the new
 * default-language text as its `basis`. Editing the translation does the same.
 * A translation with no `basis` was not checked against any default-language
 * text (#391): the old side says "Not checked yet".
 */
export function TranslationCheck({
  id,
  check,
  defaultLanguage,
  disabled,
  onStillCorrect,
}: {
  id?: string;
  check: OutOfDateTranslation;
  /** The default language's BCP 47 tag, such as `en`. */
  defaultLanguage: string;
  disabled: boolean;
  onStillCorrect(): void;
}) {
  const defaultLanguageName = languageName(defaultLanguage);
  return (
    <div
      className="translation-check"
      id={id}
      role="group"
      aria-label={`What changed in the ${defaultLanguageName} text`}
    >
      <div className="translation-check-texts">
        <div className="translation-check-side">
          <p className="translation-check-label">Old {defaultLanguageName}</p>
          {check.basis === undefined ? (
            <p className="translation-check-text">Not checked yet</p>
          ) : (
            <TextOf value={check.basis} lang={defaultLanguage} />
          )}
        </div>
        <div className="translation-check-side">
          <p className="translation-check-label">New {defaultLanguageName}</p>
          <TextOf value={check.current} lang={defaultLanguage} />
        </div>
      </div>
      <button
        type="button"
        className="copy-button translation-check-confirm"
        disabled={disabled}
        onClick={(event) => {
          event.preventDefault();
          onStillCorrect();
        }}
      >
        <span aria-hidden="true">✓</span> Still correct
      </button>
    </div>
  );
}
