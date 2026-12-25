"use client";

import {
  cloneElement,
  Component,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  createUsePuck,
  Puck,
  registerOverlayPortal,
  useGetPuck,
  type Config,
  type Data,
  type PuckAction,
} from "@puckeditor/core";

import {
  hasImplicitItemId,
  languageName,
  newEditorSectionId,
  parseSerializedRichTextDocument,
  referencedPageComponentIds,
  serializeRichTextDocument,
  siteDesignAttributes,
  type CallToActionSection,
  type PageComponentField,
  type PageSection,
  type SerializedRichTextDocument,
  type SiteDefinition,
  type SiteLanguages,
  type SitePage,
} from "@humber-foundry/site-definition";

import {
  inlineFieldPath,
  sectionShownOnlyNote,
} from "../src/editor-language";
import { pageCompositionFailureMessage } from "../src/page-composition-failure-message";
import { definitionToPuckData, puckDataToDefinition } from "../src/page-composition-puck";
import { canvasTextRefusal } from "../src/canvas-text-refusal";
import { panelTextErrorKey, panelTextPath } from "../src/panel-text-path";
import { withOriginalDefaultText } from "../src/duplicated-item-text";
import {
  randomItemIdPart,
  registeredFieldOf,
  withNewListItemIds,
  type CopiedText,
} from "../src/new-list-item-ids";
import { sectionAsSaveBuildsIt } from "../src/panel-text-section";
import {
  canvasRefusedRichTextAfterLeavingMessage,
  canvasRefusedWhileTypingMessage,
  fieldCannotStoreTextMessage,
  refusedAfterLeavingMessage,
  refusedInFieldStatusMessage,
  refusedRichText,
  refusedRichTextAfterLeavingMessage,
  refusedRichTextInFieldStatusMessage,
  refusedWhileTypingMessage,
  type RefusedText,
} from "../src/refused-text-messages";
import { CanvasImageField, type OpenPhotoPicker } from "./canvas-image-field";
import { ChangePhotoField, type EditorMediaContext } from "./change-photo-field";
import {
  ChangedElsewhereAnnouncer,
  ChangedElsewhereNotice,
  FieldAnnouncer,
  focusStaysIn,
} from "./changed-elsewhere-notice";
import {
  InlineText,
  MissingTranslationText,
  OutOfDateMark,
  type CanvasTypingFlush,
} from "./inline-text";
import type { ChosenPhoto } from "./media-gallery-item";
import { MediaPicker } from "./media-picker";
import type {
  InlineImageRenderer,
  InlineTextRenderer,
  MissingTranslationTextRenderer,
} from "../foundry/page-component-renderers";
import { RichTextEditor, type RichTextRefusal } from "./rich-text-editor";
import { SiteSection } from "./site-renderer";
import {
  asRegisteredPageSection,
  createPuckField,
  inlineEditedImageFields,
  inlineEditedTextFields,
  installedPageComponentRegistry,
  type InstalledPageComponentRegistration,
} from "../foundry/page-components";

/**
 * What every text on the canvas needs to know about the language the owner
 * edits in (#299). It reaches the sections through context, so a change to
 * the missing texts redraws their marks without rebuilding the canvas.
 */
type CanvasTextContext = Readonly<{
  page: SitePage | undefined;
  /** The field paths that have no translation in the language shown. */
  missingPaths: ReadonlySet<string>;
  /** The mark beside a missing text, such as "needs French". */
  missingLabel: string;
  /**
   * The field paths whose translation must be checked, because the
   * default-language text changed after it was written (#300).
   */
  outOfDatePaths: ReadonlySet<string>;
  /** The out-of-date mark, such as "English changed — check this". */
  outOfDateLabel: string;
  /**
   * The field paths among `outOfDatePaths` whose translation was not
   * checked against any default-language text (#391).
   */
  notCheckedPaths: ReadonlySet<string>;
  /** The mark beside such a text: "Not checked yet — check this". */
  notCheckedLabel: string;
  /** The site's languages, and the one the owner edits in. */
  siteLanguages: SiteLanguages | undefined;
  language: string | undefined;
  /**
   * The working draft in the default language, with the Owner's unsaved
   * edits, or `undefined` when the host does not give it. A copy that
   * "Duplicate" makes in another language takes its texts from it (#506).
   */
  workingDefinition(): SiteDefinition | undefined;
  /** Shows or hides one section of the page in one language. */
  onSectionShown(sectionId: string, language: string, shown: boolean): void;
  onTextFocus(fieldPath: string): void;
  /** True while the editor takes no edits: canvas texts take no typing. */
  locked: boolean;
  /** Whether the editor is locked now, for a commit that comes after the render. */
  isLocked(): boolean;
  /** The field paths a conflict lists as changed elsewhere (#462). */
  conflictPaths: ReadonlySet<string>;
  /** Where the canvas text with the caret puts its flush (#462). */
  typing: CanvasTypingFlush | undefined;
}>;

/** The mark of one canvas text to check (#391). */
function canvasCheckLabel(context: CanvasTextContext, fieldPath: string): string {
  return context.notCheckedPaths.has(fieldPath)
    ? context.notCheckedLabel
    : context.outOfDateLabel;
}

const CanvasText = createContext<CanvasTextContext>({
  page: undefined,
  missingPaths: new Set(),
  missingLabel: "",
  outOfDatePaths: new Set(),
  outOfDateLabel: "",
  notCheckedPaths: new Set(),
  notCheckedLabel: "",
  siteLanguages: undefined,
  language: undefined,
  workingDefinition: () => undefined,
  onSectionShown: () => undefined,
  onTextFocus: () => undefined,
  locked: false,
  isLocked: () => false,
  conflictPaths: new Set(),
  typing: undefined,
});

/**
 * The check of a section's canvas texts (#488). It gives why the schema
 * refuses a new text, for the text to say, or null when the schema takes
 * it. `withText` builds the section with the new text at a path, and
 * `errorKey` gives the key of that text in the schema's errors.
 */
function canvasTextCheck(
  withText: (path: string, next: string) => unknown,
  errorKey: (path: string) => string,
): (path: string, next: string) => string | null {
  return (path, next) =>
    canvasTextRefusal(
      installedPageComponentRegistry.validate(withText(path, next)),
      errorKey(path),
    );
}

/**
 * The props every in-place text on the canvas shares: its field path, and
 * its "needs French" mark when it has no translation.
 */
function useCanvasTextProps(section: PageSection) {
  const context = useContext(CanvasText);
  return (placeInSection: string) => {
    const fieldPath =
      context.page === undefined
        ? undefined
        : inlineFieldPath(context.page, section, placeInSection);
    return {
      fieldPath,
      needsTranslation:
        fieldPath !== undefined && context.missingPaths.has(fieldPath)
          ? context.missingLabel
          : undefined,
      outOfDateMark:
        fieldPath !== undefined && context.outOfDatePaths.has(fieldPath)
          ? canvasCheckLabel(context, fieldPath)
          : undefined,
      onFocusText: () => {
        if (fieldPath !== undefined) context.onTextFocus(fieldPath);
      },
      // The lock and what a conflict says about this text (#462).
      lock: {
        locked: context.locked,
        conflictedElsewhere:
          fieldPath !== undefined && context.conflictPaths.has(fieldPath),
        typing: context.typing,
      },
    };
  };
}

/**
 * A text that is not an in-place canvas text: a field in the side panel, or
 * the rich-text body on the canvas. It carries its field path, so "Next
 * missing text" can find it. With no translation it shows its text dimmed
 * and the "needs French" mark. When the owner puts the caret in it, the
 * editor hears which text it is, so the toolbar can offer "Same in French".
 */
function TranslatableTextHolder({
  fieldPath,
  onFocusText,
  children,
}: {
  fieldPath: string | undefined;
  onFocusText?(): void;
  children: ReactNode;
}) {
  const context = useContext(CanvasText);
  const { highlighted, ref } = useMissingTextHighlight(
    useContext(HighlightContext),
    fieldPath,
  );
  if (fieldPath === undefined) return <>{children}</>;
  const missing = context.missingPaths.has(fieldPath);
  const className = [
    missing ? "editor-field-missing" : "",
    highlighted ? "editor-field-highlight" : "",
  ]
    .filter((name) => name !== "")
    .join(" ");
  return (
    <div
      ref={ref}
      data-field-path={fieldPath}
      className={className === "" ? undefined : className}
      aria-current={highlighted ? "true" : undefined}
      onFocusCapture={() => {
        onFocusText?.();
        context.onTextFocus(fieldPath);
      }}
    >
      {missing ? (
        <span className="needs-translation-mark">{context.missingLabel}</span>
      ) : null}
      {context.outOfDatePaths.has(fieldPath) ? (
        <OutOfDateMark label={canvasCheckLabel(context, fieldPath)} />
      ) : null}
      {children}
    </div>
  );
}

/**
 * The field path of a side-panel field of the selected section. Puck names a
 * nested field such as `cards[1].title`; the canvas names it `cards.1.title`.
 */
function useSelectedSectionFieldPath(name: string): string | undefined {
  const { page } = useContext(CanvasText);
  const sectionId = useVisualPuck((state) => {
    const id = state.selectedItem?.props.id;
    return typeof id === "string" ? id : undefined;
  });
  const section = page?.sections.find(({ id }) => id === sectionId);
  if (page === undefined || section === undefined) return undefined;
  return inlineFieldPath(page, section, panelTextPath(name));
}

/**
 * A plain text field of the selected section, in the side panel. Puck gives
 * a text field its value, its label and `onChange`; the rich-text body
 * handles another tab's change itself, so it gives neither.
 */
function PanelTextField({
  name,
  label,
  value,
  onChange,
  children,
}: {
  name: string;
  label?: string;
  value?: unknown;
  onChange?(value: unknown): void;
  children: ReactNode;
}) {
  return (
    <TranslatableTextHolder fieldPath={useSelectedSectionFieldPath(name)}>
      {onChange === undefined ? (
        children
      ) : (
        <PanelChangedElsewhere
          name={name}
          label={label ?? name}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        >
          {children}
        </PanelChangedElsewhere>
      )}
    </TranslatableTextHolder>
  );
}

/**
 * A list field of the selected section, in the side panel (#506). Puck's own
 * list field sends each change of the list with the `onChange` of its props:
 * "Add item", "Duplicate", "Delete", a reorder, and a change of a text inside
 * an item. The field gets a checked `onChange` in its place.
 *
 * In a registered section, an item of a list whose items get an id that the
 * list does not declare gets its own id here, before the list goes to Puck:
 * an item with no id, or with an id that an earlier item already has. So the
 * canvas draws the item with its id, and the save stores the same id. A list
 * with every id present and different goes to Puck unchanged.
 *
 * In a language that is not the site's default language, the copy that
 * "Duplicate" makes takes the default-language texts of the item it copies,
 * from the working draft (`withOriginalDefaultText`). So the copy never
 * stores the texts of the language shown as its default-language texts.
 */
function PanelListField({
  name,
  onChange,
  children,
}: {
  name: string;
  onChange?(value: unknown, ui?: unknown): void;
  children: ReactNode;
}) {
  const { page, language, siteLanguages, workingDefinition } = useContext(CanvasText);
  const selectedItem = useVisualPuck((state) => state.selectedItem);
  const registration =
    selectedItem === null || selectedItem === undefined
      ? undefined
      : installedPageComponentRegistry.components[selectedItem.type];
  const props = selectedItem?.props as Record<string, unknown> | undefined;
  const field =
    registration === undefined ? undefined : registeredFieldOf(registration.fields, name);
  if (
    onChange === undefined ||
    selectedItem === null ||
    selectedItem === undefined ||
    props?.type !== "registered" ||
    field === undefined ||
    !hasImplicitItemId(field) ||
    !isValidElement<{ onChange?(value: unknown, ui?: unknown): void }>(children)
  ) {
    return <>{children}</>;
  }
  // The id the section is stored under, as the canvas and the save name it.
  const sectionId = asRegisteredPageSection(selectedItem.type, props, page?.id ?? "").id;
  // In a language that is not the default language, a copy takes the
  // default-language texts of the item it copies, not the texts shown.
  const otherLanguage =
    language !== undefined && siteLanguages !== undefined && language !== siteLanguages.default;
  const copiedText: CopiedText | undefined =
    !otherLanguage || page === undefined
      ? undefined
      : (copy, originalId, renamed) => {
          const definition = workingDefinition();
          if (definition === undefined) {
            console.error(
              `The editor has no working draft, so the copy of the list item ${originalId} ` +
                `in the section ${sectionId} keeps the text it was copied with.`,
            );
            return copy;
          }
          return withOriginalDefaultText(copy, originalId, renamed, {
            definition,
            pageId: page.id,
            sectionId,
            pageComponents: installedPageComponentRegistry,
          });
        };
  return cloneElement(children, {
    onChange: (value: unknown, ui?: unknown) =>
      onChange(withNewListItemIds(sectionId, field, value, randomItemIdPart, copiedText), ui),
  });
}

