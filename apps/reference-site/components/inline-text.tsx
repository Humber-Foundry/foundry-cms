"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { registerOverlayPortal } from "@puckeditor/core";

import {
  ChangedElsewhereAnnouncer,
  ChangedElsewhereNotice,
  FieldAnnouncer,
  focusStaysIn,
} from "./changed-elsewhere-notice";
import {
  canvasRefusedAfterLeavingMessage,
  canvasRefusedWhileTypingMessage,
  type RefusedText,
} from "../src/refused-text-messages";

/**
 * Where the canvas text with the caret puts its flush (#462). The editor
 * calls it just before a conflict locks the canvas, so typing not sent yet
 * goes into the draft first.
 */
export type CanvasTypingFlush = { current: (() => void) | null };

/**
 * The text to write into an editable text so that it shows `value` (#357).
 * The text shows with white-space: pre-wrap. There, a last line break does
 * not show. Chromium keeps one line break there as the end of the last line.
 * So a value that ends in a line break gets one more, and its empty last line
 * shows.
 */
function textForValue(value: string): string {
  return value.endsWith("\n") ? `${value}\n` : value;
}

/**
 * The value that an editable text shows. This is the text without the line
 * break at the end of the last line, which does not show.
 */
function valueFromText(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/**
 * The value of a text read with `innerText`: the text the Owner sees,
 * without the last line break. A single-line text stores no line breaks, so
 * a pasted line break becomes a space.
 */
function valueFromInnerText(text: string, multiline: boolean): string {
  const shown = valueFromText(text);
  return multiline ? shown : shown.replaceAll("\n", " ");
}

/**
 * A piece of the page's own text, editable where it stands.
 *
 * The section's real markup renders this span in place of the plain string, so
 * the owner clicks into the sentence and types — the page is the editor. The
 * element is uncontrolled: React sets the text once and never reconciles it,
 * because re-rendering a contentEditable's children throws the caret away.
 * The value commits on blur, or on Enter for single-line fields.
 *
 * Another tab's save can change the value while the text has the caret
 * (#427). The text under the caret is then not rewritten. A message on the
 * text says another tab changed it, with a button that loads the other
 * tab's text. When the owner leaves the text with nothing typed, it shows
 * the other tab's text. When the owner typed, the typed text is saved as
 * one normal edit, so Undo brings the other tab's text back.
 *
 * One click is enough: the text is editable before its section is selected, so
 * the click that lands here places the caret, and taking focus selects the
 * section so its controls are in reach. Clicking alone changes nothing — the
 * owner still has to type.
 *
 * While the editor is locked, for example in a conflict, the text takes no
 * typing, the same as a locked side-panel field (#462). Typing not sent when
 * a conflict starts is put into the draft first, as leaving the text puts it
 * there: the editor calls the flush this text puts in `typing`. A message on
 * the text then stays for as long as the lock lasts, without its button.
 *
 * A text the section's check refuses, such as an empty text, is never put
 * back with no message (#488):
 *
 * - While the Owner types it, a message at the text says why, the text has
 *   `aria-invalid`, and a polite status region reads the message once for
 *   each new sentence. Nothing is sent, as for any typing.
 * - When the Owner leaves the text, or the editor locks, the text shows the
 *   draft's text. A message then says what was not saved, until the
 *   Owner's next keystroke in the text.
 * - Escape drops the typing, so the text shows the draft's text with no
 *   message.
 * - A refused text is never sent: it never goes into the draft, a save or
 *   the recovery record.
 */
export function InlineText({
  path,
  value,
  multiline = false,
  label,
  fieldPath,
  needsTranslation,
  outOfDateMark,
  onCommit,
  onSelectSection,
  locked = false,
  conflictedElsewhere = false,
  typing,
  refusal,
}: {
  /** Dot path of the field inside the section's props, e.g. "principles.2.text". */
  path: string;
  value: string;
  multiline?: boolean;
  label: string;
  /**
   * The Site Definition field path of this text, such as
   * `section_hero.title`. "Next missing text" finds the text by it.
   */
  fieldPath?: string;
  /**
   * Set while the owner edits in another language and this text has no
   * translation yet, for example "needs French". The default-language text
   * then shows dimmed with this mark beside it, and typing in it writes the
   * translation (spec #291 section 4.2).
   */
  needsTranslation?: string;
  /**
   * Set while the owner edits in another language and this text's
   * default-language text changed after it was translated, for example
   * "English changed — check this" (spec #291 section 4.3).
   */
  outOfDateMark?: string;
  /** Returns false when the value is not allowed; the text reverts. */
  onCommit(next: string): boolean;
  /**
   * Selects the section this text belongs to. Called when the text takes
   * focus, so one click both puts the caret where the owner clicked and
   * selects the section its controls belong to.
   */
  onSelectSection?(): void;
  /** True while the editor takes no edits: the text then takes no typing. */
  locked?: boolean;
  /**
   * True when a conflict lists this field as changed elsewhere. If the text
   * has the caret when the lock starts, its message shows (#462).
   */
  conflictedElsewhere?: boolean;
  /** Where the text with the caret puts its flush, for the editor to call. */
  typing?: CanvasTypingFlush;
  /**
   * Why the section's check refuses `next`, as a sentence the Owner reads,
   * or `null` when it accepts it. It sends nothing (#488).
   */
  refusal?(next: string): string | null;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const messageRef = useRef<HTMLSpanElement>(null);
  // For the handlers: whether the text is locked now.
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // The value the text showed or sent last. A visit that ends with this
  // text still in place sends nothing.
  const lastCommitted = useRef(value);
  // The latest value from the editor, for the handlers.
  const latestValue = useRef(value);
  latestValue.current = value;
  // True while the editor holds another tab's text for this field, and the
  // text does not show it because it has the caret.
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  // Set by the input event, which the browser sends for every change the
  // owner makes: typing, deleting, pasting, undo, and IME input. A visit
  // with no input commits nothing, whatever the read gives (#357).
  const changed = useRef(false);
  // True when the owner typed after the message on screen now showed. From
  // that keystroke the owner's text wins, also when it is the text from
  // before the other tab's change. Only setMessage clears it.
  const typedAfterMessage = useRef(false);
  // The text that the flush for a lock put into the draft, until the
  // editor gives it back as the value (#462).
  const flushed = useRef<string | null>(null);
  // The refused text the text shows while the Owner is in it (#488).
  const [refused, setRefused] = useState<RefusedText | null>(null);
  const refusedRef = useRef(refused);
  refusedRef.current = refused;
  // The refused text the Owner left, quoted until the next keystroke.
  const [notSaved, setNotSaved] = useState<RefusedText | null>(null);
  // The id of the message about a refused text, for `aria-describedby`.
  const refusalMessageId = useId();

  /**
   * Shows or clears the message. A keystroke counts only for the message
   * on screen now, so each new message and each clear starts again.
   */
  const setMessage = (shown: boolean) => {
    typedAfterMessage.current = false;
    setChangedElsewhere(shown);
  };

  // Puck treats a press on the canvas as the start of a section drag; the
  // portal makes this element interactive instead, exactly like the rich-text
  // island. Drag is off entirely rather than only once focused, so dragging
  // across the words selects them the way it does in any editor. A section is
  // still moved from its own Move up and Move down controls.
  useEffect(() => {
    if (ref.current === null) return;
    return registerOverlayPortal(ref.current, { disableDrag: true });
  }, []);

  // The message holds a button, so the canvas must let it take a click.
  useEffect(() => {
    if (!changedElsewhere || messageRef.current === null) return;
    return registerOverlayPortal(messageRef.current, { disableDrag: true });
  }, [changedElsewhere]);

  /**
   * Whether the owner is still in this text: the caret is in it, or an
   * owner who uses the keyboard moved the focus to the message's button. In both cases
   * the owner's typing is not sent yet.
   */
  const ownerIsHere = (): boolean => {
    const element = ref.current;
    if (element === null) return false;
    return focusStaysIn(
      element.ownerDocument.activeElement,
      element,
      messageRef.current,
    );
  };

  // The DOM owns the text while it has focus; outside of that, external
  // changes to the value (undo, a recovered save, another tab's save) are
  // written through so the page never shows stale words.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    // While the text is locked, its message stays as it is (#462).
    if (!ownerIsHere()) {
      if (element.textContent !== textForValue(value)) {
        element.textContent = textForValue(value);
      }
      lastCommitted.current = value;
      if (!lockedRef.current) setMessage(false);
      return;
    }
    // The text with the caret is not rewritten while it is locked: it shows
    // the Owner's typing, which the flush put into the draft.
    if (lockedRef.current) return;
    // The flush's own commit comes back as the value. It is the Owner's
    // typing, not a commit that ends the visit, so the last committed value
    // stays as it was. When no lock follows and another tab's text then
    // arrives, leaving still commits the Owner's text (#462).
    if (flushed.current !== null && value === flushed.current) {
      flushed.current = null;
      return;
    }
    // The text has the caret. A new value that the text already shows, or
    // that it started from, is no change made elsewhere.
    if (value === lastCommitted.current) {
      setMessage(false);
      return;
    }
    if (readValue() === value) {
      lastCommitted.current = value;
      setMessage(false);
      return;
    }
    setMessage(true);
    // readValue and ownerIsHere read the elements only, so they are left out
    // of the dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  /**
   * Shows the editor's value in the text and sets it as the last committed
   * value, so a visit that ends now sends nothing. The messages stay.
   */
  const showDraftText = () => {
    const element = ref.current;
    const latest = latestValue.current;
    if (element !== null && element.textContent !== textForValue(latest)) {
      element.textContent = textForValue(latest);
    }
    lastCommitted.current = latest;
    changed.current = false;
    flushed.current = null;
  };

  /**
   * Shows the editor's value in the text, as `showDraftText` does, and
   * clears every message on the text.
   */
  const showLatest = () => {
    showDraftText();
    setMessage(false);
    setRefused(null);
    setNotSaved(null);
  };

  /** Why the section's check refuses `next`, or `null` (#488). */
  const refusalOf = (next: string): string | null => refusal?.(next) ?? null;

  /**
   * Puts unsent typing into the draft before the editor locks, the same
   * commit that leaving the text makes: one Undo step (#462). The text keeps
   * the caret and its message.
   *
   * The text's own record of the visit is not changed: the typing still
   * counts as typed in this visit. A conflict can end up not being one once
   * the typing is in the draft, for example when the typing puts back the
   * stored text and another tab changed it (Codex round 1 on #462). Then no
   * lock follows, the editor takes the other tab's text, and the text is in
   * the #427 state: the message shows, and leaving still commits the
   * Owner's text. When a lock follows, a locked text commits nothing.
   */
  const flushForLock = () => {
    if (!changed.current) return;
    const next = readValue();
    const ownerTextWins =
      next !== lastCommitted.current || typedAfterMessage.current;
    if (!ownerTextWins || next === latestValue.current) return;
    // A refused text is never sent. The lock then shows the draft's text
    // and says what was not saved (#488).
    if (refusalOf(next) !== null) return;
    if (onCommit(next)) flushed.current = next;
  };
  const flushRef = useRef(flushForLock);
  flushRef.current = flushForLock;
  // One function for the life of the text, so the editor can tell whose
  // flush is in `typing`.
  const registeredFlush = useRef(() => flushRef.current());

  /** Takes this text's flush out of `typing`, when it is there. */
  const unregisterFlush = () => {
    if (typing !== undefined && typing.current === registeredFlush.current) {
      typing.current = null;
    }
  };
  // A text that leaves the page takes its flush with it.
  useEffect(() => {
    const flush = registeredFlush.current;
    return () => {
      if (typing !== undefined && typing.current === flush) typing.current = null;
    };
  }, [typing]);

  // A lock counts as leaving for a refused text: a refused text never stays
  // in a text the Owner cannot change (#488, as #485 does for a page
  // field). The text shows the draft's text, and the message says what was
  // not saved. This runs before the effect below, so a conflict's message
  // still shows.
  useLayoutEffect(() => {
    const left = refusedRef.current;
    if (!locked || left === null) return;
    const text = readValue();
    // Another tab's message stays for as long as the lock lasts (#462).
    showDraftText();
    setRefused(null);
    setNotSaved({ text, reason: refusalOf(text) ?? left.reason });
    // readValue, showDraftText and refusalOf read refs and elements only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  // A conflict that lists this field shows the message on the text with the
  // caret, as another tab's change does (#462, the orchestrator's ruling).
  useLayoutEffect(() => {
    if (locked && conflictedElsewhere && ownerIsHere()) {
      setChangedElsewhere(true);
    }
    // ownerIsHere reads the elements only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, conflictedElsewhere]);

  /**
   * The message's button: loads the draft's text for this field, which is
   * the other tab's text, and puts the caret back in the text. It drops this
   * text's unsent typing with no undo step, because that typing never
   * reached the draft (the orchestrator's ruling, #427).
   */
  const loadOtherTabText = () => {
    const element = ref.current;
    if (element === null) return;
    showLatest();
    element.focus();
    const selection = element.ownerDocument.getSelection();
    selection?.selectAllChildren(element);
    selection?.collapseToEnd();
  };

  /**
   * The focus left the text or its button. It stays "in the text" when it
   * moves between the two, so an owner who uses the keyboard can reach the
   * button without sending their typing. Anywhere else, the visit ends.
   */
  const leave = (next: EventTarget | null) => {
    if (focusStaysIn(next, ref.current, messageRef.current)) return;
    unregisterFlush();
    flushed.current = null;
    // A locked text sends nothing and keeps what it shows (#462).
    if (lockedRef.current) return;
    commit();
  };

  // plaintext-only keeps pasted markup out. Assigning it throws where it is
  // unsupported (older Firefox); plain contentEditable is the fallback, and
  // the commit reads innerText, which strips any pasted markup anyway.
  // A locked text takes no typing (#462).
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    if (locked) {
      element.contentEditable = "false";
      return;
    }
    try {
      element.contentEditable = "plaintext-only";
    } catch {
      element.contentEditable = "true";
    }
  }, [locked]);

  const readValue = (): string => {
    const element = ref.current;
    if (element === null) return "";
    // innerText keeps the line breaks the owner typed, but it also follows
    // CSS text-transform: a text styled in capitals reads in capitals. The
    // transform is turned off for the read, so the value is the text as it
    // was typed and stored, never as it is displayed (#349). It is turned off
    // on every element inside the text too: the fallback editing mode keeps
    // pasted markup, and that markup can carry its own transform.
    // Each element gets its exact style attribute back after the read, or no
    // style attribute when it had none.
    const parts = [element, ...element.querySelectorAll<HTMLElement>("*")];
    const saved = parts.map((part) => ({
      part,
      style: part.getAttribute("style"),
    }));
    let text: string;
    try {
      for (const { part } of saved) {
        part.style.setProperty("text-transform", "none", "important");
      }
      text = element.innerText;
    } finally {
      for (const { part, style } of saved) {
        // The attribute is set before it is removed. Without that, Chrome
        // writes the changed inline style back as an empty style attribute.
        part.setAttribute("style", style ?? "");
        if (style === null) part.removeAttribute("style");
      }
    }
    // The text shows with white-space: pre-wrap, so innerText keeps every
    // space and line break. The value is what the owner sees (#357).
    return valueFromInnerText(text, multiline);
  };

  /**
   * Checks the text after each change the Owner makes, and says why the
   * section's check refuses it (#488). It reads `innerText` and does not
   * turn off `text-transform`, as `readValue` does: a transform changes
   * letters only, never whether a text is blank, and this read must not
   * change the element while the Owner types. A commit reads the exact text
   * with `readValue` and checks it again.
   */
  const checkTyping = () => {
    const element = ref.current;
    if (element === null) return;
    const next = valueFromInnerText(element.innerText, multiline);
    const reason = refusalOf(next);
    setRefused(reason === null ? null : { text: next, reason });
    // The next keystroke ends the message about a text that was not saved.
    setNotSaved(null);
  };

  const commit = () => {
    if (changed.current) {
      const next = readValue();
      // An edit the owner then removed leaves the stored value as it was,
      // unless the owner typed after the message: then the owner's text wins
      // over the other tab's. A text that already says what the editor holds
      // sends nothing.
      const ownerTextWins =
        next !== lastCommitted.current || typedAfterMessage.current;
      if (ownerTextWins && next !== latestValue.current) {
        changed.current = false;
        // A refused text is never sent. The text shows the draft's text,
        // and the message says what was not saved (#488).
        const reason = refusalOf(next);
        if (reason !== null) {
          showLatest();
          setNotSaved({ text: next, reason });
          return;
        }
        if (onCommit(next)) {
          lastCommitted.current = next;
          setMessage(false);
          return;
        }
      }
    }
    // Nothing to send, or the editor took no edit (it is locked, or the
    // section is gone): the page keeps showing what it will actually
    // publish, which can be another tab's text. A message about a text that
    // was not saved stays until the Owner's next keystroke (#488).
    showDraftText();
    setMessage(false);
    setRefused(null);
  };

  const refusalMessage =
    refused !== null
      ? canvasRefusedWhileTypingMessage(refused.reason)
      : notSaved !== null
        ? canvasRefusedAfterLeavingMessage(notSaved)
        : undefined;

  const text = (
    <span
      ref={ref}
      data-inline-edit={path}
      data-field-path={fieldPath}
      className={needsTranslation === undefined ? undefined : "inline-text-missing"}
      // Puck sets user-select:none on a component and everything inside it, so
      // a drag moves the component instead of selecting words. Editable text is
      // the exception: dragging across it selects it, the way it does in any
      // editor. Set here rather than in a stylesheet so the rule travels with
      // the component and cannot be lost by a specificity change elsewhere.
      //
      // white-space: pre-wrap shows the text's own spaces and line breaks.
      // So innerText reads them back as they are, and a typed space is a
      // space (#357). Chromium already gives a plaintext-only text this
      // style. Without it, the fallback editing mode collapses runs of
      // spaces, drops spaces at the start and end, and reads a line break as
      // a space.
      style={{
        userSelect: "text",
        WebkitUserSelect: "text",
        whiteSpace: "pre-wrap",
      }}
      role="textbox"
      aria-label={
        [label, needsTranslation, outOfDateMark]
          .filter((part) => part !== undefined)
          .map((part, index) => (index === 0 ? part : `(${part})`))
          .join(" ")
      }
      aria-multiline={multiline}
      aria-invalid={refusalMessage !== undefined}
      aria-describedby={refusalMessage === undefined ? undefined : refusalMessageId}
      tabIndex={0}
      suppressContentEditableWarning
      spellCheck
      onFocus={(event) => {
        // Back from the message's button, the visit goes on: the owner's
        // typing is still in the text and is not sent yet.
        if (typing !== undefined) typing.current = registeredFlush.current;
        if (focusStaysIn(event.relatedTarget, messageRef.current)) return;
        changed.current = false;
        flushed.current = null;
        onSelectSection?.();
      }}
      onInput={() => {
        changed.current = true;
        // The message element is there only while the message shows.
        if (messageRef.current !== null) typedAfterMessage.current = true;
        checkTyping();
      }}
      onBlur={(event) => leave(event.relatedTarget)}
      onClick={(event) => {
        // Some of this text lives inside real links and buttons; a click here
        // places the caret and must never follow the link.
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        // Keystrokes belong to the text being edited: without this, Puck's
        // canvas hotkeys see them too, and undo would rewrite page history
        // instead of the sentence.
        event.stopPropagation();
        // Mid-composition input (IME) is not complete text yet.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && !multiline) {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          if (!lockedRef.current) showLatest();
          event.currentTarget.blur();
        }
      }}
    />
  );
  const message = changedElsewhere ? (
    <ChangedElsewhereNotice
      ref={messageRef}
      locked={locked}
      onUseOtherTabText={loadOtherTabText}
      onButtonBlur={(event) => leave(event.relatedTarget)}
    />
  ) : null;
  return (
    <>
      <ChangedElsewhereAnnouncer shown={changedElsewhere} />
      <FieldAnnouncer text={refusalMessage ?? ""} />
      {text}
      {/* The mark is outside the editable text, so typing never touches it.
        * The text's own name already says it, so screen readers skip this. */}
      {needsTranslation === undefined ? null : (
        <span className="needs-translation-mark" aria-hidden="true">
          {needsTranslation}
        </span>
      )}
      {outOfDateMark === undefined ? null : (
        <OutOfDateMark label={outOfDateMark} labelledElsewhere />
      )}
      {/* After the marks, so each mark stays next to its text. The text
        * names this message in aria-describedby, and the status region above
        * reads it, so it is hidden from screen readers here: inside a
        * heading, it would change the heading's name (#488). */}
      {refusalMessage === undefined ? null : (
        <span
          id={refusalMessageId}
          className="canvas-text-refused"
          data-refused-text=""
          aria-hidden="true"
        >
          {refusalMessage}
        </span>
      )}
      {/* After the marks, so each mark stays next to its text. */}
      {message}
    </>
  );
}

/**
 * A text of a registered section that is not edited in place, on the editor
 * canvas. With no translation in the language shown, it is dimmed with the
 * "needs French" mark beside it, the same as an in-place text (#341).
 * Otherwise it is the plain text. The owner edits it in the side panel.
 */
export function MissingTranslationText({
  value,
  needsTranslation,
  outOfDateMark,
}: {
  value: string;
  /** The mark, such as "needs French", or undefined when the text is translated. */
  needsTranslation: string | undefined;
  /** The out-of-date mark, such as "English changed — check this". */
  outOfDateMark?: string;
}) {
  if (outOfDateMark !== undefined) {
    return (
      <>
        {value}
        <OutOfDateMark label={outOfDateMark} />
      </>
    );
  }
  if (needsTranslation === undefined) return <>{value}</>;
  return (
    <>
      <span className="inline-text-missing">{value}</span>
      <span className="needs-translation-mark">{needsTranslation}</span>
    </>
  );
}

/**
 * The out-of-date mark, such as "↻ English changed — check this" (decision
 * 14). `labelledElsewhere` keeps it from screen readers when the text it
 * marks already says it in its own label.
 */
export function OutOfDateMark({
  label,
  labelledElsewhere = false,
}: {
  label: string;
  labelledElsewhere?: boolean;
}) {
  return (
    <span
      className="check-translation-mark"
      aria-hidden={labelledElsewhere || undefined}
    >
      <span aria-hidden="true">↻</span> {label}
    </span>
  );
}
