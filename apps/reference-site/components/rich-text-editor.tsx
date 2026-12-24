"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import {
  isSafeRichTextLink,
  parseSerializedRichTextDocument,
  toTipTapDocument,
  type SerializedRichTextDocument,
} from "@humber-foundry/site-definition";

import { MediaPicker } from "./media-picker";
import {
  ChangedElsewhereAnnouncer,
  ChangedElsewhereNotice,
  focusStaysIn,
} from "./changed-elsewhere-notice";
import type { EditorMediaContext } from "./change-photo-field";
import type { PageFieldEditResult } from "./page-field-changed-elsewhere";
import {
  serializeSupportedTipTapDocument,
  supportedRichTextStarterKitOptions,
} from "../src/rich-text-editor-state";

/**
 * A text the draft refused, as a page field shows it (#516): "typing" while
 * the Owner is still in the text, "left" after the Owner left it or the
 * editor locked. `value` is the refused text, `reason` the sentence that
 * says why.
 */
export type RichTextRefusal = Readonly<{
  state: "typing" | "left";
  value: SerializedRichTextDocument;
  reason: string;
}>;

type RichTextEditorAccessibleName =
  | Readonly<{ label: string; labelledBy?: never }>
  | Readonly<{ label?: never; labelledBy: string }>;

function accessibleNameAttributes(
  label: string | undefined,
  labelledBy: string | undefined,
): Record<string, string> {
  return labelledBy === undefined
    ? { "aria-label": label ?? "" }
    : { "aria-labelledby": labelledBy };
}

