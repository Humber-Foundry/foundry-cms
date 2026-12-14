import type {
  OutOfDateTranslation,
  RichTextDocument,
  TranslationText,
} from "@humber-foundry/site-definition";

import { RichTextRenderer } from "./rich-text-renderer";

/**
 * The words of the out-of-date mark, for example "English changed — check
 * this" (spec #291 section 4.3).
 */
export function outOfDateLabel(defaultLanguageName: string): string {
  return `${defaultLanguageName} changed — check this`;
}

function TextOf({ value }: { value: TranslationText }) {
  return typeof value === "string" ? (
    <p className="translation-check-text">{value === "" ? "(empty)" : value}</p>
  ) : (
    <div className="translation-check-text translation-check-rich">
      <RichTextRenderer document={value as RichTextDocument} mediaDelivery="authenticated" />
    </div>
  );
}

/**
 * The check of one out-of-date translation (decision 14): the old
 * default-language text the translation was written against, and the new
 * one, side by side. "Still correct" keeps the translation and stores the new
 * default-language text as its `basis`. Editing the translation does the same.
 */
export function TranslationCheck({
  id,
  check,
  defaultLanguageName,
  disabled,
  onStillCorrect,
}: {
  id?: string;
  check: OutOfDateTranslation;
  /** The name of the default language, such as "English". */
  defaultLanguageName: string;
  disabled: boolean;
  onStillCorrect(): void;
}) {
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
          <TextOf value={check.basis} />
        </div>
        <div className="translation-check-side">
          <p className="translation-check-label">New {defaultLanguageName}</p>
          <TextOf value={check.current} />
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