/**
 * How many frames the side-panel button waits for Puck to show the other
 * tab's text in the field before it puts the caret back. Puck shows it one
 * or two renders after the field loses the caret. After this many frames,
 * the caret goes back anyway.
 */
const framesToWaitForPuck = 10;

/**
 * The selected section with one side-panel value changed: a text (#506), or
 * a rich-text document (#516). It is built the way `accept` builds a section
 * from Puck's props, so the check sees what the save would see. A new list
 * item gets its id there too.
 */
function sectionWithPanelText(
  registration: InstalledPageComponentRegistration,
  props: Record<string, unknown>,
  path: string,
  next: unknown,
  pageId: string,
): PageSection {
  const nextProps = setAtPath(props, path.split("."), next) as Record<string, unknown>;
  // `puckPropsToSection` reads only the `type` of the section it is given.
  // The props carry it: "registered", or the typed section's own type.
  return sectionAsSaveBuildsIt(
    registration,
    puckPropsToSection(registration, props as unknown as PageSection, nextProps, pageId),
  );
}

/**
 * A side-panel text that was not saved (#506): the text, why, and which
 * field. `key` is `panelFieldKey` of the field. `sectionId` lets the editor
 * drop the message when the Owner removes the section.
 */
type PanelNotSaved = RefusedText &
  Readonly<{
    key: string;
    sectionId: string;
    label: string;
    /** A rich text with a picture and no words has its own sentence (#516). */
    hasPicture?: boolean;
  }>;

/** One side-panel field: its section and its path in that section. */
function panelFieldKey(sectionId: string, path: string): string {
  return `${sectionId}:${path}`;
}

/**
 * How a side-panel field tells the editor about a text that was not saved
 * (#506). While the field shows its own message, the editor only notes it.
 * When the field goes from view, the editor's status line says it.
 */
type PanelRefusalReport = Readonly<{
  /** The Owner left the field. The field shows the message itself. */
  left(entry: PanelNotSaved): void;
  /** The field is gone: the Owner selected another section. */
  gone(entry: PanelNotSaved): void;
  /** The Owner typed in the field again: the message ends. */
  cleared(key: string): void;
}>;

const PanelRefusals = createContext<PanelRefusalReport>({
  left: () => undefined,
  gone: () => undefined,
  cleared: () => undefined,
});

/**
 * A side-panel text field of the selected section, with two messages.
 *
 * Another tab's change (#427). Puck does not write a new value into a field
 * that has the caret, so the Owner's typing stays. A message then says
 * another tab changed the text, with a button that loads it. The Owner's
 * next keystroke sends the Owner's text, as one undo step. The message
 * stays until the Owner leaves the field and its button.
 *
 * A text that the section's check refuses (#506, as #485 does for a page
 * field). Each keystroke is checked before it goes to Puck. A refused text
 * is not sent: it never goes into Puck's data, the draft, a save or the
 * recovery record, so it cannot stop a later change on the page. The field
 * keeps it while the Owner is in it, and says why. When the Owner leaves,
 * or the editor locks, Puck shows the draft's text in the field, and the
 * field says what was not saved until the Owner's next keystroke in it.
 */
