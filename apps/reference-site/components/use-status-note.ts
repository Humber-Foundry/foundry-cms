"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * The one status note of a public form, and where focus goes when the form
 * says that it is not available.
 *
 * The note is in the page from the first render, and only its text changes.
 * A screen reader announces a change to the text of a live region that is
 * already in the page. It does not reliably announce a live region that is
 * added with its text already in it.
 *
 * When the form says that it is not available, it removes its fields. Call
 * `readFocus` before that state change, while the fields still have focus.
 * If focus was in `form`, focus moves to the note when `unavailable` becomes
 * true. If focus was somewhere else on the page, it stays there.
 *
 * Put `note` on the note, with `tabIndex={-1}`. `form` is the element that
 * holds the whole form.
 */
export function useStatusNote(
  unavailable: boolean,
  form: RefObject<HTMLElement | null>,
) {
  const note = useRef<HTMLParagraphElement | null>(null);
  const focusNote = useRef(false);

  const readFocus = useCallback(() => {
    focusNote.current = form.current?.contains(document.activeElement) ?? false;
  }, [form]);

  useEffect(() => {
    if (!unavailable || !focusNote.current) return;
    focusNote.current = false;
    note.current?.focus();
  }, [unavailable]);

  return { note, readFocus };
}
