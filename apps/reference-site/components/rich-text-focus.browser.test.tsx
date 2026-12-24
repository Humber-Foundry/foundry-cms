import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createRichTextDocumentFromPlainText,
  serializeRichTextDocument,
  type SerializedRichTextDocument,
} from "@humber-foundry/site-definition";

import { RichTextEditor } from "./rich-text-editor";
import { clickRichText, helperFocusTimerMark } from "../src/test-support/rich-text-focus";

/**
 * Issue #505: a test that clicks in a rich-text body and presses keys at
 * once can lose the keys.
 *
 * When the body takes the focus, ProseMirror sets a 20 ms timer that
 * writes its own selection to the page. On a busy page the timer can run
 * late: after the arrow keys moved the caret in the page, and before the
 * `selectionchange` that tells ProseMirror of the move. After select all,
 * the timer then selects all the text again.
 *
 * These cases make that order happen every time, with two holds:
 * - Every timer the page sets is held, in the order it was set. On release
 *   each runs at its own due time, or at once when that time has passed,
 *   still in the order it was set. So the hold keeps every timer's order
 *   and due time, and the test does not break the order rule that
 *   `clickRichText` relies on. ProseMirror's focus timer is never held
 *   alone.
 * - The arrow keys' `selectionchange` is held while the page's caret has
 *   moved and ProseMirror still holds "all selected". A listener that
 *   captures the event on `window` runs before ProseMirror's own listener
 *   on `document`, and stops it there. After the timers ran, the event is
 *   sent again, and ProseMirror reads the page's selection as it is then.
 * The keys themselves are real key presses.
 *
 * The first case asserts the fault of the OLD sequence (a click, then the
 * keys at once) on purpose: it proves that the holds make the condition
 * happen. After this change no test helper uses that sequence; the second
 * case shows that `clickRichText` keeps the keys under the same holds.
 * The first case records ProseMirror's behaviour, not the product's. If it
 * fails after a ProseMirror update, the late timer may no longer write the
 * old selection: then check whether `clickRichText` is still needed. Its
 * failure is not a product fault.
 */

const startText = "Bring your notes.";
const start = serializeRichTextDocument(createRichTextDocumentFromPlainText(startText));

type BodyEditor = {
  state: { selection: { toJSON(): { type: string }; from: number; to: number } };
};

function editorOf(body: HTMLElement): BodyEditor {
  const editor = (body as HTMLElement & { editor?: unknown }).editor;
  if (editor === undefined || editor === null) throw new Error("no editor on the rich-text body");
  return editor as BodyEditor;
}

/** ProseMirror's selection, as "type from..to". */
function proseMirrorSelection(body: HTMLElement): string {
  const selection = editorOf(body).state.selection;
  return `${selection.toJSON().type} ${selection.from}..${selection.to}`;
}

/** The page's caret offset in the body's text, or null when it is not a caret there. */
function pageCaret(body: HTMLElement): number | null {
  const selection = body.ownerDocument.getSelection();
  if (selection === null || selection.anchorNode === null || !selection.isCollapsed) return null;
  if (!body.contains(selection.anchorNode)) return null;
  return selection.anchorOffset;
}

const frameLimit = 300;
const waitLimitMs = 3_000;

/**
 * Waits for animation frames until `check` is true. The wait ends at the
 * first of two limits: 300 frames, or 3 s on the `performance.now` clock.
 * The clock limit is needed because frames come slowly on a busy machine.
 * Then 300 frames can take longer than the test's own limit, and the test
 * ends with "Test timed out" in place of the wait's name. The clock is
 * never read from the timers, which `holdTimers` holds. With 3 s for one
 * wait, a failed wait reports its name well inside the test's limit.
 */