function PanelChangedElsewhere({
  name,
  label,
  value,
  onChange,
  children,
}: {
  name: string;
  label: string;
  value: string;
  onChange(value: unknown): void;
  children: ReactNode;
}) {
  const fieldHolder = useRef<HTMLDivElement>(null);
  const otherTabValue = useRef(value);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const { page, locked } = useContext(CanvasText);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const report = useContext(PanelRefusals);
  const dispatch = useVisualPuck((state) => state.dispatch);
  const selectedItem = useVisualPuck((state) => state.selectedItem);
  const path = panelTextPath(name);
  const sectionId =
    typeof selectedItem?.props.id === "string" ? selectedItem.props.id : "";
  // The values a keystroke, a blur or the unmount read.
  const panelState = useRef({ selectedItem, pageId: "", sectionId, label, report });
  panelState.current = { selectedItem, pageId: page?.id ?? "", sectionId, label, report };
  // The refused text the field shows while the Owner is in it (#506).
  const [refused, setRefused] = useState<RefusedText | null>(null);
  const refusedRef = useRef(refused);
  // The refused text the Owner left, quoted until the next keystroke.
  const [notSaved, setNotSaved] = useState<RefusedText | null>(null);
  const notSavedRef = useRef(notSaved);
  const messageId = useId();
  const panelInput = () =>
    fieldHolder.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea",
    ) ?? null;

  const showRefused = (next: RefusedText | null) => {
    refusedRef.current = next;
    setRefused(next);
  };
  const showNotSaved = (next: RefusedText | null) => {
    notSavedRef.current = next;
    setNotSaved(next);
  };
  /** The field's key: its section and its path. */
  const fieldKey = () => panelFieldKey(panelState.current.sectionId, path);
  const entry = (text: RefusedText): PanelNotSaved => ({
    ...text,
    key: fieldKey(),
    sectionId: panelState.current.sectionId,
    label: panelState.current.label,
  });

  /**
   * Why the section's check refuses `next` in this field, or `null`. It is
   * the check a canvas text makes (#488), with the page field's sentence
   * for a reason that names no other sentence.
   */
  const refusalOf = (next: string): string | null => {
    const { selectedItem: item, pageId } = panelState.current;
    if (item === null || item === undefined) return null;
    const registration = installedPageComponentRegistry.components[item.type];
    if (registration === undefined) return null;
    const props = item.props as Record<string, unknown>;
    return canvasTextRefusal(
      installedPageComponentRegistry.validate(
        sectionWithPanelText(registration, props, path, next, pageId),
      ),
      panelTextErrorKey(String(props.id), props.type === "registered", path),
      fieldCannotStoreTextMessage,
    );
  };

  /** Each keystroke in the field: a text the check refuses is not sent. */
  const changeChecked = (next: unknown) => {
    // The next keystroke ends the message about a text that was not saved.
    if (notSavedRef.current !== null) showNotSaved(null);
    panelState.current.report.cleared(fieldKey());
    const reason = typeof next === "string" ? refusalOf(next) : null;
    if (reason !== null) {
      showRefused({ text: next as string, reason });
      return;
    }
    if (refusedRef.current !== null) showRefused(null);
    onChange(next);
  };

  /**
   * The Owner left the field, or the editor locked it. Puck shows the
   * draft's text in a field that has no focus, and the field quotes the
   * refused text.
   */
  const leaveRefused = () => {
    const left = refusedRef.current;
    if (left === null) return;
    showRefused(null);
    showNotSaved(left);
    panelState.current.report.left(entry(left));
  };

  useLayoutEffect(() => {
    const element = fieldHolder.current;
    const input = panelInput();
    if (element === null || input === null) return;
    if (!element.contains(element.ownerDocument.activeElement)) {
      // Another tab's message stays for as long as a lock lasts (#462),
      // also when another tab changes the text again.
      if (!lockedRef.current) setChangedElsewhere(false);
    } else if (input.value !== value) {
      otherTabValue.current = value;
      setChangedElsewhere(true);
    }
  }, [value]);

  // A lock counts as leaving for a refused text: a refused text never stays
  // in a field the Owner cannot change (#506, as #485 and #488 do). Puck
  // loads the page's value only into a field with no focus. So the field
  // gives up the focus, and Puck is told it has none. After the lock, a key
  // then goes into the field only when the Owner clicks it again. Another
  // tab's message stays (#462).
  useLayoutEffect(() => {
    if (!locked || refusedRef.current === null) return;
    leaveRefused();
    dispatch({ type: "setUi", ui: { field: { focus: null } } });
    const input = panelInput();
    if (input !== null && input.ownerDocument.activeElement === input) input.blur();
    // leaveRefused and panelInput read refs and elements only, and dispatch
    // does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  // A field that goes from view with a text that was not saved tells the
  // editor, so the status line says it (#506).
  useEffect(
    () => () => {
      const pending = refusedRef.current ?? notSavedRef.current;
      if (pending !== null) panelState.current.report.gone(entry(pending));
    },
    // entry and the refs are read when the field goes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const message =
    refused !== null
      ? refusedWhileTypingMessage(refused.reason)
      : notSaved !== null
        ? refusedAfterLeavingMessage(notSaved)
        : undefined;

  // Puck draws the input, and gives it no way to take more attributes. So
  // the message is tied to it here: `aria-invalid`, and `aria-describedby`
  // with the message's id. React does not change attributes it did not set.
  useLayoutEffect(() => {
    const input = panelInput();
    if (input === null) return;
    const ids = (input.getAttribute("aria-describedby") ?? "")
      .split(/\s+/u)
      .filter((id) => id !== "" && id !== messageId);
    if (message === undefined) {
      input.removeAttribute("aria-invalid");
    } else {
      input.setAttribute("aria-invalid", "true");
      ids.push(messageId);
    }
    if (ids.length === 0) input.removeAttribute("aria-describedby");
    else input.setAttribute("aria-describedby", ids.join(" "));
    // panelInput reads the element only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, messageId]);

  /**
   * Puck loads the page's value into a field only while the field does not
   * have the caret. So the button leaves the field, sends the other tab's
   * text again if the Owner typed after it came (one new undo step), and
   * puts the caret back at the end when the field shows the text. The other
   * tab's text replaces a refused text, with no message about it (#506).
   */
  const loadOtherTabText = () => {
    const input = panelInput();
    if (input === null) return;
    const text = otherTabValue.current;
    setChangedElsewhere(false);
    showRefused(null);
    showNotSaved(null);
    panelState.current.report.cleared(fieldKey());
    (input.ownerDocument.activeElement as HTMLElement | null)?.blur();
    if (value !== text) onChange(text);
    let frames = 0;
    const putCaretBack = () => {
      if (input.value !== text && frames++ < framesToWaitForPuck) {
        requestAnimationFrame(putCaretBack);
        return;
      }
      input.focus();
      input.setSelectionRange(text.length, text.length);
    };
    requestAnimationFrame(putCaretBack);
  };

  // Puck's own field sends each keystroke with the `onChange` of its props.
  // The field gets the checked one in its place.
  const field = isValidElement<{ onChange?(value: unknown): void }>(children)
    ? cloneElement(children, { onChange: changeChecked })
    : children;

  return (
    <div
      ref={fieldHolder}
      style={{ display: "contents" }}
      onBlur={(event) => {
        if (focusStaysIn(event.relatedTarget, fieldHolder.current)) {
          // Between the field and its button, the Owner is still in the
          // field: Puck must not load the page's value into it yet.
          event.stopPropagation();
          return;
        }
        // Another tab's message stays for as long as a lock lasts (#462).
        if (!lockedRef.current) setChangedElsewhere(false);
        leaveRefused();
      }}
    >
      <ChangedElsewhereAnnouncer shown={changedElsewhere} />
      <FieldAnnouncer text={message ?? ""} />
      {field}
      {message !== undefined ? (
        <small id={messageId} className="panel-field-refused" data-refused-text="">
          {message}
        </small>
      ) : null}
      {changedElsewhere ? (
        <ChangedElsewhereNotice onUseOtherTabText={loadOtherTabText} />
      ) : null}
    </div>
  );
}

/**
 * A typed foundation section on the canvas — hero, services, proof. While it is
 * the selected section its text renders editable in place, the same as a
 * registered section: click into a sentence and type. Every section on the
 * canvas edits on the page; the side panel is for what cannot be done there.
 *
 * Typed sections carry their fields flat on the Puck props, where a registered
 * section nests them under `props`, so this commits against the flat object.
 */
function EditableTypedSection({
  definition,
  section,
  puckProps,
  registration,
  disabled,
}: {
  definition: SiteDefinition;
  section: PageSection;
  puckProps: Record<string, unknown>;
  registration: InstalledPageComponentRegistration;
  disabled: boolean;
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const getSelectorForId = useVisualPuck((state) => state.getSelectorForId);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const textProps = useCanvasTextProps(section);
  const { page } = useContext(CanvasText);
  const commitTarget = useCommitTarget(section.id, registration.type);

  const selector = getSelectorForId(section.id);
  const isSelected =
    !disabled &&
    selector !== undefined &&
    selected !== null &&
    selected.index === selector.index &&
    (selected.zone ?? rootZone) === (selector.zone ?? rootZone);

  /** The section's props and the section with one text changed. */
  const withText = (path: string, next: string, props = puckProps) => {
    const nextProps = setAtPath(
      props,
      path.split("."),
      next,
    ) as Record<string, unknown>;
    // The page id builds the id of a registered section only. This section
    // is a typed one, so its id comes from its props as it is.
    const nextSection = puckPropsToSection(
      registration,
      section,
      nextProps,
      page?.id ?? "",
    );
    return { nextProps, nextSection };
  };

  const checkText = canvasTextCheck(
    (path, next) => withText(path, next).nextSection,
    (path) => `${section.id}.${path}`,
  );

  // The schema decides what is allowed. A refused value — emptied text, a
  // malformed destination — is not taken: the text says why and shows the
  // draft's text again (#488), rather than the value entering the canvas and
  // breaking the section's render.
  // A locked editor takes no change from the canvas (#462). Gives why a
  // change was not taken, or undefined when it was.
  const commitField = (path: string, next: string): string | undefined => {
    const target = commitTarget();
    if (typeof target === "string") return target;
    const { nextProps, nextSection } = withText(path, next, target.props);
    // A deliberate guard: the commit does not trust the text's own refusal state.
    if (!installedPageComponentRegistry.validate(nextSection).ok) return photoNotChanged.refused;
    dispatch({
      type: "replace",
      destinationIndex: target.selector.index,
      destinationZone: target.selector.zone,
      data: { type: registration.type, props: { ...nextProps, id: section.id } },
      recordHistory: true,
    });
    return undefined;
  };

  const selectSection = () => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return;
    dispatch({
      type: "setUi",
      ui: { itemSelector: { index: liveSelector.index, zone: liveSelector.zone } },
    });
  };

  // Rendered whether or not the section is selected, so the first click lands
  // on editable text rather than being spent selecting the section.
  const inlineText: InlineTextRenderer = (path, value, options) => {
    const { fieldPath, needsTranslation, outOfDateMark, onFocusText, lock } = textProps(path);
    return (
      <InlineText
        {...lock}
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        outOfDateMark={outOfDateMark}
        onCommit={(next) => commitField(path, next) === undefined}
        refusal={(next) => checkText(path, next)}
        onSelectSection={() => {
          selectSection();
          onFocusText();
        }}
      />
    );
  };

  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <SiteSection
        section={section}
        definition={definition}
        editingSurface
        inlineText={inlineText}
      />
    </div>
  );
}

/** Set one dot-path field ("principles.2.text") in a props object, immutably. */
function setAtPath(
  value: unknown,
  segments: ReadonlyArray<string>,
  next: unknown,
): unknown {
  if (segments.length === 0) return next;
  const [head, ...rest] = segments;
  if (Array.isArray(value)) {
    const index = Number(head);
    return value.map((item, at) =>
      at === index ? setAtPath(item, rest, next) : item,
    );
  }
  if (typeof value === "object" && value !== null) {
    return {
      ...(value as Record<string, unknown>),
      [head!]: setAtPath((value as Record<string, unknown>)[head!], rest, next),
    };
  }
  return value;
}

/**
 * A registered section on the canvas. While it is the selected section, its
 * text renders editable in place — click into a sentence and type; the value
 * commits when focus leaves it. Selection is the unlock, so a stray click on
 * an unselected section cannot change words by mistake.
 */
function EditableRegisteredSection({
  definition,
  section,
  disabled,
  media,
  openPhotoPicker,
}: {
  definition: SiteDefinition;
  section: PageSection & Readonly<{ type: "registered" }>;
  disabled: boolean;
  media: EditorMediaContext | undefined;
  openPhotoPicker: OpenPhotoPicker;
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const getSelectorForId = useVisualPuck((state) => state.getSelectorForId);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const textProps = useCanvasTextProps(section);
  const commitTarget = useCommitTarget(section.id, section.component);

  const selector = getSelectorForId(section.id);
  const isSelected =
    !disabled &&
    selector !== undefined &&
    selected !== null &&
    selected.index === selector.index &&
    (selected.zone ?? rootZone) === (selector.zone ?? rootZone);

  const checkText = canvasTextCheck(
    (path, next) => ({ ...section, props: setAtPath(section.props, path.split("."), next) }),
    (path) => `${section.id}.props.${path}`,
  );

  // One commit path for everything edited on the page itself. The schema
  // decides what is allowed; a refused value — emptied text, a malformed
  // destination — is not taken. A text then says why and shows the draft's
  // text again (#488), instead of the value entering the canvas and breaking
  // the section's render.
  // A locked editor takes no change from the canvas (#462). Gives why a
  // change was not taken, or undefined when it was.
  const commitField = (path: string, next: string): string | undefined => {
    const target = commitTarget();
    if (typeof target === "string") return target;
    // The section's fields as the render reads them. The page id builds only
    // the section id, which the commit does not take from here.
    const current = asRegisteredPageSection(section.component, target.props, "").props;
    const nextProps = setAtPath(
      current,
      path.split("."),
      next,
    ) as Record<string, unknown>;
    const registration =
      installedPageComponentRegistry.components[section.component];
    if (
      registration === undefined ||
      !registration.validate({ ...section, props: nextProps }).ok
    ) {
      return photoNotChanged.refused;
    }
    dispatch({
      type: "replace",
      destinationIndex: target.selector.index,
      destinationZone: target.selector.zone,
      data: {
        type: section.component,
        props: {
          id: section.id,
          type: section.type,
          component: section.component,
          ...nextProps,
        },
      },
      recordHistory: true,
    });
    return undefined;
  };

  const selectSection = () => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return;
    dispatch({
      type: "setUi",
      ui: { itemSelector: { index: liveSelector.index, zone: liveSelector.zone } },
    });
  };

  // Rendered whether or not the section is selected, so the first click lands
  // on editable text rather than being spent selecting the section.
  const inlineText: InlineTextRenderer = (path, value, options) => {
    const { fieldPath, needsTranslation, outOfDateMark, onFocusText, lock } = textProps(path);
    return (
      <InlineText
        {...lock}
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        outOfDateMark={outOfDateMark}
        onCommit={(next) => commitField(path, next) === undefined}
        refusal={(next) => checkText(path, next)}
        onSelectSection={() => {
          selectSection();
          onFocusText();
        }}
      />
    );
  };

  // A text the section does not edit in place still shows that it has no
  // translation, the same way an in-place text does (#341).
  const missingTranslationText: MissingTranslationTextRenderer = (path, value) => (
    <MissingTranslationText
      key={path}
      value={value}
      needsTranslation={textProps(path).needsTranslation}
      outOfDateMark={textProps(path).outOfDateMark}
    />
  );

  // A photo is changed on the image itself, not in the side panel. The control
  // appears only while the section is selected and the picker's site context is
  // present; otherwise the section draws its plain photo.
  const inlineImage: InlineImageRenderer | undefined =
    isSelected && media !== undefined
      ? (path, displaySrc, options) => (
          <CanvasImageField
            key={path}
            displaySrc={displaySrc}
            alt={options.alt}
            openPhotoPicker={openPhotoPicker}
            onChange={(next) => commitField(path, next)}
          />
        )
      : undefined;

  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <SiteSection
        section={section}
        definition={definition}
        inlineText={inlineText}
        missingTranslationText={missingTranslationText}
        inlineImage={inlineImage}
        editingSurface
      />
    </div>
  );
}

const useVisualPuck = createUsePuck();

/** Why a canvas commit was not taken, in the words the Owner reads (#581). */
const photoNotChanged = {
  gone: "The photo was not changed, because its section is no longer on this page.",
  locked: "The photo was not changed, because the page cannot be edited right now.",
  refused: "The photo was not changed, because it cannot be used here.",
} as const;

/**
 * Where a canvas commit lands, and the section props it builds on: Puck's
 * data at the commit, not the render's. A photo is chosen long after the
 * render that opened the picker, and another tab's merge, a removed section
 * or a lock can come between (#581). Gives the reason instead when the
 * editor is locked, or the section is gone or is now another kind.
 */
function useCommitTarget(id: string, puckType: string) {
  const getPuck = useGetPuck();
  const { isLocked } = useContext(CanvasText);
  return () => {
    if (isLocked()) return photoNotChanged.locked;
    const puck = getPuck();
    const selector = puck.getSelectorForId(id);
    // After setData, Puck keeps a removed section in its index, and its
    // selector then has index -1. A node Puck never had also throws in
    // getItemById, so the selector is checked first.
    if (selector === undefined || selector.index < 0) return photoNotChanged.gone;
    const item = puck.getItemById(id);
    if (item?.type !== puckType) return photoNotChanged.gone;
    return { selector, props: item.props as Record<string, unknown> };
  };
}

const ignoreRichTextValidation = () => undefined;
const ignoreTextFocus = () => undefined;
const ignoreSectionShown = () => undefined;
const ignoreSectionAdded = () => undefined;
const noMissingPaths: ReadonlySet<string> = new Set();
/**
 * Every plain text field in the side panel shows its translation state, the
 * same way a text on the canvas does (spec #291 section 4.2). A list item
 * that the Owner makes in the side panel gets its own id (#506).
 */
const panelFieldOverrides = {
  fieldTypes: { text: PanelTextField, textarea: PanelTextField, array: PanelListField },
  iframe: CanvasFrame,
};
const hiddenField = Object.freeze({
  type: "custom" as const,
  visible: false,
  render: () => <></>,
});

function RenderedCallToActionSection({
  definition,
  section,
  disabled,
  onValidationChange,
}: {
  definition: SiteDefinition;
  section: CallToActionSection;
  disabled: boolean;
  onValidationChange(source: string, invalid: boolean): void;
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const getSelectorForId = useVisualPuck((state) => state.getSelectorForId);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const textProps = useCanvasTextProps(section);
  const bodyText = textProps("body");
  const commitTarget = useCommitTarget(section.id, "callToAction");
  const portalRef = useRef<HTMLDivElement>(null);
  // A body that the section's check refused (#516). It is not sent to Puck,
  // so the canvas never draws a section that fails its check. The body says
  // why with the canvas sentences (#488), and a lock counts as leaving.
  const [bodyRefusal, setBodyRefusal] = useState<RichTextRefusal | null>(null);
  const bodyMessageId = `${section.id}-rendered-body-refused`;
  const bodyMessage =
    bodyRefusal === null
      ? undefined
      : bodyRefusal.state === "typing"
        ? canvasRefusedWhileTypingMessage(bodyRefusal.reason)
        : canvasRefusedRichTextAfterLeavingMessage(
            refusedRichText(bodyRefusal.value, bodyRefusal.reason),
          );

  useEffect(() => {
    if (portalRef.current === null) return;
    return registerOverlayPortal(portalRef.current, { disableDragOnFocus: true });
  }, []);

  const selector = getSelectorForId(section.id);
  const isSelected =
    !disabled &&
    selector !== undefined &&
    selected !== null &&
    selected.index === selector.index &&
    (selected.zone ?? rootZone) === (selector.zone ?? rootZone);

  const checkText = canvasTextCheck(
    (path, next) => setAtPath(section, path.split("."), next),
    (path) => `${section.id}.${path}`,
  );

  // The eyebrow and title sit beside the rich-text body as plain text, so they
  // edit on the page like every other section's words. The body keeps its own
  // rich-text island below.
  // A locked editor takes no change from the canvas (#462). Gives why a
  // change was not taken, or undefined when it was.
  const commitField = (path: string, next: string): string | undefined => {
    const target = commitTarget();
    if (typeof target === "string") return target;
    // Puck holds this section's props as the whole section.
    const nextSection = setAtPath(
      target.props,
      path.split("."),
      next,
    ) as CallToActionSection;
    // A deliberate guard: the commit does not trust the text's own refusal state.
    if (!installedPageComponentRegistry.validate(nextSection).ok) return photoNotChanged.refused;
    dispatch({
      type: "replace",
      destinationIndex: target.selector.index,
      destinationZone: target.selector.zone,
      data: { type: "callToAction", props: { ...nextSection } },
      recordHistory: true,
    });
    return undefined;
  };

  const selectSection = () => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return;
    dispatch({
      type: "setUi",
      ui: { itemSelector: { index: liveSelector.index, zone: liveSelector.zone } },
    });
  };

  // Rendered whether or not the section is selected, so the first click lands
  // on editable text rather than being spent selecting the section.
  const inlineText: InlineTextRenderer = (path, value, options) => {
    const { fieldPath, needsTranslation, outOfDateMark, onFocusText, lock } = textProps(path);
    return (
      <InlineText
        {...lock}
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        outOfDateMark={outOfDateMark}
        onCommit={(next) => commitField(path, next) === undefined}
        refusal={(next) => checkText(path, next)}
        onSelectSection={() => {
          selectSection();
          onFocusText();
        }}
      />
    );
  };

  return (
    <div className="site-canvas" {...siteDesignAttributes(definition.design)}>
      <SiteSection
        section={section}
        definition={definition}
        inlineText={inlineText}
        callToActionBody={
          <TranslatableTextHolder
            fieldPath={bodyText.fieldPath}
            onFocusText={selectSection}
          >
            <div
              ref={portalRef}
              data-rendered-rich-text-editor={section.id}
              onClick={(event) => event.stopPropagation()}
            >
              <RichTextEditor
                id={`${section.id}-rendered-body-editor`}
                value={serializeRichTextDocument(section.body)}
                // Puck does not draw the section again when the lock starts,
                // so `disabled` can be out of date. The lock also comes from
                // the canvas context, which every lock change reaches (#462).
                disabled={disabled || bodyText.lock.locked}
                invalid={bodyMessage !== undefined}
                describedBy={
                  bodyMessage === undefined
                    ? `${section.id}_title`
                    : `${section.id}_title ${bodyMessageId}`
                }
                label="Body"
                onChange={(nextValue) => {
                  const selector = getSelectorForId(section.id);
                  if (selector === undefined) return;
                  const nextSection: CallToActionSection = {
                    ...section,
                    body: parseSerializedRichTextDocument(nextValue),
                  };
                  // The section's own check, the same one the save makes. A
                  // refused body is not sent (#516).
                  const refused = canvasTextRefusal(
                    installedPageComponentRegistry.validate(nextSection),
                    `${section.id}.body`,
                  );
                  if (refused !== null) return { refused };
                  dispatch({
                    type: "replace",
                    destinationIndex: selector.index,
                    destinationZone: selector.zone,
                    data: { type: "callToAction", props: { ...nextSection } },
                    recordHistory: true,
                  });
                  return { stored: nextValue };
                }}
                onValidationChange={(invalid) =>
                  onValidationChange(`${section.id}.body.rendered`, invalid)
                }
                onRefusalChange={setBodyRefusal}
              />
              <FieldAnnouncer text={bodyMessage ?? ""} />
              {bodyMessage === undefined ? null : (
                <small
                  id={bodyMessageId}
                  className="canvas-text-refused"
                  data-refused-text=""
                >
                  {bodyMessage}
                </small>
              )}
            </div>
          </TranslatableTextHolder>
        }
        editingSurface
      />
    </div>
  );
}

const rootZone = "root:default-zone";

/**
 * Puck caches each section's resolved permissions. The config's permission
 * getter reads live state, but the cache only refreshes when asked — so when
 * the definition changes (a section becoming referenced makes it protected),
 * the cache is told to re-resolve. Without this, Puck's own overlay could
 * offer Delete on a section the schema no longer allows removing.
 */
function PermissionRefresher({ definition }: { definition: SiteDefinition }) {
  const refreshPermissions = useVisualPuck((state) => state.refreshPermissions);
  useEffect(() => {
    refreshPermissions();
  }, [definition, refreshPermissions]);
  return null;
}

/**
 * The actions for whichever section is selected in the page. They sit at the
 * top of the side panel, directly above that section's fields, so selecting a
 * section brings everything about it to one place. There is no separate
 * arrange-the-page list: the page itself is the list.
 */
function SelectedSectionActions({
  disabled,
  protectedComponentIds,
}: {
  disabled: boolean;
  protectedComponentIds: ReadonlySet<string>;
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const content = useVisualPuck((state) => state.appState.data.content);
  const backContext = useContext(BackToPageSettings);
  const barRef = useRef<HTMLDivElement>(null);

  // On a phone the panel sits below the canvas, so selecting a section looked
  // like nothing happened. Nudge the panel into view — nearest edge only, so
  // the tapped section stays on screen.
  const selectionKey =
    selected === null ? null : `${selected.zone ?? rootZone}:${selected.index}`;
  useEffect(() => {
    if (selectionKey === null || barRef.current === null) return;
    if (!window.matchMedia("(max-width: 60rem)").matches) return;
    barRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectionKey]);

  if (
    selected === null ||
    (selected.zone !== undefined && selected.zone !== rootZone)
  ) {
    return (
      <p className="section-actions-hint">
        {content.length === 0
          ? "This page has no sections yet. Add one to start."
          : "Select a section in the page to edit or move it."}
      </p>
    );
  }

  const index = selected.index;
  const item = content[index];
  if (item === undefined) {
    return null;
  }
  const label =
    installedPageComponentRegistry.components[item.type]?.label ?? item.type;
  const id = String(item.props.id);
  const moveSelected = (destinationIndex: number) => {
    dispatch({
      type: "move",
      sourceIndex: index,
      sourceZone: rootZone,
      destinationIndex,
      destinationZone: rootZone,
      recordHistory: true,
    });
    // Puck clears the selection on move; the owner is still working with the
    // same section, so it stays selected at its new place.
    dispatch({
      type: "setUi",
      ui: { itemSelector: { index: destinationIndex, zone: rootZone } },
    });
  };

  return (
    <div
      className="section-actions"
      role="group"
      aria-label={`${label} section`}
      ref={barRef}
    >
      {/* On a desktop, the section's name is the way back to the page field
        * list (#512). A phone shows the plain name, and keeps Done. */}
      <button
        type="button"
        className="section-actions-back"
        aria-label={`${label}: back to page settings`}
        title="Back to page settings"
        onClick={() => goBackToPageSettings(backContext, dispatch)}
      >
        <span aria-hidden="true">‹</span>{" "}
        <span className="section-actions-label">{label}</span>
      </button>
      <span className="section-actions-name">{label}</span>
      <span className="section-actions-buttons">
        <button
          type="button"
          disabled={disabled || index === 0}
          aria-label="Move section up"
          title="Move section up"
          onClick={() => moveSelected(index - 1)}
        >
          ↑
        </button>
        <button
          type="button"
          disabled={disabled || index === content.length - 1}
          aria-label="Move section down"
          title="Move section down"
          onClick={() => moveSelected(index + 1)}
        >
          ↓
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label="Duplicate section"
          onClick={() => {
            dispatch({
              type: "duplicate",
              sourceIndex: index,
              sourceZone: rootZone,
              recordHistory: true,
            });
            // The original stays selected; the copy sits directly under it.
            dispatch({
              type: "setUi",
              ui: { itemSelector: { index, zone: rootZone } },
            });
          }}
        >
          Duplicate
        </button>
        <button
          type="button"
          disabled={disabled || protectedComponentIds.has(id)}
          aria-label="Remove section"
          onClick={() => {
            dispatch({
              type: "remove",
              index,
              zone: rootZone,
              recordHistory: true,
            });
            dispatch({ type: "setUi", ui: { itemSelector: null } });
          }}
        >
          Remove
        </button>
        <SectionLanguageMenu sectionId={id} disabled={disabled} />
      </span>
    </div>
  );
}

/**
 * "Hide in French" and "Show in French" for the selected section (spec #291
 * section 4.5). Its button names the languages the section is shown in, such
 * as "EN FR", so the state reads at a glance and the actions are one click
 * away. A section must stay shown in one language at least. Only a site with
 * more than one language has it.
 */
function SectionLanguageMenu({
  sectionId,
  disabled,
}: {
  sectionId: string;
  disabled: boolean;
}) {
  const { page, siteLanguages, onSectionShown } = useContext(CanvasText);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const section = page?.sections.find(({ id }) => id === sectionId);
  if (
    siteLanguages === undefined ||
    siteLanguages.available.length < 2 ||
    section === undefined
  ) {
    return null;
  }
  const hidden = section.hiddenIn ?? [];
  const shown = siteLanguages.available.filter((tag) => !hidden.includes(tag));
  return (
    <details className="section-language-menu" ref={menuRef}>
      <summary
        aria-label={`Section languages: shown in ${shown.map(languageName).join(", ")}`}
        title="Languages this section is shown in"
      >
        {siteLanguages.available.map((tag) => (
          <span
            key={tag}
            className="section-language-tag"
            data-shown={hidden.includes(tag) ? "false" : "true"}
          >
            {tag.toUpperCase()}
          </span>
        ))}
      </summary>
      <div role="group" aria-label="Languages of this section">
        {siteLanguages.available.map((tag) => {
          const isShown = !hidden.includes(tag);
          return (
            <button
              key={tag}
              type="button"
              disabled={disabled || (isShown && shown.length === 1)}
              onClick={() => {
                onSectionShown(sectionId, tag, !isShown);
                if (menuRef.current !== null) menuRef.current.open = false;
              }}
            >
              {isShown ? "Hide" : "Show"} in {languageName(tag)}
            </button>
          );
        })}
      </div>
    </details>
  );
}

/**
 * One section on the canvas. A section hidden in the language shown is
 * dimmed, with where it is shown and a way to show it here, for example
 * "Shown in French only — Show in English" (spec #291 section 4.5). The
 * owner still edits the layout every language shares, so the section stays.
 */
function SectionLanguageFrame({
  sectionId,
  children,
}: {
  sectionId: string;
  children: ReactNode;
}) {
  const { page, siteLanguages, language, onSectionShown } =
    useContext(CanvasText);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const section = page?.sections.find(({ id }) => id === sectionId);
  const hiddenHere =
    section !== undefined &&
    siteLanguages !== undefined &&
    language !== undefined &&
    (section.hiddenIn ?? []).includes(language);
  // The canvas treats a press inside a section as a selection. The note's
  // button must take the press itself, as an in-place text does.
  useEffect(() => {
    if (!hiddenHere || noteRef.current === null) return;
    return registerOverlayPortal(noteRef.current, { disableDrag: true });
  }, [hiddenHere]);
  if (!hiddenHere) {
    return <>{children}</>;
  }
  const note = sectionShownOnlyNote(section, siteLanguages);
  return (
    <div className="section-hidden-in-language" data-hidden-in={language}>
      <p className="section-hidden-note" ref={noteRef}>
        {note} —{" "}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onSectionShown(sectionId, language, true);
          }}
        >
          Show in {languageName(language)}
        </button>
      </p>
      <div className="section-hidden-body">{children}</div>
    </div>
  );
}

/**
 * The page in the canvas. On an empty page it also says so, with a button
 * that opens the "Add section" menu (#555). The sentence and the button are
 * outside the canvas frame, so they are never in the draft, the preview or
 * the public page. They go away with the first section, and come back after
 * an Undo to an empty page.
 */
function EditorCanvas({ disabled, onAddSection }: { disabled: boolean; onAddSection(): void }) {
  const empty = useVisualPuck((state) => state.appState.data.content.length === 0);
  return (
    <div
      className="editor-canvas"
      aria-label={empty ? "Your page. It has no sections yet." : "Your page — click a section to edit it"}
    >
      {empty ? (
        <div className="editor-empty-page">
          <p>This page has no sections yet.</p>
          <button type="button" className="dash-button dash-button-plain" disabled={disabled} onClick={onAddSection}>
            Add section
          </button>
        </div>
      ) : null}
      <Puck.Preview />
    </div>
  );
}

/**
 * What needs the Owner, above the page on a phone (#550). It is outside the
 * canvas frame, which is inert while the editor is locked, so its button can
 * be pressed. The page in the frame moves down or up by the notice's height
 * when it comes, goes or changes. While a canvas text has the caret, the
 * frame scrolls by the same height, so that text stays where it is on the
 * screen; when the line with the caret would then be above the frame's top
 * edge, the frame scrolls back until that line is in view. With no caret on
 * the canvas the frame does not scroll, so nothing goes out of view.
 */
function CanvasNotice({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current!;
    let height = box.offsetHeight;
    const observer = new ResizeObserver(() => {
      const moved = box.offsetHeight - height;
      height += moved;
      const frame = box.parentElement?.querySelector("iframe");
      const canvas = frame?.contentDocument;
      const caret = canvas?.activeElement?.closest("[data-inline-edit]");
      if (document.activeElement !== frame || !canvas || !caret) return;
      canvas.defaultView?.scrollBy({ top: moved, behavior: "instant" });
      const range = canvas.getSelection()?.rangeCount ? canvas.getSelection()!.getRangeAt(0) : undefined;
      const line = range?.getClientRects()[0] ?? caret.getBoundingClientRect();
      if (line.top < 0) canvas.defaultView?.scrollBy({ top: line.top, behavior: "instant" });
    });
    observer.observe(box, { box: "border-box" });
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} className="editor-save-notice">{children}</div>;
}

/**
 * The one place a section is added. The new section lands after the selected
 * one — or at the end when nothing is selected — and becomes the selection, so
 * its fields are immediately in front of the owner.
 */
function AddSectionMenu({
  pageId,
  disabled,
  onAdded,
}: {
  /** The page the owner has open. A new section's id starts with it. */
  pageId: string;
  disabled: boolean;
  /** Told the id of the new section before the canvas reports the change. */
  onAdded(sectionId: string): void;
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const contentLength = useVisualPuck((state) => state.appState.data.content.length);
  const menuRef = useRef<HTMLDetailsElement>(null);

  const destinationIndex =
    selected === null || (selected.zone !== undefined && selected.zone !== rootZone)
      ? contentLength
      : selected.index + 1;

  return (
    <details className="add-section-menu" ref={menuRef}>
      <summary aria-label="Add section">+ Add section</summary>
      <div role="group" aria-label="Section to add">
        {installedPageComponentRegistry.allowedComponents.map((type) => (
          <button
            key={type}
            type="button"
            disabled={disabled}
            onClick={() => {
              const id = newEditorSectionId(pageId, type);
              onAdded(id);
              dispatch({
                type: "insert",
                componentType: type,
                destinationIndex,
                destinationZone: rootZone,
                id,
                recordHistory: true,
              });
              dispatch({
                type: "setUi",
                ui: { itemSelector: { index: destinationIndex, zone: rootZone } },
              });
              if (menuRef.current !== null) {
                menuRef.current.open = false;
              }
            }}
          >
            {installedPageComponentRegistry.components[type]!.label}
          </button>
        ))}
      </div>
    </details>
  );
}

function editorField(
  field: PageComponentField,
  onValidationChange: (source: string, invalid: boolean) => void,
  getMediaContext: () => EditorMediaContext | undefined,
): Record<string, unknown> {
  if (field.editable === false) return hiddenField;
  if (field.control === "image") {
    const media = getMediaContext();
    // Without the picker's site context (a canvas-less surface) there is no
    // safe swap, so fall back to the plain field rather than a dead button.
    if (media === undefined) return createPuckField(field);
    return {
      type: "custom",
      label: field.label,
      render: ({
        onChange,
        value,
      }: {
        onChange(value: unknown): void;
        value: unknown;
      }) => (
        <ChangePhotoField
          label={field.label}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          media={media}
        />
      ),
    };
  }
  if (field.control !== "richText") return createPuckField(field);
  return {
    type: "custom",
    label: field.label,
    render: ({ name, onChange, value }: {
      name: string;
      onChange(value: unknown): void;
      value: CallToActionSection["body"];
    }) => (
      <PanelTextField name={name}>
        <PanelRichTextField
          name={name}
          label={field.label}
          value={value}
          onChange={onChange}
          onValidationChange={(invalid) => onValidationChange(name, invalid)}
        />
      </PanelTextField>
    ),
  };
}

/**
 * A side-panel rich text of the selected section, such as the call to
 * action body (#516). Each change goes through the section's own check
 * before it goes to Puck, as a side-panel text does (#506). A refused text
 * is not sent, so the canvas never draws a section that fails its check.
 * The field says why with the page field sentences (#485). When the field
 * goes from view, the status line says what was not saved (#506). A lock
 * counts as leaving: the rich-text editor shows the draft's text again.
 */
function PanelRichTextField({
  name,
  label,
  value,
  onChange,
  onValidationChange,
}: {
  name: string;
  label: string;
  value: CallToActionSection["body"];
  onChange(value: unknown): void;
  onValidationChange(invalid: boolean): void;
}) {
  const { page, locked } = useContext(CanvasText);
  const report = useContext(PanelRefusals);
  const selectedItem = useVisualPuck((state) => state.selectedItem);
  const path = panelTextPath(name);
  const sectionId =
    typeof selectedItem?.props.id === "string" ? selectedItem.props.id : "";
  // The values a change, a refusal or the unmount read.
  const panelState = useRef({ selectedItem, pageId: "", sectionId, label, report });
  panelState.current = { selectedItem, pageId: page?.id ?? "", sectionId, label, report };
  const [refusal, setRefusal] = useState<RichTextRefusal | null>(null);
  const refusalRef = useRef(refusal);
  const messageId = useId();
  // The rich-text editor ends its refused text when it goes. The field
  // reports that text as gone in its own clean-up, so that end is ignored.
  const unmounting = useRef(false);
  useLayoutEffect(() => {
    unmounting.current = false;
    return () => {
      unmounting.current = true;
    };
  }, []);

  const fieldKey = () => panelFieldKey(panelState.current.sectionId, path);
  const entry = (shown: RichTextRefusal): PanelNotSaved => {
    const left = refusedRichText(shown.value, shown.reason);
    return {
      text: left.words,
      reason: left.reason,
      hasPicture: left.hasPicture,
      key: fieldKey(),
      sectionId: panelState.current.sectionId,
      label: panelState.current.label,
    };
  };

  /**
   * Why the section's check refuses `next` in this field, or `null`. It is
   * the check of a side-panel text (#506), with the page field's sentence
   * for a reason that names no other sentence.
   */
  const refusalOf = (next: SerializedRichTextDocument): string | null => {
    const { selectedItem: item, pageId } = panelState.current;
    if (item === null || item === undefined) return null;
    const registration = installedPageComponentRegistry.components[item.type];
    if (registration === undefined) return null;
    const props = item.props as Record<string, unknown>;
    return canvasTextRefusal(
      installedPageComponentRegistry.validate(
        sectionWithPanelText(
          registration,
          props,
          path,
          parseSerializedRichTextDocument(next),
          pageId,
        ),
      ),
      panelTextErrorKey(String(props.id), props.type === "registered", path),
      fieldCannotStoreTextMessage,
    );
  };

  const changeRefusal = (next: RichTextRefusal | null) => {
    if (unmounting.current) return;
    refusalRef.current = next;
    setRefusal(next);
    // While the Owner is in the field, it shows its own message. After the
    // Owner left it, the editor notes it for the status line (#506).
    if (next?.state === "left") panelState.current.report.left(entry(next));
    else panelState.current.report.cleared(fieldKey());
  };

  // A field that goes from view with a text that was not saved tells the
  // editor, so the status line says it (#506).
  useEffect(
    () => () => {
      const pending = refusalRef.current;
      if (pending !== null) panelState.current.report.gone(entry(pending));
    },
    // entry and the refs are read when the field goes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const message =
    refusal === null
      ? undefined
      : refusal.state === "typing"
        ? refusedWhileTypingMessage(refusal.reason)
        : refusedRichTextAfterLeavingMessage(
            refusedRichText(refusal.value, refusal.reason),
          );

  return (
    <>
      <FieldAnnouncer text={message ?? ""} />
      <RichTextEditor
        id={`${name}-editor`}
        value={serializeRichTextDocument(value)}
        disabled={locked}
        invalid={message !== undefined}
        describedBy={message === undefined ? `${name}-help` : `${name}-help ${messageId}`}
        label={label}
        onChange={(nextValue) => {
          const refused = refusalOf(nextValue);
          if (refused !== null) return { refused };
          onChange(parseSerializedRichTextDocument(nextValue));
          return { stored: nextValue };
        }}
        onValidationChange={onValidationChange}
        onRefusalChange={changeRefusal}
      />
      {message === undefined ? null : (
        <small id={messageId} className="panel-field-refused" data-refused-text="">
          {message}
        </small>
      )}
    </>
  );
}

function puckPropsToSection(
  registration: InstalledPageComponentRegistration,
  defaultSection: PageSection,
  props: Record<string, unknown>,
  pageId: string,
): PageSection {
  if (defaultSection.type === "registered") {
    return asRegisteredPageSection(registration.type, props, pageId);
  }
  return {
    id: String(props.id),
    type: registration.type,
    ...Object.fromEntries(
      Object.keys(registration.fields).map((key) => [key, props[key]]),
    ),
  } as unknown as PageSection;
}

/**
 * Build the Puck config once per mount. Everything that changes while editing
 * — the working definition, the protected sections, the disabled state — is
 * read through getters, because giving Puck a new config object resets its UI
 * state and throws away the owner's selection mid-edit.
 */
export function createVisualComponentConfig(
  getProtectedComponentIds: () => ReadonlySet<string>,
  getDefinition: () => SiteDefinition,
  /** The page the owner has open. A new section is scaffolded onto it. */
  getPage: () => SitePage,
  onValidationChange: (source: string, invalid: boolean) => void = ignoreRichTextValidation,
  getDisabled: () => boolean = () => false,
  getMediaContext: () => EditorMediaContext | undefined = () => undefined,
  getOpenPhotoPicker: () => OpenPhotoPicker = () => () => undefined,
): Config {
  // A photo is changed on the image itself when the canvas has the picker's
  // site context, so its field leaves the side panel — one photo, one place to
  // change it, and no control colliding with the panel's section label.
  const canvasImageEditing = getMediaContext() !== undefined;
  const components = Object.fromEntries(
    installedPageComponentRegistry.allowedComponents.map((type) => {
      const registration = installedPageComponentRegistry.components[type]!;
      const id = `section_new_${type.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)}`;
      const defaultSection = registration.createDefault(id, {
        definition: getDefinition(),
        page: getPage(),
      });
      const defaultProps = defaultSection.type === "registered"
        ? {
            id: defaultSection.id,
            type: defaultSection.type,
            component: defaultSection.component,
            ...defaultSection.props,
          }
        : defaultSection;
      // Fields the renderer edits in place stay out of the panel: each piece
      // of text gets exactly one editing surface. Arrays keep their panel
      // controls because items are added, removed and reordered there.
      const inlineCovered = inlineEditedTextFields[type] ?? new Set<string>();
      const inlineImageCovered =
        inlineEditedImageFields[type] ?? new Set<string>();
      const fields = {
        id: hiddenField,
        type: hiddenField,
        ...(defaultSection.type === "registered" ? { component: hiddenField } : {}),
        ...Object.fromEntries(
          Object.entries(registration.fields).map(([key, field]) => [
            key,
            inlineCovered.has(key) ||
            (canvasImageEditing && inlineImageCovered.has(key))
              ? hiddenField
              : editorField(field, onValidationChange, getMediaContext),
          ]),
        ),
      };
      return [
        type,
        {
          label: registration.label,
          fields,
          defaultProps,
          render: (props: Record<string, unknown>) => {
            const section = puckPropsToSection(registration, defaultSection, props, getPage().id);
            const drawn =
              section.type === "callToAction" ? (
                <RenderedCallToActionSection definition={getDefinition()} section={section} disabled={getDisabled()} onValidationChange={onValidationChange} />
              ) : section.type === "registered" ? (
                <EditableRegisteredSection definition={getDefinition()} section={section} disabled={getDisabled()} media={getMediaContext()} openPhotoPicker={getOpenPhotoPicker()} />
              ) : (
                <EditableTypedSection
                  definition={getDefinition()}
                  section={section}
                  puckProps={props}
                  registration={registration}
                  disabled={getDisabled()}
                />
              );
            return (
              <SectionLanguageFrame sectionId={section.id}>
                {drawn}
              </SectionLanguageFrame>
            );
          },
          resolvePermissions: (data: { props: { id: string } }) => ({
            delete: !getProtectedComponentIds().has(data.props.id),
          }),
        },
      ];
    }),
  );
  return {
    components,
    // The page's root carries no editable fields of its own; without this Puck
    // offers its built-in "title" input when nothing is selected.
    root: { fields: {} },
  } as Config;
}

/**
 * Draws the canvas again in another language without rebuilding it.
 *
 * A language switch changes the text on the page and nothing else, so the
 * canvas keeps the selected section and the owner's place on the page (spec
 * #291 section 4.1). The new text is given to the canvas as data, the way an edit
 * would give it. The first draw already has the right text.
 */
function LanguageSync({
  language,
  getPage,
  canvasLanguage,
}: {
  language: string | undefined;
  getPage(): SitePage;
  /** The language of the text the canvas holds now. Set at each redraw. */
  canvasLanguage: { current: string | undefined };
}) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const content = useVisualPuck((state) => state.appState.data.content);
  const selectedId =
    selected?.index === undefined
      ? undefined
      : (content[selected.index]?.props as { id?: unknown } | undefined)?.id;
  const redraw = useCallback(() => {
    canvasLanguage.current = language;
    drawPage(dispatch, getPage());
  }, [canvasLanguage, dispatch, getPage, language]);
  return (
    <PlaceKeeper
      language={language}
      selectedId={typeof selectedId === "string" ? selectedId : undefined}
      onLanguageChange={redraw}
    />
  );
}

/**
 * Gives the canvas the page again, in place. The sections keep their ids,
 * so nothing is rebuilt and the selection stays. A language switch and
 * another tab's save both draw the page this way.
 */
function drawPage(dispatch: (action: PuckAction) => void, page: SitePage) {
  dispatch({
    type: "setData",
    data: definitionToPuckData(page, installedPageComponentRegistry) as Data,
  });
}

/**
 * Draws another tab's merged text on the canvas in place (#427). The editor
 * counts each merge that changed the draft. At a new count the canvas takes
 * the page again at once. A text with the caret keeps its words and its
 * caret: `InlineText` and the rich-text editor do not rewrite a text that
 * has focus, and the side panel's text fields keep their own text while
 * they have focus.
 *
 * The canvas redraws at once, also while a field has the caret. Each change
 * on the canvas or in the side panel is read from the canvas's whole page,
 * so a page that is not yet redrawn would write the old text over the merge.
 */
function MergeSync({
  mergeVersion,
  getPage,
}: {
  mergeVersion: number;
  getPage(): SitePage;
}) {
  useDrawPageAtNewVersion(mergeVersion, getPage);
  return null;
}

/**
 * Draws on the canvas, in place, the owner's edit in the page field list
 * beside it (#490). The field list sits in the canvas's side panel, so a
 * rebuild would take the caret out of the field the owner types in. The
 * editor counts each such edit. At a new count the canvas takes the page
 * again at once, as for a merge: a later change on the canvas is read from
 * the canvas's whole page, so a page that is not yet drawn again would write
 * the old text over the edit.
 */
function FieldEditSync({
  fieldEditVersion,
  getPage,
}: {
  fieldEditVersion: number;
  getPage(): SitePage;
}) {
  useDrawPageAtNewVersion(fieldEditVersion, getPage);
  return null;
}

/** Gives the canvas the page again, in place, each time `version` changes. */
function useDrawPageAtNewVersion(version: number, getPage: () => SitePage) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  const drawnVersion = useRef(version);
  useEffect(() => {
    if (drawnVersion.current === version) return;
    drawnVersion.current = version;
    drawPage(dispatch, getPage());
  }, [dispatch, getPage, version]);
}

/**
 * Notes the owner's place on the canvas before a language switch changes the
 * page, and puts it back after.
 *
 * This is a class component for `getSnapshotBeforeUpdate`: it runs before
 * React writes the new language to the page. An effect runs after, when the
 * "needs French" marks have already moved the sections.
 */
class PlaceKeeper extends Component<
  Readonly<{
    language: string | undefined;
    selectedId: string | undefined;
    onLanguageChange(): void;
  }>
> {
  override getSnapshotBeforeUpdate(
    previous: Readonly<{ language: string | undefined }>,
  ): ScreenAnchor | null {
    return previous.language === this.props.language
      ? null
      : (screenAnchor(this.props.selectedId) ?? null);
  }

  override componentDidUpdate(
    previous: Readonly<{ language: string | undefined }>,
    _state: unknown,
    anchor: ScreenAnchor | null,
  ): void {
    if (previous.language === this.props.language) return;
    this.props.onLanguageChange();
    if (anchor !== null) keepOnScreen(anchor);
  }

  override render(): null {
    return null;
  }
}

/** A section and where its top was in the canvas window. */
type ScreenAnchor = Readonly<{ sectionId: string; top: number; view: Window }>;

/**
 * The section that marks the owner's place on the canvas: the selected
 * section when it is in view, otherwise the first section in view.
 */
function screenAnchor(selectedId: string | undefined): ScreenAnchor | undefined {
  for (const candidate of editorDocuments()) {
    const view = candidate.defaultView;
    const canvas = candidate.querySelector(".site-canvas");
    if (view === null || canvas === null) continue;
    const inView = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.bottom > 0 && box.top < view.innerHeight;
    };
    const chosen = selectedId === undefined
      ? null
      : candidate.getElementById(selectedId);
    const element =
      chosen !== null && inView(chosen)
        ? chosen
        : [...canvas.querySelectorAll("section[id]")].find(inView);
    if (element === undefined) return undefined;
    return {
      sectionId: element.id,
      top: element.getBoundingClientRect().top,
      view,
    };
  }
  return undefined;
}

