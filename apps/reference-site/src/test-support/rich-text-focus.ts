import type { EditorView } from "@tiptap/pm/view";
import { userEvent } from "vitest/browser";

import { waitFor } from "./page-field-harness";

/**
 * Puts the focus in a rich-text body and waits until ProseMirror has taken
 * it, before a test presses any key (#505).
 *
 * When the body takes the focus, ProseMirror sets a 20 ms timer. When it
 * runs, it writes ProseMirror's own selection to the page if the page's
 * selection differs from the one ProseMirror last saw. Under load this
 * timer can run late: after a key press has moved the caret in the page,
 * and before the `selectionchange` that tells ProseMirror of the move.
 * Then the timer puts ProseMirror's older selection back, and the key is
 * lost. After select all, the whole text stays selected, and the next
 * letter replaces it.
 *
 * So the helpers here wait for two things before they return:
 * - ProseMirror's focus timer has run. ProseMirror gives no public sign of
 *   that. The helper sets a timer with the same delay, in the same window,
 *   after the focus. A browser runs timers of equal delay in the order they
 *   were set, so when the helper's timer runs, ProseMirror's has run, however
 *   late both are. This is an order, not a pause that hopes to be long
 *   enough. When the body already had the focus, ProseMirror sets no timer,
 *   and the wait does no harm.
 * - ProseMirror's selection is the page's selection.
 *
 * The timer must be set with the `setTimeout` that ProseMirror uses. That
 * is the global of the window where its code runs: this test page. A body
 * inside the canvas frame is also drawn from this page (the frame's content
 * is a React portal), so its ProseMirror code uses this page's timers too,
 * not the frame's.
 */

/** ProseMirror's focus timer delay (prosemirror-view, `handlers.focus`). */
const focusTimerDelay = 20;

/**
 * Marks the callback of the helper's own timer, so a test that holds the
 * page's timers can tell it from every other timer (#505).
 */
export const helperFocusTimerMark = Symbol("the rich-text focus helper's timer");

type RichTextBody = HTMLElement & { editor?: { view: EditorView } };

function viewOf(body: HTMLElement): EditorView {
  const view = (body as RichTextBody).editor?.view;
  if (view === undefined) throw new Error("the element is not a rich-text body");
  return view;
}

/** Whether ProseMirror has the focus and the same selection as the page. */
function selectionsAgree(body: HTMLElement): boolean {
  const view = viewOf(body);
  if (!view.hasFocus()) return false;
  const selection = body.ownerDocument.getSelection();
  if (selection === null || selection.anchorNode === null || selection.focusNode === null) {
    return false;
  }
  if (!body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return false;
  const { anchor, head } = view.state.selection;
  return (
    view.posAtDOM(selection.anchorNode, selection.anchorOffset) === anchor &&
    view.posAtDOM(selection.focusNode, selection.focusOffset) === head
  );
}

async function untilProseMirrorTookTheFocus(body: HTMLElement): Promise<void> {
  // Set after the focus, so it runs after ProseMirror's focus timer.
  await new Promise<void>((resolve) => {
    const afterFocusTimer = Object.assign(() => resolve(), { [helperFocusTimerMark]: true });
    globalThis.setTimeout(afterFocusTimer, focusTimerDelay);
  });
  await waitFor(() => selectionsAgree(body), "ProseMirror's selection to be the page's selection");
}

/** Clicks a rich-text body, as the Owner does, and waits until ProseMirror has taken the click. */
export async function clickRichText(body: HTMLElement): Promise<void> {
  await userEvent.click(body);
  await untilProseMirrorTookTheFocus(body);
}

/** Focuses a rich-text body by script, and waits until ProseMirror has taken the focus. */
export async function focusRichText(body: HTMLElement): Promise<void> {
  body.focus();
  await untilProseMirrorTookTheFocus(body);
}
