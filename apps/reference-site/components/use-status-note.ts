"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * The one status note of a public form, and where focus goes when the form
 * removes its fields.
 *
 * The note is in the page from the first render, and only its text changes.
 * A screen reader announces a change to the text of a live region that is
 * already in the page. It does not reliably announce a live region that is
 * added with its text already in it.
 *
 * When the form says that it is not available, it removes its fields. Call
 * `beforeFieldsRemoved` just before that state change. If focus was in the
 * form, focus moves to the note when `fieldsRemoved` becomes true. If focus
 * was somewhere else on the page, it stays there.
 *
 * Put `note` on the note, with `tabIndex={-1}`. The note must be a direct
 * child of the element that holds the whole form.
 */
export function useStatusNote(fieldsRemoved: boolean) {
  const note = useRef<HTMLParagraphElement | null>(null);
  const focusNote = useRef(false);

  const beforeFieldsRemoved = useCallback(() => {
    const form = note.current?.parentElement;
    focusNote.current = form?.contains(document.activeElement) ?? false;
  }, []);

  useEffect(() => {
    if (!fieldsRemoved || !focusNote.current) return;
    focusNote.current = false;
    note.current?.focus();
  }, [fieldsRemoved]);

  return { note, beforeFieldsRemoved };
}