/**
 * Scrolls the canvas so the anchor section is where it was. Text in another
 * language can be longer or shorter, which moves every section below it; the
 * owner keeps their place instead (spec #291 section 4.1).
 */
function keepOnScreen({ sectionId, top, view }: ScreenAnchor): void {
  // The new text and its "needs French" marks reach the canvas over a few
  // frames, so the place is put back on each of the next frames. A scroll by
  // the owner in that time stops it.
  let framesLeft = 12;
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  view.addEventListener("wheel", stop, { once: true, passive: true });
  view.addEventListener("touchstart", stop, { once: true, passive: true });
  view.addEventListener("keydown", stop, { once: true });
  const correct = () => {
    const element = view.document.getElementById(sectionId);
    if (stopped || element === null) return;
    const moved = element.getBoundingClientRect().top - top;
    if (moved !== 0) view.scrollBy({ top: moved, behavior: "instant" });
    framesLeft -= 1;
    if (framesLeft > 0) view.requestAnimationFrame(correct);
    else {
      view.removeEventListener("wheel", stop);
      view.removeEventListener("touchstart", stop);
      view.removeEventListener("keydown", stop);
    }
  };
  view.requestAnimationFrame(correct);
}

/**
 * "Next missing text" (spec #291 section 4.2): the text the owner asked to
 * see. The editor selects the place that holds it, scrolls it into view and
 * marks it. It never puts the caret in it: the owner clicks to edit (#350).
 */
