"use client";

import { useCallback, useState } from "react";

import type { OutOfDateTranslation } from "@humber-foundry/site-definition";

import { notCheckedLabel, TranslationCheck } from "./translation-check";

/**
 * The language marks of one form field in a language that is not the
 * default (spec #291 sections 4.2 to 4.4). The page editor's field list and
 * the post composer use the same marks:
 *
 * - the out-of-date mark, such as "English changed — check this". It opens
 *   the old and the new default-language text side by side
 *   (`TranslationFieldCheck`);
 * - the missing-text mark, such as "needs French", with "Same in French".
 *
 * Each mark has an id made from the field path, so the field's control can
 * name it in `aria-describedby` (`translationMarkIds`).
 */
export function TranslationFieldMarks({
  path,
  check,
  checkOpen,
  onToggleCheck,
  outOfDateMark,
  missing,
  missingLabel,
  sameLabel,
  disabled,
  onSame,
}: {
  /** The field path. The ids of the marks start with it. */
  path: string;
  /** The out-of-date translation of this field, or `undefined`. */
  check: OutOfDateTranslation | undefined;
  /** Whether the old and the new default-language text are open. */
  checkOpen: boolean;
  onToggleCheck(): void;
  /**
   * The out-of-date mark, such as "English changed — check this". A
   * translation with no basis shows "Not checked yet — check this" in its
   * place, because no default-language text changed (#391).
   */
  outOfDateMark: string;
  /** Whether the field has no translation in the language shown. */
  missing: boolean;
  /** The missing-text mark, such as "needs French". */
  missingLabel: string;
  /** The action that keeps the default text, such as "Same in French". */
  sameLabel: string;
  disabled: boolean;
  onSame(): void;
}) {
  return (
    <>
      {check === undefined ? null : (
        <span className="editor-field-translation">
          <button
            type="button"
            className="check-translation-mark"
            id={`${path}-outofdate`}
            aria-expanded={checkOpen}
            aria-controls={`${path}-check`}
            onClick={(event) => {
              event.preventDefault();
              onToggleCheck();
            }}
          >
            <span aria-hidden="true">↻</span>{" "}
            {check.basis === undefined ? notCheckedLabel : outOfDateMark}
          </button>
        </span>
      )}
      {missing ? (
        <span className="editor-field-translation">
          <span className="needs-translation-mark" id={`${path}-missing`}>
            {missingLabel}
          </span>
          <button
            type="button"
            className="editor-field-same"
            disabled={disabled}
            onClick={(event) => {
              event.preventDefault();
              onSame();
            }}
          >
            {sameLabel}
          </button>
        </span>
      ) : null}
    </>
  );
}

/**
 * The old and the new default-language text of one out-of-date field, next
 * to the translation (decision 14). Shown only while the owner has opened
 * the mark.
 */
export function TranslationFieldCheck({
  path,
  check,
  open,
  defaultLanguage,
  disabled,
  onStillCorrect,
}: {
  path: string;
  check: OutOfDateTranslation | undefined;
  open: boolean;
  /** The default language's tag, such as `en`. */
  defaultLanguage: string;
  disabled: boolean;
  onStillCorrect(): void;
}) {
  if (!open || check === undefined) return null;
  return (
    <TranslationCheck
      id={`${path}-check`}
      check={check}
      defaultLanguage={defaultLanguage}
      disabled={disabled}
      onStillCorrect={onStillCorrect}
    />
  );
}

/**
 * The ids of the marks a field's control names in `aria-describedby`, in
 * the order a screen reader reads them: the missing-text mark, then the
 * out-of-date mark.
 */
export function translationMarkIds(
  path: string,
  missing: boolean,
  outOfDate: boolean,
): string[] {
  return [
    ...(missing ? [`${path}-missing`] : []),
    ...(outOfDate ? [`${path}-outofdate`] : []),
  ];
}

/**
 * The out-of-date fields whose old and new text the owner has opened, and
 * the action that opens or closes one.
 */
export function useOpenTranslationChecks(): Readonly<{
  openChecks: ReadonlySet<string>;
  toggleCheck(path: string): void;
}> {
  const [openChecks, setOpenChecks] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleCheck = useCallback((path: string) => {
    setOpenChecks((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);
  return { openChecks, toggleCheck };
}
