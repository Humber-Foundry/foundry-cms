"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  ChangedElsewhereAnnouncer,
  ChangedElsewhereNotice,
  FieldAnnouncer,
  focusStaysIn,
} from "./changed-elsewhere-notice";
import {
  refusedAfterLeavingMessage,
  refusedWhileTypingMessage,
  type RefusedText,
} from "../src/refused-text-messages";

/**
 * What one edit from a page field gave: the text the draft stores for the
 * field, or why the draft refused the text. `refused` is `null` when the
 * editor is locked: the field is then disabled, and the editor already says
 * why.
 */
export type PageFieldEditResult =
  | Readonly<{ stored: string }>
  | Readonly<{ refused: string | null }>;

/**
 * Marks a left-out value of a merge as on screen (#525). A field that shows
 * one calls it with the value's key while it is mounted, and calls the
 * function it gets back when it stops. The editor's status line names only
 * the left-out values that no field shows. `announced` says whether a
 * screen reader already heard a left-out value, at a field or in the status
 * line.
 */
export const MergeRefusalShown = createContext<
  (((key: string) => () => void) & Readonly<{ announced(entry: object): boolean }>) | null
>(null);

/**
 * A text field in the page field list beside the canvas: a plain text
 * field or a site link (#441). It gives the field the rule of the canvas
 * and the side panel (#427):
 *
 * - Another tab's save never changes the field under the caret. While the
 *   field or its message's button has the focus, the field keeps the text
 *   it shows.
 * - When the other tab changed this field, a message says so, with a
 *   button that loads the other tab's text.
 * - Each keystroke is sent at once, as before. A keystroke after the
 *   message sends the owner's text, as one undo step.
 * - When the owner leaves the field and its button, the message goes and
 *   the field shows what the draft holds: the other tab's text when the
 *   owner typed nothing after the message, or the owner's own text.
 *
 * The rich-text field handles this itself (`RichTextEditor`), so it does
 * not use this. A choice from a list is not text, so it does not use this
 * either.
 *
 * A field's write step can store a tidied copy of the text sent: the SEO
 * keywords, a page's name and web address, the site address. So the owner's
 * own edit is known by the text the draft stored for it, which `onChange`
 * returns, never by the text sent. This component holds no tidy rule of its
 * own.
 *
 * A keystroke is never undone (#485):
 *
 * - While the owner is in the field, it shows what the owner typed, also
 *   when the draft stores a tidied copy ("About " is stored as "About").
 * - A text the draft refuses is not sent. The field keeps it, and says why
 *   at once in its error slot. A polite status region reads that once for
 *   each new sentence.
 * - When the owner leaves the field, or the editor locks, the field shows
 *   the draft's text. After a refused text, a message quotes the text that
 *   was not saved, until the owner's next keystroke in the field.
 *
 * The message goes after the field's label, not inside it: a button inside
 * a label changes the name of the field it labels (#300). The holder takes
 * no space of its own (`display: contents`).
 */