export type MissingTextHighlight = Readonly<{
  /** A new number for each press of "Next missing text". */
  id: number;
  /** The field path of the text. */
  fieldPath: string;
  /** The section that holds it, or `undefined` for a page or site field. */
  sectionId: string | undefined;
  /**
   * Whether the page's field list shows the text. That list shows when no
   * section is selected. A registered section's text is not in it; it is in
   * the section's own fields, which show when the section is selected.
   */
  inPageList: boolean;
  /**
   * Whether the selection for this text is made. The host keeps it, so a
   * rebuilt editor does not select again.
   */
  selected: boolean;
}>;

/** The marked text and what the host does with it. */
export type MissingTextHighlightControl = Readonly<{
  highlight: MissingTextHighlight | undefined;
  /** The selection for this text is made. */
  selected(id: number): void;
  /** The owner acted: the mark ends. */
  end(id: number): void;
}>;

const HighlightContext = createContext<MissingTextHighlightControl | undefined>(
  undefined,
);

/** The editor's own document and the canvas documents inside it. */
function editorDocuments(): Document[] {
  return [
    document,
    ...[...document.querySelectorAll("iframe")].flatMap((frame) => {
      try {
        return frame.contentDocument === null ? [] : [frame.contentDocument];
      } catch {
        return [];
      }
    }),
  ];
}

