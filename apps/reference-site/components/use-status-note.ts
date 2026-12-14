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
 * becomes true. If focus was somewhere else on the page, it stays there.
 *
 * The visitor can leave the form between `readFocus` and the state change,
 * for example while a send is on its way. A press or a focus outside
 * `container` in that time cancels the move. Focus then stays where the
 * visitor put it, also when that is the page itself.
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
  const stopWatching = useRef<(() => void) | null>(null);

  /** Cancels the move to the note, and stops watching the page. */
  const cancelMove = useCallback(() => {
    focusNote.current = false;
    stopWatching.current?.();
    stopWatching.current = null;
  }, []);

  const readFocus = useCallback(() => {
    cancelMove();
    const form = container.current;
    if (form === null || !form.contains(document.activeElement)) return;
    focusNote.current = true;
    const leave = (event: Event) => {
      if (event.target instanceof Node && form.contains(event.target)) return;
      cancelMove();
    };
    // Capture listeners hear a press or a focus anywhere on the page.
    const listening = { capture: true, passive: true };
    document.addEventListener("pointerdown", leave, listening);
    document.addEventListener("focusin", leave, listening);
    stopWatching.current = () => {
      document.removeEventListener("pointerdown", leave, true);
      document.removeEventListener("focusin", leave, true);
    };
  }, [cancelMove, container]);

  useEffect(() => {
    if (!unavailable || !focusNote.current) return;
    cancelMove();
    note.current?.focus();
  }, [cancelMove, unavailable]);

  // Stop watching the page when the form is removed.
  useEffect(() => cancelMove, [cancelMove]);

  return { note, readFocus };
}
