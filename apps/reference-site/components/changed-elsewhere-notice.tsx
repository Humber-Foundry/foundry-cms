"use client";

import { forwardRef, type FocusEvent } from "react";

/**
 * The message on a text that another tab's save changed while the text had
 * the caret, with a button that loads the other tab's text (#427). The
 * canvas texts (`InlineText`), the rich-text editor and the side panel's
 * text fields show it. The words are plain English, because the dashboard
 * is English only (spec #291, decision 10).
 */
export const changedElsewhereMessage = "Another tab changed this text.";
export const otherTabTextButtonLabel = "Use the other tab's text";

/**
 * Whether the focus goes to one of `elements` or into one of them: a text
 * and its message's button count as one place. The canvas is in a frame,
 * and a node there is not an `instanceof Node` of the editor page, so this
 * checks the node type instead.
 */
export function focusStaysIn(
  next: EventTarget | null,
  ...elements: Array<Node | null | undefined>
): boolean {
  if (
    typeof next !== "object" ||
    next === null ||
    typeof (next as Partial<Node>).nodeType !== "number"
  ) {
    return false;
  }
  return elements.some((element) => element?.contains(next as Node) === true);
}

/**
 * A polite status region for screen readers, hidden on screen. It is always
 * there and empty while there is nothing to say, so a screen reader reads
 * `text` once, when it appears or changes. It goes before the text, so a
 * screen reader reads the warning first, and the marks after a text
 * ("needs French") stay next to it. A page field also uses it for the
 * message about a text the draft refused (#485).
 */
export function FieldAnnouncer({ text }: { text: string }) {
  return (
    <span
      className="changed-elsewhere-announcer"
      role="status"
      aria-live="polite"
    >
      {text}
    </span>
  );
}

/** Reads the "changed in another tab" message once, when it appears. */
export function ChangedElsewhereAnnouncer({ shown }: { shown: boolean }) {
  return <FieldAnnouncer text={shown ? changedElsewhereMessage : ""} />;
}

/**
 * The message on screen, with its button, after the text. The status region
 * above reads the message to a screen reader, so the words here are hidden
 * from it, and the button is not.
 *
 * A mouse press on the button does not take the focus: the caret stays in
 * the text until the owner chooses. An owner who uses the keyboard can move
 * the focus to the button with Tab. `onButtonBlur` tells the text where the focus went
 * from the button.
 */
export const ChangedElsewhereNotice = forwardRef<
  HTMLSpanElement,
  {
    onUseOtherTabText(): void;
    onButtonBlur?(event: FocusEvent<HTMLButtonElement>): void;
    /**
     * True while the text is locked. The button is then not on the page at
     * all, so it is not in the tab order and screen readers do not read it
     * (#462, the orchestrator's ruling).
     */
    locked?: boolean;
  }
>(function ChangedElsewhereNotice({ onUseOtherTabText, onButtonBlur, locked = false }, ref) {
  return (
    <span
      ref={ref}
      className="changed-elsewhere-notice"
      data-changed-elsewhere=""
    >
      <span aria-hidden="true">{changedElsewhereMessage}</span>
      {locked ? null : (
        <>
          {" "}
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onBlur={onButtonBlur}
            onClick={(event) => {
              // Some canvas texts are inside real links. The press must not
              // follow the link or reach the section under it.
              event.preventDefault();
              event.stopPropagation();
              onUseOtherTabText();
            }}
          >
            {otherTabTextButtonLabel}
          </button>
        </>
      )}
    </span>
  );
});