/**
 * What the way back to the page field list shares (#512). `focusOnShow` is
 * true from the back action until the page field list is drawn, which then
 * takes the focus. `locked` is true while the editor takes no edits.
 */
type BackToPageSettingsContext = Readonly<{
  focusOnShow: { current: boolean };
  locked: { current: boolean };
}>;

const BackToPageSettings = createContext<BackToPageSettingsContext>({
  focusOnShow: { current: false },
  locked: { current: false },
});

/**
 * Ends the selection and shows the page field list again (#512). The back
 * button and Escape both call it.
 *
 * It first takes the focus out of the text the Owner is in. Some browsers
 * (Safari on macOS) do not give a clicked button the focus, so the press
 * alone may not leave the text. Leaving the text runs its own rules before
 * the selection ends: a valid text is sent, and a refused text shows the
 * draft's text with a "Not saved" message (#427, #485, #488, #506, #516).
 */
function goBackToPageSettings(
  context: BackToPageSettingsContext,
  dispatch: (action: PuckAction) => void,
): void {
  for (const doc of editorDocuments()) {
    if (doc === document) continue;
    const active = doc.activeElement as HTMLElement | null;
    if (active !== null && active !== doc.body) active.blur();
  }
  const active = document.activeElement as HTMLElement | null;
  if (active !== null && active !== document.body && active.tagName !== "IFRAME") {
    active.blur();
  }
  context.focusOnShow.current = true;
  dispatch({ type: "setUi", ui: { itemSelector: null } });
}

/**
 * The menus that take Escape while they are open (#512). Escape then does
 * not go back to the page field list. The menus are "Publish", the
 * section's languages and "+ Add section". Add a new menu of the editor
 * here. A disclosure that is not a menu, such as "Technical details", is
 * not in the list: the Owner can leave it open.
 */
const openEditorMenus =
  "details.publish-menu[open], details.section-language-menu[open], details.add-section-menu[open], [aria-haspopup][aria-expanded=\"true\"], .help-tip-trigger[aria-expanded=\"true\"]";

/** An open dialog in the dashboard, such as the photo picker. */
const openDialogs = "dialog[open], [aria-modal=\"true\"]";

/** True when `target` is a place to type: Escape there is not "go back". */
function isTypingPlace(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (element === null || typeof element.closest !== "function") return false;
  if (element.isContentEditable) return true;
  return element.closest("input, textarea, select, [role=\"textbox\"]") !== null;
}

/**
 * Escape goes back to the page field list on a desktop, when nothing is
 * being typed and no menu or dialog is open (#512). One is drawn for the
 * editor's document, and one in each canvas document.
 *
 * Escape in a canvas text belongs to that text: it drops the typing and
 * leaves the text (#488). So the first Escape leaves the text, and a second
 * one goes back.
 */
function BackOnEscape({ doc }: { doc: Document }) {
  const context = useContext(BackToPageSettings);
  const dispatch = useVisualPuck((state) => state.dispatch);
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    // An IME composition in this document that has not ended yet.
    let composing = false;
    const start = () => {
      composing = true;
    };
    const end = () => {
      composing = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Escape during a composition cancels the composition.
      if (event.isComposing || event.keyCode === 229 || composing) return;
      // Another handler took the Escape, such as a menu.
      if (event.defaultPrevented) return;
      const current = selectedRef.current;
      if (current === null || (current.zone !== undefined && current.zone !== rootZone)) {
        return;
      }
      // A desktop only: the back button is hidden on a phone, which keeps Done.
      const back = document.querySelector<HTMLElement>(".section-actions-back");
      if (back === null || back.offsetParent === null) return;
      if (context.locked.current) return;
      if (isTypingPlace(event.target)) return;
      if (document.querySelector(openEditorMenus) !== null) return;
      if (document.querySelector(openDialogs) !== null) return;
      // An Escape for another part of the dashboard does not change the editor.
      if (doc === document) {
        const target = event.target as HTMLElement | null;
        const inEditor =
          target === document.body ||
          (target !== null &&
            typeof target.closest === "function" &&
            target.closest(".content-editor") !== null);
        if (!inEditor) return;
      }
      goBackToPageSettings(context, dispatch);
    };
    doc.addEventListener("compositionstart", start, true);
    doc.addEventListener("compositionend", end, true);
    doc.addEventListener("keydown", onKeyDown);
    return () => {
      doc.removeEventListener("compositionstart", start, true);
      doc.removeEventListener("compositionend", end, true);
      doc.removeEventListener("keydown", onKeyDown);
    };
  }, [context, dispatch, doc]);
  return null;
}

/**
 * Whether one field is the marked text, and a ref that scrolls the field
 * into view when it is drawn as the marked text. The ref changes with each
 * press of "Next missing text", so each press scrolls once.
 */
export function useMissingTextHighlight(
  control: MissingTextHighlightControl | undefined,
  fieldPath: string | undefined,
): Readonly<{
  highlighted: boolean;
  ref: (element: HTMLElement | null) => void;
}> {
  const highlight = control?.highlight;
  const highlighted =
    highlight !== undefined &&
    fieldPath !== undefined &&
    highlight.fieldPath === fieldPath;
  const id = highlighted ? highlight.id : undefined;
  const ref = useCallback(
    (element: HTMLElement | null) => {
      if (element !== null && id !== undefined) {
        element.scrollIntoView({ block: "nearest" });
      }
    },
    [id],
  );
  return { highlighted, ref };
}

/**
 * Selects the place that holds the marked text, once for each press: the
 * text's section for a registered text, or no section for the page's field
 * list. A text on the canvas is scrolled into view; a field in the side
 * panel scrolls itself when it is drawn (`useMissingTextHighlight`).
 */
