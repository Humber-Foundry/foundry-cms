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
 * Whether a focus event's other element is a DOM node. The canvas is in a
 * frame, and a node there is not an `instanceof Node` of the editor page,
 * so this checks the node type instead.
 */
export function isDomNode(target: EventTarget | null): target is Node {
  return (
    typeof target === "object" &&
    target !== null &&
    typeof (target as Partial<Node>).nodeType === "number"
  );
}

/**
 * A polite status region for screen readers, hidden on screen. It is always
 * there and empty while there is nothing to say, so a screen reader reads
 * the message once, when it appears. It goes before the text, so the marks
 * after a text ("needs French") stay next to it.
 */
export function ChangedElsewhereAnnouncer({ shown }: { shown: boolean }) {
  return (
    <span
      className="changed-elsewhere-announcer"
      role="status"
      aria-live="polite"
    >
      {shown ? changedElsewhereMessage : ""}
    </span>
  );
}

/**
 * The message on screen, with its button, after the text. The status region
 * above reads the message to a screen reader, so the words here are hidden
 * from it, and the button is not.
 *
 * A mouse press on the button does not take the focus: the caret stays in
 * the text until the owner chooses. A keyboard owner can move the focus to
 * the button with Tab. `onButtonBlur` tells the text where the focus went
 * from the button.
 */
export const ChangedElsewhereNotice = forwardRef<
  HTMLSpanElement,
  {
    onUseOtherTabText(): void;
    onButtonBlur?(event: FocusEvent<HTMLButtonElement>): void;
  }
>(function ChangedElsewhereNotice({ onUseOtherTabText, onButtonBlur }, ref) {
  return (
    <span
      ref={ref}
      className="changed-elsewhere-notice"
      data-changed-elsewhere=""
    >
      <span aria-hidden="true">{changedElsewhereMessage}</span>{" "}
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
    </span>
  );
});