export function PageFieldChangedElsewhere({
  value,
  locked,
  onChange,
  quote,
  refusedByMerge,
  children,
}: {
  value: string;
  locked: boolean;
  /**
   * This field's value that a merge of another tab's save left out (#525).
   * With the caret in the field, the field keeps the text with the typing
   * message. Otherwise it shows the draft's text and quotes the value.
   */
  refusedByMerge?: Readonly<{ key: string }> & RefusedText;
  /**
   * The words the "Not saved" message quotes for a refused text, when they
   * are not the text itself. A link field quotes an email address without
   * "mailto:", so the message quotes what the owner typed (#525).
   */
  quote?(text: string): string;
  /**
   * Sends the text to the draft. Returns the text the draft stores for the
   * field, which can be a tidied copy of the text sent, or why the draft
   * refuses it.
   */
  onChange(value: string): PageFieldEditResult;
  children(
    field: Readonly<{
      value: string;
      onChange(value: string): void;
      /** The field's own message about a refused text, if any. */
      message: string | undefined;
    }>,
  ): ReactNode;
}) {
  const holder = useRef<HTMLDivElement>(null);
  // The control in the field that had the focus last, for the caret to go
  // back to after the button loads the other tab's text.
  const lastControl = useRef<HTMLElement | null>(null);
  // The text that the field shows. Outside the field, it follows `value`.
  const [shown, setShown] = useState(value);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const latestValue = useRef(value);
  latestValue.current = value;
  // The text the draft stored for this field's last accepted edit. When it
  // comes back as `value`, it is the owner's own edit, not a change from
  // another tab.
  const stored = useRef<string | null>(null);
  // The other tab's text, which the button loads.
  const otherTabValue = useRef(value);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  // Goes up by one each time the caret must go back into the field.
  const [caretRequest, setCaretRequest] = useState(0);
  // The refused text the field shows while the owner is in it (#485).
  const [refused, setRefused] = useState<RefusedText | null>(null);
  const refusedRef = useRef(refused);
  refusedRef.current = refused;
  // The refused text the owner left, quoted until the next keystroke.
  const [notSaved, setNotSaved] = useState<RefusedText | null>(null);
  // A left-out value that a screen reader already heard, in the status line
  // or at this field before. The field's announcer does not read it (#525).
  const [heardBefore, setHeardBefore] = useState<RefusedText | null>(null);

  const ownerIsHere = (): boolean => {
    const element = holder.current;
    return (
      element !== null &&
      focusStaysIn(element.ownerDocument.activeElement, element)
    );
  };

  // The field shows `shown`, so a new value does not reach the control
  // until this decides. It runs before the screen is drawn.
  useLayoutEffect(() => {
    if (!ownerIsHere()) {
      setShown(value);
      setChangedElsewhere(false);
      return;
    }
    if (value === stored.current) {
      return;
    }
    // A value from another tab replaces the owner's last stored edit.
    stored.current = null;
    if (value === shownRef.current) {
      // The other tab's text is the text the field shows: nothing to say.
      setChangedElsewhere(false);
      return;
    }
    otherTabValue.current = value;
    setChangedElsewhere(true);
    // ownerIsHere reads the element only, so it is left out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useLayoutEffect(() => {
    if (caretRequest === 0) return;
    const control = lastControl.current;
    if (control === null || !control.isConnected) return;
    control.focus();
    if (
      control instanceof HTMLInputElement ||
      control instanceof HTMLTextAreaElement
    ) {
      const end = control.value.length;
      // An email input has no text selection to set.
      try {
        control.setSelectionRange(end, end);
      } catch {
        // The caret stays where the focus put it.
      }
    }
  }, [caretRequest]);

  /**
   * Sends the text, and shows it as typed (#485). Returns whether the draft
   * took it. A text the draft refuses is kept on screen with the reason. A
   * locked editor takes no text, and its disabled field cannot get one.
   */
  const change = (next: string): boolean => {
    const result = onChange(next);
    if ("stored" in result) {
      stored.current = result.stored;
      setShown(next);
      setRefused(null);
      setNotSaved(null);
      return true;
    }
    if (result.refused === null) return false;
    setShown(next);
    setRefused({ text: next, reason: result.refused });
    setNotSaved(null);
    return false;
  };

  /** The field shows the draft's text. A refused text is then quoted. */
  const showDraftText = () => {
    const left = refusedRef.current;
    if (left !== null) {
      setRefused(null);
      setNotSaved(left);
    }
    setShown(latestValue.current);
  };

  /** The owner left the field and its button. */
  const leave = () => {
    setChangedElsewhere(false);
    stored.current = null;
    showDraftText();
  };

  const showRefusal = useContext(MergeRefusalShown);
  useLayoutEffect(() => {
    if (refusedByMerge === undefined) return;
    const left = { text: refusedByMerge.text, reason: refusedByMerge.reason };
    // The other tab did not change this field, so it is not "changed
    // elsewhere".
    setChangedElsewhere(false);
    // A refused text the Owner is still typing is newer than the left-out
    // value, so the field keeps it. The field already says that it is not
    // saved. A quote of a text the Owner left is replaced: the left-out
    // value is the one the Owner has not been told about.
    setRefused(ownerIsHere() && !locked ? (refusedRef.current ?? left) : null);
    setNotSaved(ownerIsHere() && !locked ? null : left);
    // `showRefusal` is null while no one can see this field (a phone's
    // closed panel sheet), so the status line reads the value. It is the
    // value of this render, the same one the registration below gives the
    // editor. An entry that this field gets later, for example after a
    // switch of language, was already announced.
    setHeardBefore(showRefusal === null || showRefusal.announced(refusedByMerge) ? left : null);
    // ownerIsHere reads the element only. A new entry is a new object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refusedByMerge]);
  // Only the mark "on screen" follows whether the Owner can see the field: a
  // phone group or panel that opens or closes changes no other field state.
  useLayoutEffect(
    () =>
      refusedByMerge === undefined
        ? undefined
        : (showRefusal?.(refusedByMerge.key) ?? undefined),
    [refusedByMerge, showRefusal],
  );

  // A lock (a conflict, a stale draft, a publication) counts as leaving: a
  // refused text never stays in a field the owner cannot change (#485).
  useLayoutEffect(() => {
    if (locked && refusedRef.current !== null) showDraftText();
    // showDraftText reads refs only, so it is left out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  const message =
    refused !== null
      ? refusedWhileTypingMessage(refused.reason)
      : notSaved !== null
        ? refusedAfterLeavingMessage({
            ...notSaved,
            text: quote === undefined ? notSaved.text : quote(notSaved.text),
          })
        : undefined;
  // A new message, such as one after more typing, is a new object.
  const silent = heardBefore !== null && [refused, notSaved].includes(heardBefore);

  /**
   * The button loads the other tab's text. When the owner typed after the
   * message, that is one new edit, so one Undo brings the owner's typing
   * back. The caret goes back to the end of the text.
   */
  const loadOtherTabText = () => {
    const text = otherTabValue.current;
    if (latestValue.current !== text && !change(text)) return;
    setChangedElsewhere(false);
    // The other tab's text replaces a refused text, if one shows (#485).
    setRefused(null);
    setNotSaved(null);
    setShown(text);
    setCaretRequest((request) => request + 1);
  };

  return (
    <div
      ref={holder}
      style={{ display: "contents" }}
      onFocus={(event) => {
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          target.closest("[data-changed-elsewhere]") === null
        ) {
          lastControl.current = target;
        }
      }}
      onBlur={(event) => {
        // Between the field and its button, the owner is still in the field.
        if (focusStaysIn(event.relatedTarget, holder.current)) return;
        leave();
      }}
    >
      <ChangedElsewhereAnnouncer shown={changedElsewhere} />
      <FieldAnnouncer text={silent ? "" : (message ?? "")} />
      {children({ value: shown, onChange: (next) => void change(next), message })}
      {changedElsewhere ? (
        <ChangedElsewhereNotice
          onUseOtherTabText={loadOtherTabText}
          locked={locked}
        />
      ) : null}
    </div>
  );
}