async function framesUntil(name: string, check: () => boolean, condition: string): Promise<void> {
  const start = performance.now();
  let frames = 0;
  for (;;) {
    if (check()) return;
    const elapsed = performance.now() - start;
    if (frames >= frameLimit || elapsed >= waitLimitMs) {
      expect(
        check(),
        `${name}: still waiting for ${condition}, after ${frames} frames / ${Math.round(elapsed)} ms ` +
          `(limit ${frameLimit} frames or ${waitLimitMs} ms)`,
      ).toBe(true);
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    frames += 1;
  }
}

type HeldTimer = { id: number; setAt: number; delay: number; helper: boolean; run: () => void };

/**
 * Holds every timer that this page sets until `release`. Then each runs at
 * the time it was set for, or at once when that time has passed, in the
 * order it was set. No held timer is dropped, and `clearTimeout` on a held
 * timer removes it, as it would remove a real one.
 */
function holdTimers() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const held: HeldTimer[] = [];
  let nextId = -1;
  let waiting = 0;
  const holdingSetTimeout = (handler: unknown, delay = 0, ...args: unknown[]): number => {
    const id = nextId;
    nextId -= 1;
    held.push({
      id,
      setAt: performance.now(),
      delay,
      helper: typeof handler === "function" && helperFocusTimerMark in handler,
      run: () => {
        if (typeof handler === "function") (handler as (...values: unknown[]) => void)(...args);
      },
    });
    return id;
  };
  const released = new Map<number, ReturnType<typeof setTimeout>>();
  const holdingClearTimeout = (id?: number): void => {
    const index = held.findIndex((timer) => timer.id === id);
    if (index >= 0) {
      held.splice(index, 1);
      return;
    }
    const real = id === undefined ? undefined : released.get(id);
    if (real !== undefined) {
      released.delete(id!);
      waiting -= 1;
      realClearTimeout(real);
      return;
    }
    realClearTimeout(id);
  };
  globalThis.setTimeout = holdingSetTimeout as unknown as typeof setTimeout;
  globalThis.clearTimeout = holdingClearTimeout as unknown as typeof clearTimeout;
  let isReleased = false;
  /**
   * Puts the page's own setTimeout back and sets every held timer again
   * for its own due time, in order. clearTimeout stays wrapped until
   * `restore`, so an id from the hold still clears its timer.
   */
  function release(): void {
    if (isReleased) return;
    isReleased = true;
    globalThis.setTimeout = realSetTimeout;
    const now = performance.now();
    for (const timer of held.splice(0)) {
      waiting += 1;
      const real = realSetTimeout(() => {
        released.delete(timer.id);
        waiting -= 1;
        timer.run();
      }, Math.max(0, timer.setAt + timer.delay - now));
      released.set(timer.id, real);
    }
  }
  return {
    /** Whether the helper's own focus timer is held now. */
    holdsHelperTimer: () => held.some((timer) => timer.helper),
    /** How many released timers have not run yet. */
    waiting: () => waiting,
    release,
    /** Releases the timers, and puts the page's own clearTimeout back. */
    restore(): void {
      release();
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

/**
 * Holds the arrow keys' `selectionchange` while the page's caret has moved
 * in the body and ProseMirror still holds "all selected".
 */
function holdArrowSelectionChanges(body: HTMLElement) {
  let armed = false;
  let stopped = 0;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") armed = true;
  };
  const onSelection = (event: Event) => {
    if (!armed || pageCaret(body) === null) return;
    if (editorOf(body).state.selection.toJSON().type !== "all") return;
    event.stopImmediatePropagation();
    stopped += 1;
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("selectionchange", onSelection, true);
  let released = false;
  return {
    stopped: () => stopped,
    /** Removes the listeners and sends the held event again. */
    release(): void {
      if (released) return;
      released = true;
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("selectionchange", onSelection, true);
      document.dispatchEvent(new Event("selectionchange"));
    },
  };
}

/** Waits for `work`, with the limits of `framesUntil`; ends at a named check. */
async function withinFrames(name: string, work: Promise<void>, condition: string): Promise<void> {
  let done = false;
  let failure: unknown = null;
  work.then(
    () => {
      done = true;
    },
    (error: unknown) => {
      failure = error;
      done = true;
    },
  );
  await framesUntil(name, () => done, condition);
  if (failure !== null) throw failure;
}

/** A parent that keeps the body's value, as a form does. */
function Host() {
  const [value, setValue] = useState<SerializedRichTextDocument>(start);
  return createElement(RichTextEditor, {
    id: "focus-body",
    label: "Body",
    describedBy: "focus-hint",
    value,
    invalid: false,
    disabled: false,
    onChange: setValue,
  });
}

const roots: Array<{ host: HTMLElement; root: Root }> = [];

async function openBody(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ host, root });
  flushSync(() => root.render(createElement(Host)));
  await framesUntil("body wait", () => {
    const body = host.querySelector<HTMLElement>(".ProseMirror");
    return body !== null && (body as HTMLElement & { editor?: unknown }).editor !== undefined;
  }, "the rich-text body with its editor");
  return host.querySelector<HTMLElement>(".ProseMirror")!;
}

// ControlOrMeta is Meta on macOS and Control elsewhere.
const keys = "{ControlOrMeta>}a{/ControlOrMeta}{ArrowLeft}{ArrowRight}{ArrowRight}";

/**
 * The one sequence of both cases. Only `focus` differs: the old click, or
 * `clickRichText`. Both cases use the same holds and the same release:
 * - the timers are released when the keys are done, or earlier when the
 *   helper's own timer is held. `clickRichText` marks that timer
 *   (`helperFocusTimerMark`), and it cannot go on to the keys before that
 *   timer runs. Every timer is held either way; only this release reads
 *   the mark. So with the old click the timers run after
 *   the keys, and with the helper they run before them. That is the one
 *   place where the two cases differ in time, and it comes from the
 *   helper's own wait;
 * - when every released timer has run, the held `selectionchange` is sent
 *   again.
 * Returns ProseMirror's selection at the end.
 */
async function keysWithLateFocusTimer(
  body: HTMLElement,
  focus: (body: HTMLElement) => Promise<void>,
): Promise<string> {
  const timers = holdTimers();
  const selectionChanges = holdArrowSelectionChanges(body);
  try {
    let caretAfterKeys: number | null | undefined;
    const sequence = (async () => {
      await focus(body);
      await userEvent.keyboard(keys);
      caretAfterKeys = pageCaret(body);
    })();
    await framesUntil(
      "trigger wait",
      () => caretAfterKeys !== undefined || timers.holdsHelperTimer(),
      "the keys to finish, or a held timer with the helper's mark",
    );
    timers.release();
    await withinFrames(
      "sequence wait",
      sequence,
      "the click and the keys to finish, after the release of the page's timers",
    );
    // The keys reached the page: its caret is two characters in.
    expect(caretAfterKeys, "the page's caret after the arrow keys").toBe(2);
    await framesUntil(
      "selectionchange wait",
      () => selectionChanges.stopped() > 0,
      "a held selectionchange of the arrow keys",
    );
    await framesUntil("timer wait", () => timers.waiting() === 0, "every released timer to run");
    selectionChanges.release();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return proseMirrorSelection(body);
  } finally {
    timers.restore();
    selectionChanges.release();
  }
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  try {
    for (const { host, root } of roots.splice(0)) {
      flushSync(() => root.unmount());
      host.remove();
    }
  } finally {
    vi.restoreAllMocks();
  }
});

describe("keys right after a click in a rich-text body, when ProseMirror's focus timer runs late (#505)", () => {
  it("the old sequence, a click and then the keys at once, loses the arrow keys (ProseMirror's behaviour)", async () => {
    const body = await openBody();
    const selection = await keysWithLateFocusTimer(body, (target) => userEvent.click(target));
    // This records ProseMirror's behaviour, not the product's: its late
    // focus timer wrote the old "all selected" over the arrow keys.
    expect(
      selection,
      "ProseMirror's selection after its late focus timer. If this fails after a ProseMirror " +
        "update, the late timer may no longer write the old selection: check whether " +
        "clickRichText is still needed. This is not a product fault.",
    ).toBe("all 0..19");
  });

  it("clickRichText waits for the focus timer, so the arrow keys move the caret", async () => {
    const body = await openBody();
    await keysWithLateFocusTimer(body, clickRichText);
    await framesUntil(
      "caret wait",
      () => proseMirrorSelection(body) === "text 3..3",
      "ProseMirror's caret two characters into the text (text 3..3)",
    );
    expect(pageCaret(body), "the page's caret two characters into the text").toBe(2);
  });
});
