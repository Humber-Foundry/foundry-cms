"use client";

import { forwardRef } from "react";

/**
 * The message on a text that another tab's save changed while the text had
 * the caret, with a button that loads the other tab's text (#427). The
 * canvas texts (`InlineText`) and the rich-text editor show it. The words
 * are plain English, because the dashboard is English only (spec #291,
 * decision 10).
 */
export const changedElsewhereMessage = "Another tab changed this text.";
export const otherTabTextButtonLabel = "Use the other tab's text";

/**
 * The message and its button. A press on the button does not take the
 * focus, so the caret stays in the text until the owner chooses: the text
 * does not lose focus and does not send the owner's typing first.
 */
export const ChangedElsewhereNotice = forwardRef<
  HTMLSpanElement,
  { onUseOtherTabText(): void }
>(function ChangedElsewhereNotice({ onUseOtherTabText }, ref) {
  return (
    <span
      ref={ref}
      className="changed-elsewhere-notice"
      data-changed-elsewhere=""
      role="status"
    >
      {changedElsewhereMessage}{" "}
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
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
