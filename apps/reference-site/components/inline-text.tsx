"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { registerOverlayPortal } from "@puckeditor/core";

/**
 * A piece of the page's own text, editable where it stands.
 *
 * The section's real markup renders this span in place of the plain string, so
 * the owner clicks into the sentence and types — the page is the editor. The
 * element is uncontrolled: React sets the text once and never reconciles it,
 * because re-rendering a contentEditable's children throws the caret away.
 * The value commits on blur, or on Enter for single-line fields.
 *
 * One click is enough: the text is editable before its section is selected, so
 * the click that lands here places the caret, and taking focus selects the
 * section so its controls are in reach. Clicking alone changes nothing — the
 * owner still has to type.
 */
export function InlineText({
  path,
  value,
  multiline = false,
  label,
  fieldPath,
  needsTranslation,
  onCommit,
  onSelectSection,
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
  /** Returns false when the value is not allowed; the text reverts. */
  onCommit(next: string): boolean;
  /**
   * Selects the section this text belongs to. Called when the text takes
   * focus, so one click both puts the caret where the owner clicked and
   * selects the section its controls belong to.
   */
  onSelectSection?(): void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const lastCommitted = useRef(value);

  // Puck treats a press on the canvas as the start of a section drag; the
  // portal makes this element interactive instead, exactly like the rich-text
  // island. Drag is off entirely rather than only once focused, so dragging
  // across the words selects them the way it does in any editor. A section is
  // still moved from its own Move up and Move down controls.
  useEffect(() => {
    if (ref.current === null) return;
    return registerOverlayPortal(ref.current, { disableDrag: true });
  }, []);

  // The DOM owns the text while it has focus; outside of that, external
  // changes to the value (undo, a recovered save) are written through so the
  // page never shows stale words.
  useLayoutEffect(() => {
    const element = ref.current;
    if (
      element !== null &&
      element.ownerDocument.activeElement !== element &&
      element.textContent !== value
    ) {
      element.textContent = value;
      lastCommitted.current = value;
    }
  }, [value]);

  // plaintext-only keeps pasted markup out. Assigning it throws where it is
  // unsupported (older Firefox); plain contentEditable is the fallback, and
  // the commit reads innerText, which strips any pasted markup anyway.
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    try {
      element.contentEditable = "plaintext-only";
    } catch {
      element.contentEditable = "true";
    }
  }, []);

  /**
   * The form every read takes. innerText represents trailing block
   * boundaries as a newline, so trailing line breaks are dropped. A
   * single-line text reads its line breaks as spaces.
   */
  const normalize = (text: string): string => {
    const trimmed = text.replace(/\n+$/u, "");
    return multiline ? trimmed : trimmed.replaceAll("\n", " ");
  };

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
    return normalize(text);
  };

  const commit = () => {
    const next = readValue();
    // A stored value with a trailing line break, or a single-line value with
    // a line break, reads differently with no typing at all. So the stored
    // value is also compared in the form a read takes (#357). The cost: an
    // edit that only deletes a trailing line break, or only turns the line
    // break of a single-line value into a space, is not stored.
    if (
      next === lastCommitted.current ||
      next === normalize(lastCommitted.current)
    ) {
      return;
    }
    if (onCommit(next)) {
      lastCommitted.current = next;
      return;
    }
    // The schema refused the value (for example, emptied text); the page
    // keeps showing what it will actually publish.
    if (ref.current !== null) {
      ref.current.textContent = lastCommitted.current;
    }
  };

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
      // white-space: pre-wrap shows the text's own spaces and line breaks,
      // so innerText reads them back exactly and a typed space is a space
      // (#357). Chrome already gives a plaintext-only text this style; the
      // fallback editing mode would otherwise collapse runs of spaces, drop
      // spaces at the start and end, and read a line break as a space.
      style={{
        userSelect: "text",
        WebkitUserSelect: "text",
        whiteSpace: "pre-wrap",
      }}
      role="textbox"
      aria-label={
        needsTranslation === undefined ? label : `${label} (${needsTranslation})`
      }
      aria-multiline={multiline}
      tabIndex={0}
      suppressContentEditableWarning
      spellCheck
      onFocus={() => onSelectSection?.()}
      onBlur={commit}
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
          if (ref.current !== null) {
            ref.current.textContent = lastCommitted.current;
          }
          event.currentTarget.blur();
        }
      }}
    />
  );
  if (needsTranslation === undefined) return text;
  return (
    <>
      {text}
      {/* The mark is outside the editable text, so typing never touches it.
        * The text's own name already says it, so screen readers skip this. */}
      <span className="needs-translation-mark" aria-hidden="true">
        {needsTranslation}
      </span>
    </>
  );
}
