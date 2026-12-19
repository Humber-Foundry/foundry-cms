"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  ChangedElsewhereAnnouncer,
  ChangedElsewhereNotice,
  focusStaysIn,
} from "./changed-elsewhere-notice";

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
 * returns, never by the text sent. The field then shows that stored text at
 * once, as before #441. This component holds no tidy rule of its own.
 *
 * The message goes after the field's label, not inside it: a button inside
 * a label changes the name of the field it labels (#300). The holder takes
 * no space of its own (`display: contents`).
 */
export function PageFieldChangedElsewhere({
  value,
  locked,
  onChange,
  children,
}: {
  value: string;
  locked: boolean;
  /**
   * Sends the text to the draft. Returns the text the draft stores for the
   * field, which can be a tidied copy of the text sent, or `null` when the
   * draft refuses it.
   */
  onChange(value: string): string | null;
  children(field: Readonly<{ value: string; onChange(value: string): void }>): ReactNode;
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
   * Sends the text. The field shows the text the draft stored for it, as
   * before #441. A text the draft refuses is not shown: the field keeps the
   * text the draft holds.
   */
  const change = (next: string): boolean => {
    const storedText = onChange(next);
    if (storedText === null) return false;
    stored.current = storedText;
    setShown(storedText);
    return true;
  };

  /** The owner left the field and its button. */
  const leave = () => {
    setChangedElsewhere(false);
    stored.current = null;
    setShown(latestValue.current);
  };

  /**
   * The button loads the other tab's text. When the owner typed after the
   * message, that is one new edit, so one Undo brings the owner's typing
   * back. The caret goes back to the end of the text.
   */
  const loadOtherTabText = () => {
    const text = otherTabValue.current;
    if (latestValue.current !== text && !change(text)) return;
    setChangedElsewhere(false);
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
      {children({ value: shown, onChange: (next) => void change(next) })}
      {changedElsewhere ? (
        <ChangedElsewhereNotice
          onUseOtherTabText={loadOtherTabText}
          locked={locked}
        />
      ) : null}
    </div>
  );
}
