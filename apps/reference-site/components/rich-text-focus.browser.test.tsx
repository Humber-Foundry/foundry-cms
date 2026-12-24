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
import { clickRichText } from "../src/test-support/rich-text-focus";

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
 * The held timers are released at the first of two moments, the same in
 * both cases, and the release does not look at the helper:
 * - the arrow keys have moved the page's caret to its target while
 *   ProseMirror still holds "all selected": the keys came first;
 * - 1 s after the focus, when no key has reached the body: the sequence
 *   waits for a timer before its keys. The 1 s is measured with the real
 *   `setTimeout`, saved before the hold.
 * Each case then asserts the order it got: the old sequence sends a key
 * before the release, and `clickRichText` sends none.
 *
 * Case 2 also needs one condition before it can prove anything: when the
 * click ends, ProseMirror must already have the focus and the page's
 * selection. The test notes this at the end of `userEvent.click`, before
 * any other task runs. If the selection did not match then, the helper's
 * own selection check would retry, and that retry is a held timer too. It
 * would hold the keys until the release even with no focus-timer wait, so
 * the case could not tell the two apart. Then case 2 fails at its own
 * check, and does not pass by chance. The click must also end before the
 * release; else a held timer could run before that note.
 *
 * The first case asserts the fault of the OLD sequence (a click, then the
 * keys at once) on purpose: it proves that the holds make the condition
 * happen. No test helper uses that sequence; the second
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
  view: {
    hasFocus(): boolean;
    posAtDOM(node: Node, offset: number): number;
    state: { selection: { anchor: number; head: number } };
  };
};

function editorOf(body: HTMLElement): BodyEditor {
  const editor = (body as HTMLElement & { editor?: unknown }).editor;
  if (editor === undefined || editor === null) throw new Error("no editor on the rich-text body");
  return editor as BodyEditor;
}

/**
 * Whether ProseMirror has the focus and the same selection as the page.
 * This is the test's own copy of the check that `clickRichText` makes.
 */