export function RichTextEditor({
  id,
  value,
  disabled,
  describedBy,
  label,
  labelledBy,
  invalid,
  media,
  onChange,
  onValidationChange = () => undefined,
  onRefusalChange = () => undefined,
}: {
  id: string;
  value: SerializedRichTextDocument;
  disabled: boolean;
  describedBy: string;
  invalid: boolean;
  /**
   * When set, the toolbar offers "Add photo", which opens the shared media
   * picker and inserts the chosen photo as an inline image. Left unset, the
   * editor still draws any image already in the body, but offers no button.
   */
  media?: EditorMediaContext;
  /**
   * Sends the text. A page field returns what the draft did with it
   * (#516): the stored text, or why the draft refused it. Other callers
   * return nothing.
   */
  onChange(value: SerializedRichTextDocument): PageFieldEditResult | void;
  onValidationChange?(invalid: boolean): void;
  /**
   * Called when the text the draft refused changes, with `null` when there
   * is none (#516). The caller says it at the field. While the Owner is in
   * the text, the editor keeps the refused text and is not drawn again.
   * When the Owner leaves, or the editor locks, it shows the draft's text.
   */
  onRefusalChange?(refusal: RichTextRefusal | null): void;
} & RichTextEditorAccessibleName) {
  const [validationMessage, setValidationMessage] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  // True from the moment another tab's text reached the editor while the
  // owner was in the text, until the owner leaves the text (#427).
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  // The other tab's text, which the message's button puts back.
  const otherTabValue = useRef(value);
  const noticeRef = useRef<HTMLSpanElement>(null);
  // The whole field: the toolbar, the text and its messages. A refused
  // text ends when the focus leaves it (#516). A toolbar button is still
  // in the field.
  const rootRef = useRef<HTMLDivElement>(null);
  const validationMessageId = `${id}-validation`;
  const editorDescribedBy =
    validationMessage === ""
      ? describedBy
      : `${describedBy} ${validationMessageId}`;
  const latestValue = useRef(value);
  latestValue.current = value;
  const latestOnValidationChange = useRef(onValidationChange);
  latestOnValidationChange.current = onValidationChange;
  const latestOnChange = useRef(onChange);
  latestOnChange.current = onChange;
  const latestOnRefusalChange = useRef(onRefusalChange);
  latestOnRefusalChange.current = onRefusalChange;
  // The text the draft refused (#516). It is reported to the caller each
  // time it changes, and set back to `null` when the editor goes.
  const [refusal, setRefusal] = useState<RichTextRefusal | null>(null);
  const refusalRef = useRef(refusal);
  refusalRef.current = refusal;
  const reportedRefusal = useRef<RichTextRefusal | null>(null);
  useEffect(() => {
    if (reportedRefusal.current === refusal) return;
    reportedRefusal.current = refusal;
    latestOnRefusalChange.current(refusal);
  }, [refusal]);
  useEffect(
    () => () => {
      if (reportedRefusal.current !== null) {
        latestOnRefusalChange.current(null);
      }
    },
    [],
  );
  const locallyInvalid = useRef(false);
  function reportLocalValidation(invalid: boolean) {
    if (locallyInvalid.current === invalid) {
      return;
    }
    locallyInvalid.current = invalid;
    latestOnValidationChange.current(invalid);
  }
  const document = useMemo(
    () => parseSerializedRichTextDocument(value),
    [value],
  );
  const editorAccessibleName = useMemo(
    () => accessibleNameAttributes(label, labelledBy),
    [label, labelledBy],
  );
  const editor = useEditor({
    extensions: [
      StarterKit.configure(supportedRichTextStarterKitOptions),
      Image.configure({ inline: false, allowBase64: false }),
    ],
    content: toTipTapDocument(document),
    editable: !disabled,
    editorProps: {
      attributes: {
        id,
        // TipTap's editable surface is a contenteditable div with no role of
        // its own, so a screen reader treats it as generic text — a role
        // that does not support aria-invalid or aria-describedby. Naming it
        // a multiline textbox is what makes those two attributes valid, and
        // it is also the correct role for what this control actually is.
        role: "textbox",
        "aria-multiline": "true",
        ...editorAccessibleName,
        "aria-describedby": editorDescribedBy,
        "aria-invalid": String(invalid || validationMessage !== ""),
      },
    },
    immediatelyRender: false,
    onUpdate: ({ editor: currentEditor }) => {
      const serialized = serializeSupportedTipTapDocument(
        currentEditor.getJSON(),
      );
      if (serialized === null) {
        setValidationMessage(
          "This edit contains unsupported or unsafe rich-text content.",
        );
        reportLocalValidation(true);
        return;
      }
      setValidationMessage("");
      reportLocalValidation(false);
      if (serialized === latestValue.current) {
        // The Owner typed the draft's text again: nothing is refused.
        setRefusal(null);
        return;
      }
      const result = latestOnChange.current(serialized);
      // A caller that is not a page field returns nothing.
      if (typeof result !== "object") return;
      if ("stored" in result) {
        setRefusal(null);
      } else if (result.refused !== null) {
        // The editor keeps the Owner's text and is not drawn again (#490).
        setRefusal({ state: "typing", value: serialized, reason: result.refused });
      }
    },
  });

  useEffect(
    () => () => {
      if (locallyInvalid.current) {
        latestOnValidationChange.current(false);
      }
    },
    [],
  );

  // A lock or an unlock is not a change the Owner made, so it sends no
  // update: TipTap's default would run `onUpdate`, which can send the text
  // and clears a refused text's state (#516).
  useEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [disabled, editor]);

  // A layout effect, so that aria-invalid and the field's message reach the
  // page in the same step (#516). TipTap's own option update runs later in
  // the same commit with the same values, so it does not undo this.
  useLayoutEffect(() => {
    if (editor === null) {
      return;
    }
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        attributes: {
          ...editor.options.editorProps.attributes,
          id,
          role: "textbox",
          "aria-multiline": "true",
          ...editorAccessibleName,
          "aria-describedby": editorDescribedBy,
          "aria-invalid": String(invalid || validationMessage !== ""),
        },
      },
    });
  }, [
    editor,
    editorAccessibleName,
    editorDescribedBy,
    id,
    invalid,
    validationMessage,
  ]);

  /** Shows the value from outside in the editor. */
  function showValue() {
    if (editor === null) {
      return;
    }
    const current = serializeSupportedTipTapDocument(editor.getJSON());
    if (current !== null && current === latestValue.current) {
      return;
    }
    editor.commands.setContent(
      toTipTapDocument(parseSerializedRichTextDocument(latestValue.current)),
      { emitUpdate: false },
    );
    setValidationMessage("");
    reportLocalValidation(false);
  }

  /**
   * Whether the owner is still in the text: the caret is in it, or an
   * owner who uses the keyboard moved the focus to the message's button.
   */
  function ownerIsHere(): boolean {
    if (editor === null) {
      return false;
    }
    return (
      editor.isFocused ||
      focusStaysIn(editor.view.dom.ownerDocument.activeElement, noticeRef.current)
    );
  }

  /**
   * The owner left the text and its button. The message goes, and the text
   * shows what the editor holds: the other tab's text when the owner typed
   * nothing, or the owner's own text, which each keystroke already sent.
   */
  function leave() {
    setChangedElsewhere(false);
    showDraftAfterRefusal();
    showValue();
  }

  /** A refused text the Owner leaves is said as not saved (#516). */
  function showDraftAfterRefusal() {
    const left = refusalRef.current;
    if (left?.state === "typing") {
      setRefusal({ ...left, state: "left" });
    }
  }

  /**
   * The message's button puts the other tab's text back. When the owner
   * typed after it came, that is one new edit, so one Undo brings the
   * owner's typing back. The caret goes back to the end of the text.
   */
  function loadOtherTabText() {
    if (editor === null) {
      return;
    }
    setChangedElsewhere(false);
    if (latestValue.current === otherTabValue.current) {
      showValue();
    } else {
      editor.commands.setContent(
        toTipTapDocument(
          parseSerializedRichTextDocument(otherTabValue.current),
        ),
        { emitUpdate: true },
      );
    }
    editor.commands.focus("end");
  }

  // A value from outside (undo, a recovered save, another tab's save) is
  // drawn at once, except while the owner is in the text: the text under
  // the caret is not rewritten. A message then says another tab changed
  // it, with a button that puts the other tab's text back (#427). The
  // message stays until the owner leaves the text, also after a keystroke
  // sent the owner's text: each keystroke is sent at once, so without that
  // the message could go at the first key, before the owner reads it.
  useLayoutEffect(() => {
    if (editor === null) {
      return;
    }
    const current = serializeSupportedTipTapDocument(editor.getJSON());
    if (current !== null && current === value) {
      return;
    }
    // A text that cannot be sent (unsupported content) is not rewritten
    // while the owner is in it either: the owner's work in it is not lost.
    if (ownerIsHere()) {
      otherTabValue.current = value;
      setChangedElsewhere(true);
      return;
    }
    setChangedElsewhere(false);
    showValue();
    // showValue and ownerIsHere read the latest values through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, editor, value]);

  useEffect(() => {
    if (editor === null || !changedElsewhere) {
      return;
    }
    const onBlur = ({ event }: { event: FocusEvent }) => {
      if (focusStaysIn(event.relatedTarget, noticeRef.current)) return;
      leave();
    };
    editor.on("blur", onBlur);
    return () => {
      editor.off("blur", onBlur);
    };
    // leave reads the latest values through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changedElsewhere, editor]);

  // A lock (a conflict, a stale draft, a publication) counts as leaving: a
  // refused text never stays in a text the Owner cannot change (#485, #516).
  useLayoutEffect(() => {
    if (!disabled || refusalRef.current?.state !== "typing") return;
    showDraftAfterRefusal();
    showValue();
    // The two functions read the latest values through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  function setLink() {
    if (editor === null) {
      return;
    }
    const previous = editor.getAttributes("link").href;
    const href = window.prompt(
      "Link address (https, http, mailto, /path, or #anchor)",
      typeof previous === "string" ? previous : "",
    );
    if (href === null) {
      return;
    }
    if (href === "") {
      setValidationMessage("");
      reportLocalValidation(false);
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    if (!isSafeRichTextLink(href)) {
      setValidationMessage(
        "Use an http, https, mailto, root-relative, or page-anchor link.",
      );
      reportLocalValidation(true);
      return;
    }
    setValidationMessage("");
    reportLocalValidation(false);
    editor
      .chain()
      .focus()
      .extendMarkRange("link")
      .setLink({ href })
      .run();
  }

  return (
    <div
      ref={rootRef}
      className="rich-text-editor rendered-rich-text"
      data-invalid={invalid || validationMessage !== ""}
      onBlur={(event) => {
        if (refusalRef.current?.state !== "typing") return;
        if (focusStaysIn(event.relatedTarget, rootRef.current)) return;
        showDraftAfterRefusal();
        showValue();
      }}
    >
      <div
        className="rich-text-toolbar"
        role="toolbar"
        {...(labelledBy === undefined
          ? { "aria-label": `Text formatting for ${label}` }
          : { "aria-labelledby": labelledBy })}
      >
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("bold") ?? false}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          Bold
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("italic") ?? false}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          Italic
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false}
          onClick={() =>
            editor?.chain().focus().toggleHeading({ level: 2 }).run()
          }
        >
          Heading
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("bulletList") ?? false}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          Bullets
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("orderedList") ?? false}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          Numbered
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("blockquote") ?? false}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          Quote
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={editor?.isActive("link") ?? false}
          onClick={setLink}
        >
          Link
        </button>
        {media === undefined ? null : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPickerOpen(true)}
          >
            Add photo
          </button>
        )}
      </div>
      {/* Before the body, so a screen reader reads the warning first. */}
      <ChangedElsewhereAnnouncer shown={changedElsewhere} />
      <EditorContent editor={editor} />
      {changedElsewhere ? (
        <ChangedElsewhereNotice
          ref={noticeRef}
          onUseOtherTabText={loadOtherTabText}
          onButtonBlur={(event) => {
            if (focusStaysIn(event.relatedTarget, editor?.view.dom)) return;
            leave();
          }}
        />
      ) : null}
      {validationMessage === "" ? null : (
        <small id={validationMessageId} role="alert">{validationMessage}</small>
      )}
      {media === undefined ? null : (
        <MediaPicker
          open={pickerOpen}
          csrfToken={media.csrfToken}
          workspaceId={media.workspaceId}
          siteImages={media.siteImages}
          onChoose={(photo) => {
            if (editor === null) {
              return;
            }
            // The picker sets the photo; a separate prompt sets its
            // description, so alt text can be given per inline image. A
            // cancelled prompt leaves the image with no description.
            const description = window.prompt(
              "Describe this image for people who cannot see it. Leave blank for a decorative image.",
              "",
            );
            editor
              .chain()
              .focus()
              .setImage({
                src: photo.imageSrc,
                alt: description ?? "",
              })
              .run();
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}
