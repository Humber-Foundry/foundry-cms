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
 * If focus was in `container`, focus moves to the note when `unavailable`
 * becomes true. If focus was somewhere else on the page at the reading, or
 * moved there after it, it stays there.
 *
 * Put `note` on the note, with `tabIndex={-1}`. `container` is the element
 * that holds the whole form: the heading, the fields and the note.
 */
export function useStatusNote(
  unavailable: boolean,
  container: RefObject<HTMLElement | null>,
) {
  const note = useRef<HTMLParagraphElement | null>(null);
  const focusNote = useRef(false);

  const readFocus = useCallback(() => {
    focusNote.current =
      container.current?.contains(document.activeElement) ?? false;
  }, [container]);

  useEffect(() => {
    if (!unavailable || !focusNote.current) return;
    focusNote.current = false;
    // The visitor may have moved focus to another part of the page since the
    // reading, for example while a send was on its way. Focus stays there.
    const active = document.activeElement;
    const movedAway =
      active !== null &&
      active !== document.body &&
      !(container.current?.contains(active) ?? false);
    if (movedAway) return;
    note.current?.focus();
  }, [container, unavailable]);

  return { note, readFocus };
}