function selectionsMatch(body: HTMLElement): boolean {
  const view = editorOf(body).view;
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
 * The shared `waitFor` is not used here: its pause between tries is a
 * `setTimeout`, which `holdTimers` holds.
 */
async function framesUntil(
  name: string,
  check: () => boolean,
  condition: string | (() => string),
): Promise<void> {
  const start = performance.now();
  let frames = 0;
  for (;;) {
    if (check()) return;
    const elapsed = performance.now() - start;
    if (frames >= frameLimit || elapsed >= waitLimitMs) {
      expect(
        check(),
        `${name}: still waiting for ${typeof condition === "string" ? condition : condition()}, after ${frames} frames / ${Math.round(elapsed)} ms ` +
          `(limit ${frameLimit} frames or ${waitLimitMs} ms)`,
      ).toBe(true);
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    frames += 1;
  }
}

type HeldTimer = { id: number; setAt: number; delay: number; run: () => void };

/**
 * Holds every timer that this page sets until `release`. Then each runs at
 * the time it was set for, or at once when that time has passed, in the
 * order it was set. No held timer is dropped before `restore`, and
 * `clearTimeout` on a held timer removes it, as it would remove a real one.
 * After the release, each new timer goes straight to the real
 * `setTimeout`, with its own delay and in its own order; the hold only
 * notes its id until it runs. `restore` cancels every timer that has not
 * run: held, released or set after the release. So no timer of this test
 * runs in the next one.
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
      run: () => {
        if (typeof handler === "function") (handler as (...values: unknown[]) => void)(...args);
      },
    });
    return id;
  };
  const released = new Map<number, ReturnType<typeof setTimeout>>();
  // Timers set after the release, by their real ids, until they run.
  const tracked = new Set<ReturnType<typeof setTimeout>>();
  const trackingSetTimeout = (handler: unknown, delay?: number, ...args: unknown[]) => {
    // The same delay and arguments go to the real setTimeout. Only the
    // callback is wrapped, to remove the id when it runs.
    const real: ReturnType<typeof setTimeout> = realSetTimeout(
      (...values: unknown[]) => {
        tracked.delete(real);
        if (typeof handler === "function") (handler as (...values: unknown[]) => void)(...values);
      },
      delay,
      ...args,
    );
    tracked.add(real);
    return real;
  };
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
    if (id !== undefined) tracked.delete(id as unknown as ReturnType<typeof setTimeout>);
    realClearTimeout(id);
  };
  globalThis.setTimeout = holdingSetTimeout as unknown as typeof setTimeout;
  globalThis.clearTimeout = holdingClearTimeout as unknown as typeof clearTimeout;
  let isReleased = false;
  /**
   * Sets every held timer again for its own due time, in order. New timers
   * then go to the real setTimeout through `trackingSetTimeout`.
   * clearTimeout stays wrapped until `restore`, so an id from the hold
   * still clears its timer.
   */
  function release(): void {
    if (isReleased) return;
    isReleased = true;
    globalThis.setTimeout = trackingSetTimeout as unknown as typeof setTimeout;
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
    /** Whether `release` has run. */
    isReleased: () => isReleased,
    /** How many released timers have not run yet. */
    waiting: () => waiting,
    release,
    /**
     * Cancels every timer that has not run: the held ones, the released
     * ones that wait for their due time, and the ones set after the
     * release. Only then puts the page's own setTimeout and clearTimeout
     * back, so the ids of the hold work until the end.
     */
    restore(): void {
      held.splice(0);
      for (const real of released.values()) realClearTimeout(real);
      waiting -= released.size;
      released.clear();
      for (const real of tracked) realClearTimeout(real);
      tracked.clear();
      isReleased = true;
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

/**
 * Holds the arrow keys' `selectionchange` while the page's caret has moved
 * in the body and ProseMirror still holds "all selected". Calls
 * `onCaretAtTarget` when a held event finds the page's caret at the keys'
 * target.
 */
function holdArrowSelectionChanges(body: HTMLElement, onCaretAtTarget: () => void) {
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
    if (pageCaret(body) === caretTarget) onCaretAtTarget();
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
/** The page's caret offset after the keys: two characters in. */
const caretTarget = 2;
/** With no key in this time after the focus, the held timers are released. */
const noKeyReleaseMs = 1_000;

/** What happened in one sequence, on the `performance.now` clock. */
type SequenceRecord = {
  focusAt: number | undefined;
  firstKeyAt: number | undefined;
  releasedAt: number | undefined;
  /** "keys": the caret reached its target first; "no key": 1 s with no key. */
  releasedBy: "keys" | "no key" | undefined;
  /** When the first `userEvent.click` ended, and whether the selections matched then. */
  clickEndedAt: number | undefined;
  selectionsMatchedAtClickEnd: boolean | undefined;
  /** ProseMirror's selection at the end. */
  selection: string;
};

function describeRecord(record: Omit<SequenceRecord, "selection">): string {
  const at = (value: number | undefined) => (value === undefined ? "never" : `${value.toFixed(1)} ms`);
  return (
    `focus at ${at(record.focusAt)}, first key at ${at(record.firstKeyAt)}, ` +
    `release at ${at(record.releasedAt)} by ${record.releasedBy ?? "nothing"}, ` +
    `click end at ${at(record.clickEndedAt)} with selections ` +
    `${record.selectionsMatchedAtClickEnd === undefined ? "not checked" : record.selectionsMatchedAtClickEnd ? "matching" : "not matching"}`
  );
}

/**
 * The one sequence of both cases. Only `focus` differs: the old click, or
 * `clickRichText`. Both cases use the same holds and the same release,
 * which does not look at the helper (see the comment at the top). When
 * every released timer has run, the held `selectionchange` is sent again.
 * Returns the record of the sequence.
 */
async function keysWithLateFocusTimer(
  body: HTMLElement,
  focus: (body: HTMLElement) => Promise<void>,
): Promise<SequenceRecord> {
  // Saved before the hold: the 1 s with no key is measured on real time.
  const unheldSetTimeout = globalThis.setTimeout;
  const unheldClearTimeout = globalThis.clearTimeout;
  const record: Omit<SequenceRecord, "selection"> = {
    focusAt: undefined,
    firstKeyAt: undefined,
    releasedAt: undefined,
    releasedBy: undefined,
    clickEndedAt: undefined,
    selectionsMatchedAtClickEnd: undefined,
  };
  // Notes, at the end of the first click, whether ProseMirror already has
  // the page's selection. The check runs in the same task as the click's
  // end, before any timer or event, so it sees what a check by the code
  // after the click would see. The spy only observes; vi.restoreAllMocks
  // in afterEach removes it.
  const click = userEvent.click.bind(userEvent);
  vi.spyOn(userEvent, "click").mockImplementation(async (...args: Parameters<typeof userEvent.click>) => {
    await click(...args);
    if (record.clickEndedAt === undefined) {
      record.clickEndedAt = performance.now();
      record.selectionsMatchedAtClickEnd = selectionsMatch(body);
    }
  });
  const timers = holdTimers();
  const releaseBy = (reason: "keys" | "no key") => {
    if (timers.isReleased()) return;
    record.releasedAt = performance.now();
    record.releasedBy = reason;
    timers.release();
  };
  const selectionChanges = holdArrowSelectionChanges(body, () => releaseBy("keys"));
  let noKeyTimer: ReturnType<typeof setTimeout> | undefined;
  const onFocus = () => {
    if (record.focusAt !== undefined) return;
    record.focusAt = performance.now();
    noKeyTimer = unheldSetTimeout(() => {
      if (record.firstKeyAt === undefined) releaseBy("no key");
    }, noKeyReleaseMs);
  };
  const onKey = (event: KeyboardEvent) => {
    if (record.firstKeyAt === undefined && event.target instanceof Node && body.contains(event.target)) {
      record.firstKeyAt = performance.now();
    }
  };
  body.addEventListener("focus", onFocus);
  window.addEventListener("keydown", onKey, true);
  try {
    const sequence = (async () => {
      await focus(body);
      await userEvent.keyboard(keys);
    })();
    await framesUntil("focus wait", () => record.focusAt !== undefined, "the focus in the rich-text body");
    await framesUntil(
      "release wait",
      () => timers.isReleased(),
      () =>
        `the page's caret at ${caretTarget} while ProseMirror holds "all", or ${noKeyReleaseMs} ms ` +
        `after the focus with no key (${describeRecord(record)})`,
    );
    await withinFrames(
      "sequence wait",
      sequence,
      "the click and the keys to finish, after the release of the page's timers",
    );
    await framesUntil("timer wait", () => timers.waiting() === 0, "every released timer to run");
    selectionChanges.release();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return { ...record, selection: proseMirrorSelection(body) };
  } finally {
    if (noKeyTimer !== undefined) unheldClearTimeout(noKeyTimer);
    body.removeEventListener("focus", onFocus);
    window.removeEventListener("keydown", onKey, true);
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
    const record = await keysWithLateFocusTimer(body, (target) => userEvent.click(target));
    // The keys came before the release: the focus timer ran after them.
    // If the first key needs more than 1 s under load, this check fails.
    // Then find the cause; do not raise the 1 s.
    expect(
      record.releasedBy === "keys" && record.firstKeyAt !== undefined && record.firstKeyAt < record.releasedAt!,
      `a key before the focus timer has run (${describeRecord(record)})`,
    ).toBe(true);
    // This records ProseMirror's behaviour, not the product's: its late
    // focus timer wrote the old "all selected" over the arrow keys.
    expect(
      record.selection,
      "ProseMirror's selection after its late focus timer. If this fails after a ProseMirror " +
        "update, the late timer may no longer write the old selection: check whether " +
        "clickRichText is still needed. This is not a product fault.",
    ).toBe("all 0..19");
  });

  it("clickRichText waits for the focus timer, so the arrow keys move the caret", async () => {
    const body = await openBody();
    const record = await keysWithLateFocusTimer(body, clickRichText);
    // A click that ends after the release is too slow for this proof: then
    // a held timer could run before the check at its end. The 1 s stays.
    expect(
      record.clickEndedAt !== undefined &&
        record.releasedAt !== undefined &&
        record.clickEndedAt < record.releasedAt,
      `the click ended before the held timers were released (${describeRecord(record)})`,
    ).toBe(true);
    expect(
      record.selectionsMatchedAtClickEnd,
      "the selection already matched at the end of the click, so only the focus-timer wait can hold " +
        `the keys (${describeRecord(record)})`,
    ).toBe(true);
    expect(
      record.releasedBy === "no key" &&
        (record.firstKeyAt === undefined || record.firstKeyAt > record.releasedAt!),
      `no key before the focus timer has run (${describeRecord(record)})`,
    ).toBe(true);
    await framesUntil(
      "caret wait",
      () => proseMirrorSelection(body) === "text 3..3",
      () => `ProseMirror's caret two characters into the text (text 3..3; now ${proseMirrorSelection(body)})`,
    );
    expect(pageCaret(body), "the page's caret two characters into the text").toBe(caretTarget);
  });
});