function MissingTextSelection() {
  const control = useContext(HighlightContext);
  const dispatch = useVisualPuck((state) => state.dispatch);
  const getSelectorForId = useVisualPuck((state) => state.getSelectorForId);
  const highlight = control?.highlight;
  useEffect(() => {
    if (control === undefined || highlight === undefined) return;
    if (highlight.selected) return;
    control.selected(highlight.id);
    const selector =
      highlight.inPageList || highlight.sectionId === undefined
        ? undefined
        : getSelectorForId(highlight.sectionId);
    dispatch({
      type: "setUi",
      ui: {
        itemSelector:
          selector === undefined
            ? null
            : { index: selector.index, zone: selector.zone },
      },
    });
    const fieldSelector = `[data-field-path="${CSS.escape(highlight.fieldPath)}"]`;
    for (const candidate of editorDocuments()) {
      if (candidate === document) continue;
      candidate.querySelector(fieldSelector)?.scrollIntoView({ block: "center" });
    }
    // Only a new press selects. The getters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight?.id]);
  return null;
}

/**
 * Ends the mark when the owner acts in one document: any pointer press or
 * key press. The editor's document has one, and each canvas document has its
 * own, drawn inside it.
 */
function EndHighlightOnAction({ doc }: { doc: Document }) {
  const control = useContext(HighlightContext);
  const id = control?.highlight?.id;
  useEffect(() => {
    if (control === undefined || id === undefined) return;
    const end = () => control.end(id);
    doc.addEventListener("pointerdown", end, true);
    doc.addEventListener("keydown", end, true);
    return () => {
      doc.removeEventListener("pointerdown", end, true);
      doc.removeEventListener("keydown", end, true);
    };
    // The control's functions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, doc]);
  return null;
}

/**
 * The sheet's Done button, or `null` when the side panel is not the phone
 * sheet. Done is laid out only in the sheet. A closed sheet is hidden with
 * `visibility`, so Done stays laid out; a docked panel does not draw it.
 */
function laidOutSheetDone(panel: HTMLElement | null): HTMLElement | null {
  const done = panel?.querySelector<HTMLElement>(".editor-side-done") ?? null;
  return done === null || done.offsetParent === null ? null : done;
}

/**
 * Inside each canvas document: ends the mark on the owner's action, and
 * marks the text on the canvas. A canvas text is an `InlineText`, which
 * carries its field path, so one rule finds it. On the canvas the mark is
 * the site's own focus ring, white with a dark edge, which shows on every
 * section background; the dashboard accent would vanish on a dark section.
 */
function CanvasFrame({
  children,
  document: frameDocument,
}: {
  children: ReactNode;
  document?: Document;
}) {
  const control = useContext(HighlightContext);
  const fieldPath = control?.highlight?.fieldPath;
  return (
    <>
      {frameDocument === undefined ? null : (
        <>
          <EndHighlightOnAction doc={frameDocument} />
          <BackOnEscape doc={frameDocument} />
        </>
      )}
      {fieldPath === undefined ? null : (
        <style>{`[data-inline-edit][data-field-path="${CSS.escape(fieldPath)}"] {
  outline: 3px solid #fff;
  box-shadow: 0 0 0 6px #101820;
}`}</style>
      )}
      {children}
    </>
  );
}

/**
 * The side panel body when no section is selected. After the back action
 * (#512) it takes the focus, so the focus never falls to nowhere, and the
 * side panel scrolls to its top. The next Tab goes to the first control in
 * the page field list.
 */
function PanelWhenEmpty({ children }: { children?: ReactNode }) {
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  const { focusOnShow } = useContext(BackToPageSettings);
  const ref = useRef<HTMLDivElement>(null);
  const shown = selected === null;
  useEffect(() => {
    const box = ref.current;
    if (!shown || box === null || !focusOnShow.current) return;
    focusOnShow.current = false;
    box.focus({ preventScroll: true });
    box.closest(".editor-side")?.scrollTo({ top: 0 });
  }, [shown, focusOnShow]);
  if (!shown) return null;
  return (
    <div
      ref={ref}
      className="editor-side-page"
      tabIndex={-1}
      role="group"
      aria-label="Page settings"
    >
      {children}
    </div>
  );
}

/**
 * The selected section's fields; hidden — not unmounted — when nothing is
 * selected, because Puck's field state belongs to its mounted form.
 */
function PanelFields() {
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  return (
    <div
      className="editor-side-fields"
      style={selected === null ? { display: "none" } : undefined}
    >
      <Puck.Fields />
    </div>
  );
}

// The free space under the top. A key brings the caret to the edge of the
// scroll padding, and the caret is shorter than its line, so without this
// space the top of the caret's line would be under the notice.
const panelSheetTopGap = 4;

/**
 * The top of the panel sheet on a phone: Done and the notice (#550). It stays
 * at the top of the sheet while the sheet scrolls. The sheet keeps the field
 * with the caret below it: when the top's height changes, the sheet's scroll
 * padding becomes the new height plus a small free space, and the field with
 * the caret scrolls into view under it. With no field focused, the sheet does
 * not scroll.
 */
function PanelSheetTop({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const top = ref.current!;
    const panel = top.parentElement!;
    const observer = new ResizeObserver(() => {
      // The top is sticky only in the phone styles. Its own style says
      // whether this is a phone, so this check follows the stylesheet's
      // breakpoint and cannot drift from it.
      const phone = getComputedStyle(top).position === "sticky";
      panel.style.scrollPaddingTop = phone ? `${top.offsetHeight + panelSheetTopGap}px` : "";
      const field = document.activeElement;
      const isField = field instanceof HTMLElement && field.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
      if (!phone || !isField || !panel.contains(field) || top.contains(field)) return;
      field.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
    observer.observe(top, { box: "border-box" });
    return () => {
      observer.disconnect();
      panel.style.scrollPaddingTop = "";
    };
  }, []);
  return <div ref={ref} className="editor-side-top">{children}</div>;
}

/**
 * The sheet's header on a phone: a grab handle and a Done button. Done clears
 * the selection and closes the sheet, so the canvas returns to the plain site
 * and the whole screen is the page again.
 */
function PanelSheetHeader({ onClose }: { onClose(): void }) {
  const dispatch = useVisualPuck((state) => state.dispatch);
  return (
    <div className="editor-side-handle">
      <span className="editor-side-grip" aria-hidden="true" />
      <button
        type="button"
        className="editor-side-done"
        onClick={() => {
          dispatch({ type: "setUi", ui: { itemSelector: null } });
          onClose();
        }}
      >
        Done
      </button>
    </div>
  );
}

export function VisualComponentEditor({
  definition,
  page,
  disabled,
  onChange,
  onValidationChange = ignoreRichTextValidation,
  panelOpen: controlledPanelOpen,
  onPanelOpenChange,
  iframeEnabled = true,
  panelWhenEmpty,
  media,
  language,
  missingPaths = noMissingPaths,
  missingLabel = "",
  outOfDatePaths = noMissingPaths,
  outOfDateLabel = "",
  notCheckedPaths = noMissingPaths,
  notCheckedLabel = "",
  siteLanguages,
  onSectionShown = ignoreSectionShown,
  onSectionAdded = ignoreSectionAdded,
  onTextFocus = ignoreTextFocus,
  missingTextHighlight,
  mergeVersion = 0,
  fieldEditVersion = 0,
  conflictPaths = noMissingPaths,
  typing,
  workingDefinition,
  notice,
}: {
  definition: SiteDefinition;
  /**
   * The page the owner opened. The canvas draws this page's sections, and
   * every add, move, duplicate and remove is written back onto it.
   */
  page: SitePage;
  disabled: boolean;
  onChange(definition: SiteDefinition): void;
  onValidationChange?(source: string, invalid: boolean): void;
  /**
   * The phone side-panel sheet's open state. The host owns the one menu that
   * opens the sheet, so opening it has to come from outside this component:
   * everything in here only ever closes the sheet. Left undefined the sheet
   * keeps its own state and therefore stays shut, which suits a canvas-less
   * surface or a test that mounts this component on its own.
   */
  panelOpen?: boolean;
  /**
   * Reports the phone side-panel sheet's open state to the host, so the host's
   * own floating controls can step aside while the sheet is open.
   */
  onPanelOpenChange?(open: boolean): void;
  iframeEnabled?: boolean;
  /**
   * What the side panel shows when no section is selected — the page-level
   * settings, in practice, so the panel is never a dead surface.
   */
  panelWhenEmpty?: ReactNode;
  /**
   * The site context the "Change photo" picker needs. Absent on canvas-less
   * surfaces, where image fields fall back to a plain address field.
   */
  media?: EditorMediaContext;
  /**
   * The language the canvas shows. `definition` and `page` are already the
   * editor's view of this language; when it changes, the canvas draws the new
   * text and keeps the selection and the scroll position.
   */
  language?: string;
  /** The field paths with no translation in the language shown. */
  missingPaths?: ReadonlySet<string>;
  /** The mark beside a text with no translation, such as "needs French". */
  missingLabel?: string;
  /** The field paths whose translation must be checked (#300). */
  outOfDatePaths?: ReadonlySet<string>;
  /** The mark beside such a text, such as "English changed — check this". */
  outOfDateLabel?: string;
  /** The paths among those whose translation was not checked yet (#391). */
  notCheckedPaths?: ReadonlySet<string>;
  /** The mark beside such a text: "Not checked yet — check this". */
  notCheckedLabel?: string;
  /**
   * The site's languages. With more than one, the section menu offers "Hide
   * in French", and a section hidden in the language shown is dimmed with a
   * way to show it (spec #291 section 4.5).
   */
  siteLanguages?: SiteLanguages;
  /** Shows or hides one section of this page in one language. */
  onSectionShown?(sectionId: string, language: string, shown: boolean): void;
  /** Called with the id of a section "Add section" puts on the page. */
  onSectionAdded?(sectionId: string): void;
  /** Called when the owner puts the caret in a text on the canvas. */
  onTextFocus?(fieldPath: string): void;
  /** Brings one text in front of the owner ("Next missing text"). */
  missingTextHighlight?: MissingTextHighlightControl;
  /**
   * Goes up by one when another tab's save merged and changed the draft
   * (#427). The canvas then draws the merged text in place.
   */
  mergeVersion?: number;
  /**
   * Goes up by one when the owner's edit in the page field list beside the
   * canvas changed the draft (#490). The canvas then draws it in place.
   */
  fieldEditVersion?: number;
  /**
   * The field paths a conflict lists as changed elsewhere. The canvas text
   * with the caret shows its message when the lock starts (#462).
   */
  conflictPaths?: ReadonlySet<string>;
  /**
   * Where the canvas text with the caret puts its flush. The editor calls it
   * just before a conflict locks the canvas (#462).
   */
  typing?: CanvasTypingFlush;
  /**
   * The working draft in the default language, with the Owner's unsaved
   * edits. In another language `definition` is only the view, so a copy
   * that "Duplicate" makes takes its texts from this draft (#506).
   */
  workingDefinition?: SiteDefinition;
  /**
   * What needs the Owner on a phone (#550). It is above the page while the
   * panel sheet is closed, and under Done while the sheet is open.
   */
  notice?: ReactNode;
}) {
  const textFocusRef = useRef(onTextFocus);
  textFocusRef.current = onTextFocus;
  const workingDefinitionRef = useRef(workingDefinition);
  workingDefinitionRef.current = workingDefinition;
  const sectionShownRef = useRef(onSectionShown);
  sectionShownRef.current = onSectionShown;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const canvasText = useMemo<CanvasTextContext>(
    () => ({
      page,
      missingPaths,
      missingLabel,
      outOfDatePaths,
      outOfDateLabel,
      notCheckedPaths,
      notCheckedLabel,
      siteLanguages,
      language,
      workingDefinition: () => workingDefinitionRef.current,
      onSectionShown: (sectionId, tag, shown) =>
        sectionShownRef.current(sectionId, tag, shown),
      onTextFocus: (fieldPath) => textFocusRef.current(fieldPath),
      locked: disabled,
      isLocked: () => disabledRef.current,
      conflictPaths,
      typing,
    }),
    [
      page,
      missingPaths,
      missingLabel,
      outOfDatePaths,
      outOfDateLabel,
      notCheckedPaths,
      notCheckedLabel,
      siteLanguages,
      language,
      disabled,
      conflictPaths,
      typing,
    ],
  );
  const initialData = useMemo(
    () => definitionToPuckData(page, installedPageComponentRegistry),
    [],
  );
  // Live values behind stable getters: a new config object would reset Puck's
  // UI state and drop the owner's selection after every accepted edit.
  const definitionRef = useRef(definition);
  definitionRef.current = definition;
  const pageRef = useRef(page);
  pageRef.current = page;
  const getPage = useCallback(() => pageRef.current, []);
  const canvasLanguage = useRef(language);
  const validationRef = useRef(onValidationChange);
  validationRef.current = onValidationChange;
  const mediaRef = useRef(media);
  mediaRef.current = media;
  // The photo picker lives here, in the editor's own document, so it opens as a
  // full-screen dialog. A "Change photo" control on a canvas image asks to open
  // it and says what to do with the chosen photo.
  const [photoPickerChoose, setPhotoPickerChoose] = useState<
    ((photo: ChosenPhoto) => string | undefined) | null
  >(null);
  const openPhotoPickerRef = useRef<OpenPhotoPicker>(() => undefined);
  openPhotoPickerRef.current = (onChoose) =>
    setPhotoPickerChoose(() => onChoose);
  const config = useMemo(
    () => createVisualComponentConfig(
      () =>
        referencedPageComponentIds(definitionRef.current, pageRef.current),
      () => definitionRef.current,
      () => pageRef.current,
      (source, invalid) => validationRef.current(source, invalid),
      () => disabledRef.current,
      () => mediaRef.current,
      () => openPhotoPickerRef.current,
    ),
    [],
  );
  const [message, setMessage] = useState("");
  // On a phone the side panel is a sheet that slides up from the bottom, closed
  // by default so the whole screen is the page. It opens only when the owner
  // asks for it from the editor menu. Selecting a section must never open it:
  // the owner edits the words by typing on the page itself, and a sheet that
  // appears on selection covers the text they just tapped. On a wide screen the
  // panel is always docked and this flag is ignored.
  const [ownPanelOpen, setOwnPanelOpen] = useState(false);
  const panelOpen = controlledPanelOpen ?? ownPanelOpen;
  const panelChangeRef = useRef(onPanelOpenChange);
  panelChangeRef.current = onPanelOpenChange;
  const setPanelOpen = useCallback((open: boolean) => {
    setOwnPanelOpen(open);
    panelChangeRef.current?.(open);
  }, []);
  // Two controls open this sheet: "Page options" in the editor menu, which
  // closes that menu, and the canvas's "Add section" on an empty page. Focus
  // would otherwise stay on a control the sheet now covers, leaving a
  // keyboard or screen-reader user tabbing through the page from a place they
  // cannot see. Move it into the sheet.
  const panelRef = useRef<HTMLElement | null>(null);
  // The way back to the page field list (#512).
  const focusPageSettingsOnShow = useRef(false);
  const lockedForBack = useRef(disabled);
  lockedForBack.current = disabled;
  const backToPageSettings = useMemo<BackToPageSettingsContext>(
    () => ({ focusOnShow: focusPageSettingsOnShow, locked: lockedForBack }),
    [],
  );
  // True when the canvas's "Add section" opened the sheet. The sheet then
  // starts at the add menu. It is false again when the sheet closes.
  const sheetFromCanvas = useRef(false);
  useEffect(() => {
    if (!panelOpen) {
      sheetFromCanvas.current = false;
      return;
    }
    const panel = panelRef.current;
    // A docked panel on a wide screen never took focus and should not start.
    const done = laidOutSheetDone(panel);
    if (panel === null || done === null) return;
    // Any other way in starts at Done with the add menu closed. The menu can
    // be open from before: opened by hand, or opened on a wider screen.
    const menu = panel.querySelector<HTMLDetailsElement>(".add-section-menu");
    if (!sheetFromCanvas.current && menu !== null) menu.open = false;
    const kind = '[role="group"] button:not(:disabled)';
    const firstKind = sheetFromCanvas.current ? (menu?.querySelector<HTMLElement>(kind) ?? null) : null;
    // The menu is at the foot of the sheet, below its visible part, so the
    // focus on the first kind scrolls the sheet to it. Done stays at the top
    // of the sheet.
    if (firstKind !== null) firstKind.focus();
    else done.focus({ preventScroll: true });
  }, [panelOpen]);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  // Side-panel texts that were not saved (#506). `panelLeft` holds the ones
  // whose field still shows its own message. `panelGone` holds the ones
  // whose field is gone from view: the status line says those, with the
  // field's label. Each ends at the Owner's next keystroke in its field, or
  // when the editor is built again (Undo, Redo, recovery): the message was
  // on screen before the Owner chose that.
  const panelLeft = useRef(new Map<string, PanelNotSaved>());
  const [panelGone, setPanelGone] = useState<ReadonlyArray<PanelNotSaved>>([]);
  const panelGoneRef = useRef(panelGone);
  panelGoneRef.current = panelGone;
  const showPanelGone = useCallback((entries: ReadonlyArray<PanelNotSaved>) => {
    if (entries.length === 0) return;
    const keys = new Set(entries.map(({ key }) => key));
    setPanelGone((shown) => [...shown.filter(({ key }) => !keys.has(key)), ...entries]);
  }, []);
  const panelRefusals = useMemo<PanelRefusalReport>(
    () => ({
      left: (entry) => {
        panelLeft.current.set(entry.key, entry);
      },
      gone: (entry) => {
        panelLeft.current.delete(entry.key);
        showPanelGone([entry]);
      },
      cleared: (key) => {
        panelLeft.current.delete(key);
        if (panelGoneRef.current.some((entry) => entry.key === key)) {
          setPanelGone((shown) => shown.filter((entry) => entry.key !== key));
        }
      },
    }),
    [showPanelGone],
  );
  // On a phone, the closed sheet hides its fields, also the message at a
  // field. So the status line says what was not saved (#506). On a wide
  // screen the panel stays beside the canvas, and Done does not show. The
  // closed sheet moves off the screen (a transform in dashboard.css), so
  // Done still has a layout box: `offsetParent` tells the two apart.
  useEffect(() => {
    if (panelOpen) return;
    const done = panelRef.current?.querySelector<HTMLElement>(".editor-side-done");
    if (done === null || done === undefined || done.offsetParent === null) return;
    showPanelGone([...panelLeft.current.values()]);
  }, [panelOpen, showPanelGone]);
  // A section the Owner removed takes its messages with it: the text went
  // with the section, so no message is needed.
  const panelMessage = panelGone
    .filter(({ sectionId }) => page.sections.some(({ id }) => id === sectionId))
    .map((entry) =>
      entry.hasPicture === true
        ? refusedRichTextInFieldStatusMessage(entry.label, {
            words: entry.text,
            hasPicture: true,
            reason: entry.reason,
          })
        : refusedInFieldStatusMessage(entry.label, entry),
    )
    .join(" ");

  function accept(data: Data) {
    if (!active.current || disabled) return;
    // The canvas reports the redraw of a language switch as a change. That
    // report can reach a handler from the render before the switch, which
    // would read the new language's text as the old language's text and
    // write French into the English field. A change is taken only when its
    // text is in the language of this render.
    if (canvasLanguage.current !== language) return;
    const result = puckDataToDefinition(
      definition,
      page,
      data,
      installedPageComponentRegistry,
    );
    if (!result.ok) {
      const reason = Object.values(result.errors)[0];
      // The reason names the internal slot and component rules an owner does
      // not need — log it for support and developers, and show the owner
      // only the matching plain sentence. See `page-composition-failure-message.ts`.
      console.error("[foundry-cms] page composition refused:", reason);
      setMessage(pageCompositionFailureMessage(reason));
      return;
    }
    if (JSON.stringify(result.definition) === JSON.stringify(definition)) return;
    setMessage("");
    onChange(result.definition);
  }
  // Puck subscribes to its data again each time `onChange` changes. A redraw
  // made in that gap, such as MergeSync's redraw of another tab's text, is
  // never reported, so Puck later drops a change back to the last reported
  // page (#462). One function for the editor's life keeps one subscription.
  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  const acceptPuckChange = useCallback(
    (data: Data) => acceptRef.current(data),
    [],
  );

  return (
    <section
      className="visual-component-editor"
      aria-label="Page editor"
      data-panel-open={panelOpen ? "true" : "false"}
    >
      <CanvasNotice>{panelOpen ? null : notice}</CanvasNotice>
      {/* The status region is always on the page, so a screen reader reads
        * each new message once. The line the Owner sees shows only with a
        * message (#581, as for the panel message below). */}
      <FieldAnnouncer text={message} />
      {message !== "" ? <p className="editor-message">{message}</p> : null}
      {/* The status region is always on the page, so a screen reader reads
        * each new message once. The line the Owner sees shows only with a
        * message (#506). */}
      <FieldAnnouncer text={panelMessage} />
      {panelMessage !== "" ? (
        <p className="editor-message" data-panel-not-saved="">{panelMessage}</p>
      ) : null}
      <div className="puck-editor-frame" aria-disabled={disabled} inert={disabled ? true : undefined}>
        <CanvasText.Provider value={canvasText}>
        <PanelRefusals.Provider value={panelRefusals}>
        <HighlightContext.Provider value={missingTextHighlight}>
        <BackToPageSettings.Provider value={backToPageSettings}>
        <Puck
          config={config as Config}
          data={initialData as Data}
          iframe={{ enabled: iframeEnabled, syncHostStyles: iframeEnabled }}
          height="46rem"
          permissions={{ insert: !disabled, drag: !disabled, duplicate: !disabled, delete: !disabled, edit: !disabled }}
          overrides={panelFieldOverrides}
          onChange={acceptPuckChange}
        >
          <Puck.Layout>
            <PermissionRefresher definition={definition} />
            <LanguageSync
              language={language}
              getPage={getPage}
              canvasLanguage={canvasLanguage}
            />
            <MergeSync mergeVersion={mergeVersion} getPage={getPage} />
            <FieldEditSync fieldEditVersion={fieldEditVersion} getPage={getPage} />
            <MissingTextSelection />
            <EndHighlightOnAction doc={document} />
            <BackOnEscape doc={document} />
            {/* The page is the editing surface: the live preview dominates,
              * and everything about the selected section sits beside it. */}
            <div className="editor-workbench">
              <EditorCanvas
                disabled={disabled}
                onAddSection={() => {
                  // On a phone the menu is in the panel sheet, so the sheet
                  // opens first, at the menu. Elsewhere the panel is docked.
                  sheetFromCanvas.current = laidOutSheetDone(panelRef.current) !== null;
                  if (sheetFromCanvas.current) setPanelOpen(true);
                  const menu = panelRef.current?.querySelector<HTMLDetailsElement>(".add-section-menu");
                  if (menu === null || menu === undefined) return;
                  menu.open = true;
                  // A keyboard user goes on from the first kind of section,
                  // and the focus scrolls the menu into view. On a phone the
                  // opened sheet puts the focus there again.
                  menu.querySelector<HTMLButtonElement>('[role="group"] button')?.focus();
                }}
              />
              {/* Phone only: taps the dimmed area to close the panel sheet. */}
              <div
                className="editor-side-scrim"
                aria-hidden="true"
                onClick={() => setPanelOpen(false)}
              />
              <aside
                ref={panelRef}
                className="editor-side"
                aria-label="Page settings and selected section"
              >
                <PanelSheetTop>
                  <PanelSheetHeader onClose={() => setPanelOpen(false)} />
                  <div className="editor-save-notice">{notice}</div>
                </PanelSheetTop>
                <SelectedSectionActions
                  disabled={disabled}
                  protectedComponentIds={referencedPageComponentIds(
                    definition,
                    page,
                  )}
                />
                <PanelFields />
                <PanelWhenEmpty>{panelWhenEmpty}</PanelWhenEmpty>
                <AddSectionMenu pageId={page.id} disabled={disabled} onAdded={onSectionAdded} />
              </aside>
            </div>
          </Puck.Layout>
        </Puck>
        </BackToPageSettings.Provider>
        </HighlightContext.Provider>
        </PanelRefusals.Provider>
        </CanvasText.Provider>
      </div>
      {media !== undefined ? (
        <MediaPicker
          open={photoPickerChoose !== null}
          csrfToken={media.csrfToken}
          workspaceId={media.workspaceId}
          siteImages={media.siteImages}
          confirmLabel="Use this photo"
          onChoose={(photo) => {
            // The picker closes first, whatever the choice does.
            setPhotoPickerChoose(null);
            const notTaken = photoPickerChoose?.(photo);
            if (notTaken !== undefined) setMessage(notTaken);
          }}
          onClose={() => setPhotoPickerChoose(null)}
        />
      ) : null}
    </section>
  );
}
