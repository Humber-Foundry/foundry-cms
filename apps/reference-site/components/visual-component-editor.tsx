"use client";

import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  createUsePuck,
  Puck,
  registerOverlayPortal,
  type Config,
  type Data,
} from "@puckeditor/core";

import {
  parseSerializedRichTextDocument,
  referencedPageComponentIds,
  serializeRichTextDocument,
  siteDesignAttributes,
  type CallToActionSection,
  type PageComponentField,
  type PageSection,
  type SiteDefinition,
  type SitePage,
} from "@humber-foundry/site-definition";

import { inlineFieldPath } from "../src/editor-language";
import { pageCompositionFailureMessage } from "../src/page-composition-failure-message";
import { definitionToPuckData, puckDataToDefinition } from "../src/page-composition-puck";
import { CanvasImageField, type OpenPhotoPicker } from "./canvas-image-field";
import { ChangePhotoField, type EditorMediaContext } from "./change-photo-field";
import { InlineText } from "./inline-text";
import type { ChosenPhoto } from "./media-gallery-item";
import { MediaPicker } from "./media-picker";
import type {
  InlineImageRenderer,
  InlineTextRenderer,
} from "../foundry/page-component-renderers";
import { RichTextEditor } from "./rich-text-editor";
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
  onTextFocus(fieldPath: string): void;
}>;

const CanvasText = createContext<CanvasTextContext>({
  page: undefined,
  missingPaths: new Set(),
  missingLabel: "",
  onTextFocus: () => undefined,
});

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
      onFocusText: () => {
        if (fieldPath !== undefined) context.onTextFocus(fieldPath);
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
  if (fieldPath === undefined) return <>{children}</>;
  const missing = context.missingPaths.has(fieldPath);
  return (
    <div
      data-field-path={fieldPath}
      className={missing ? "editor-field-missing" : undefined}
      onFocusCapture={() => {
        onFocusText?.();
        context.onTextFocus(fieldPath);
      }}
    >
      {missing ? (
        <span className="needs-translation-mark">{context.missingLabel}</span>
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
  return inlineFieldPath(page, section, name.replace(/\[(\d+)\]/gu, ".$1"));
}

/** A plain text field of the selected section, in the side panel. */
function PanelTextField({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  return (
    <TranslatableTextHolder fieldPath={useSelectedSectionFieldPath(name)}>
      {children}
    </TranslatableTextHolder>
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

  const selector = getSelectorForId(section.id);
  const isSelected =
    !disabled &&
    selector !== undefined &&
    selected !== null &&
    selected.index === selector.index &&
    (selected.zone ?? rootZone) === (selector.zone ?? rootZone);

  // The schema decides what is allowed. A refused value — emptied text, a
  // malformed destination — reverts in the editor rather than entering the
  // canvas and breaking the section's render.
  const commitField = (path: string, next: string): boolean => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return false;
    const nextProps = setAtPath(
      puckProps,
      path.split("."),
      next,
    ) as Record<string, unknown>;
    const nextSection = puckPropsToSection(registration, section, nextProps);
    if (!installedPageComponentRegistry.validate(nextSection).ok) return false;
    dispatch({
      type: "replace",
      destinationIndex: liveSelector.index,
      destinationZone: liveSelector.zone,
      data: { type: registration.type, props: { ...nextProps, id: section.id } },
      recordHistory: true,
    });
    return true;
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
    const { fieldPath, needsTranslation, onFocusText } = textProps(path);
    return (
      <InlineText
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        onCommit={(next) => commitField(path, next)}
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
  next: string,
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

  const selector = getSelectorForId(section.id);
  const isSelected =
    !disabled &&
    selector !== undefined &&
    selected !== null &&
    selected.index === selector.index &&
    (selected.zone ?? rootZone) === (selector.zone ?? rootZone);

  // One commit path for everything edited on the page itself. The schema
  // decides what is allowed; a refused value — emptied text, a malformed
  // destination — reverts in the editor instead of entering the canvas and
  // breaking the section's render.
  const commitField = (path: string, next: string): boolean => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return false;
    const nextProps = setAtPath(
      section.props,
      path.split("."),
      next,
    ) as Record<string, unknown>;
    const registration =
      installedPageComponentRegistry.components[section.component];
    if (
      registration === undefined ||
      !registration.validate({ ...section, props: nextProps }).ok
    ) {
      return false;
    }
    dispatch({
      type: "replace",
      destinationIndex: liveSelector.index,
      destinationZone: liveSelector.zone,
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
    return true;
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
    const { fieldPath, needsTranslation, onFocusText } = textProps(path);
    return (
      <InlineText
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        onCommit={(next) => commitField(path, next)}
        onSelectSection={() => {
          selectSection();
          onFocusText();
        }}
      />
    );
  };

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
        inlineImage={inlineImage}
        editingSurface
      />
    </div>
  );
}

function newStableComponentId(type: string): string {
  const typeSlug = type.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
  return `section_${typeSlug}_${crypto.randomUUID().replaceAll("-", "")}`;
}

const useVisualPuck = createUsePuck();
const ignoreRichTextValidation = () => undefined;
const ignoreTextFocus = () => undefined;
const noMissingPaths: ReadonlySet<string> = new Set();
/**
 * Every plain text field in the side panel shows its translation state, the
 * same way a text on the canvas does (spec #291 section 4.2).
 */
const panelFieldOverrides = {
  fieldTypes: { text: PanelTextField, textarea: PanelTextField },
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
  const portalRef = useRef<HTMLDivElement>(null);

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

  // The eyebrow and title sit beside the rich-text body as plain text, so they
  // edit on the page like every other section's words. The body keeps its own
  // rich-text island below.
  const commitField = (path: string, next: string): boolean => {
    const liveSelector = getSelectorForId(section.id);
    if (liveSelector === undefined) return false;
    const nextSection = setAtPath(
      section,
      path.split("."),
      next,
    ) as CallToActionSection;
    if (!installedPageComponentRegistry.validate(nextSection).ok) return false;
    dispatch({
      type: "replace",
      destinationIndex: liveSelector.index,
      destinationZone: liveSelector.zone,
      data: { type: "callToAction", props: { ...nextSection } },
      recordHistory: true,
    });
    return true;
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
    const { fieldPath, needsTranslation, onFocusText } = textProps(path);
    return (
      <InlineText
        key={path}
        path={path}
        value={value}
        multiline={options?.multiline ?? false}
        label={options?.label ?? path}
        fieldPath={fieldPath}
        needsTranslation={needsTranslation}
        onCommit={(next) => commitField(path, next)}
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
                disabled={disabled}
                invalid={false}
                describedBy={`${section.id}_title`}
                label="Body"
                onChange={(nextValue) => {
                  const selector = getSelectorForId(section.id);
                  if (selector === undefined) return;
                  dispatch({
                    type: "replace",
                    destinationIndex: selector.index,
                    destinationZone: selector.zone,
                    data: {
                      type: "callToAction",
                      props: {
                        ...section,
                        body: parseSerializedRichTextDocument(nextValue),
                      },
                    },
                    recordHistory: true,
                  });
                }}
                onValidationChange={(invalid) =>
                  onValidationChange(`${section.id}.body.rendered`, invalid)
                }
              />
            </div>
          </TranslatableTextHolder>
        }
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
        Select a section in the page to edit or move it.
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
      <span className="section-actions-label">{label}</span>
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
      </span>
    </div>
  );
}

/**
 * The one place a section is added. The new section lands after the selected
 * one — or at the end when nothing is selected — and becomes the selection, so
 * its fields are immediately in front of the owner.
 */
function AddSectionMenu({ disabled }: { disabled: boolean }) {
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
              dispatch({
                type: "insert",
                componentType: type,
                destinationIndex,
                destinationZone: rootZone,
                id: newStableComponentId(type),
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
        <RichTextEditor
          id={`${name}-editor`}
          value={serializeRichTextDocument(value)}
          disabled={false}
          invalid={false}
          describedBy={`${name}-help`}
          label={field.label}
          onChange={(nextValue) => onChange(parseSerializedRichTextDocument(nextValue))}
          onValidationChange={(invalid) => onValidationChange(name, invalid)}
        />
      </PanelTextField>
    ),
  };
}

function puckPropsToSection(
  registration: InstalledPageComponentRegistration,
  defaultSection: PageSection,
  props: Record<string, unknown>,
): PageSection {
  if (defaultSection.type === "registered") {
    return asRegisteredPageSection(registration.type, props);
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
            const section = puckPropsToSection(registration, defaultSection, props);
            if (section.type === "callToAction") {
              return <RenderedCallToActionSection definition={getDefinition()} section={section} disabled={getDisabled()} onValidationChange={onValidationChange} />;
            }
            if (section.type === "registered") {
              return <EditableRegisteredSection definition={getDefinition()} section={section} disabled={getDisabled()} media={getMediaContext()} openPhotoPicker={getOpenPhotoPicker()} />;
            }
            return (
              <EditableTypedSection
                definition={getDefinition()}
                section={section}
                puckProps={props}
                registration={registration}
                disabled={getDisabled()}
              />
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
    dispatch({
      type: "setData",
      data: definitionToPuckData(getPage(), installedPageComponentRegistry) as Data,
    });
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
 * A pending "Next missing text" request (spec #291 section 4.2): the text
 * that takes the caret when it is drawn. The host keeps it above the editor,
 * so a rebuilt editor does not start it again.
 */
export type PendingFocus = Readonly<{
  /** A new number for each request. A new request replaces the old one. */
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
}>;

/** The pending request and what the host keeps with it. */
export type PendingFocusControl = Readonly<{
  pending: PendingFocus | undefined;
  /**
   * The id of the request whose one change of selection is made. It is kept
   * by the host, so a rebuilt editor does not make the change again.
   */
  selectedFor: { current: number | undefined };
  /** The request is used, or the owner did something else: it ends. */
  end(id: number): void;
}>;

const PendingFocusContext = createContext<PendingFocusControl | undefined>(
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
 * The element that shows one field in one document, on the canvas or in the
 * side panel. A copy that is not drawn, such as one in a hidden panel, is
 * passed over.
 */
function drawnFieldElement(
  candidate: Document,
  fieldPath: string,
): HTMLElement | null {
  const selector = `[data-field-path="${CSS.escape(fieldPath)}"]`;
  for (const found of candidate.querySelectorAll<HTMLElement>(selector)) {
    const element = found.matches("input, textarea, select, [role='textbox']")
      ? found
      : (found.querySelector<HTMLElement>(
          "input, textarea, select, [contenteditable], [role='textbox']",
        ) ?? found);
    if (element.getClientRects().length > 0) return element;
  }
  return null;
}

/**
 * True while the pending request itself moves the focus, so that focus is
 * not taken for the owner's.
 */
let focusingForRequest = false;

/**
 * Makes the one change of selection for a new request, when the text is not
 * drawn anywhere yet: it selects the text's section, or no section for the
 * page's field list. Nothing else here changes the selection.
 */
function PendingFocusSelection() {
  const control = useContext(PendingFocusContext);
  const dispatch = useVisualPuck((state) => state.dispatch);
  const getSelectorForId = useVisualPuck((state) => state.getSelectorForId);
  const pending = control?.pending;
  useEffect(() => {
    if (control === undefined || pending === undefined) return;
    if (control.selectedFor.current === pending.id) return;
    control.selectedFor.current = pending.id;
    const drawn = editorDocuments().some(
      (candidate) => drawnFieldElement(candidate, pending.fieldPath) !== null,
    );
    if (drawn) return;
    const selector =
      pending.inPageList || pending.sectionId === undefined
        ? undefined
        : getSelectorForId(pending.sectionId);
    dispatch({
      type: "setUi",
      ui: {
        itemSelector:
          selector === undefined
            ? null
            : { index: selector.index, zone: selector.zone },
      },
    });
    // Only a new request selects. The getters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.id]);
  return null;
}

/**
 * Watches one document for the pending text (spec #291 section 4.2). There
 * is no timed retry: the text takes the caret when it is in the document and
 * drawn, which a change of the document reports. A focus counts only when
 * the text really took the caret.
 *
 * Any pointer press, key press, or focus that the request did not set ends
 * the request at once, so it never takes the caret from the owner. The
 * editor's document has one watcher, and each canvas document has its own,
 * drawn inside it, so a new canvas document is watched too.
 */
function PendingFocusWatcher({ doc }: { doc: Document }) {
  const control = useContext(PendingFocusContext);
  const pending = control?.pending;
  useEffect(() => {
    if (control === undefined || pending === undefined) return;
    let ended = false;
    const observer = new MutationObserver(() => tryFocus());
    const end = () => {
      if (ended) return;
      ended = true;
      observer.disconnect();
      doc.removeEventListener("pointerdown", end, true);
      doc.removeEventListener("keydown", end, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      control.end(pending.id);
    };
    const onFocusIn = () => {
      if (!focusingForRequest) end();
    };
    const tryFocus = () => {
      if (ended) return;
      const element = drawnFieldElement(doc, pending.fieldPath);
      if (element === null) return;
      element.scrollIntoView({ block: "center" });
      focusingForRequest = true;
      try {
        element.focus({ preventScroll: true });
      } finally {
        focusingForRequest = false;
      }
      if (doc.activeElement === element) end();
    };
    doc.addEventListener("pointerdown", end, true);
    doc.addEventListener("keydown", end, true);
    doc.addEventListener("focusin", onFocusIn, true);
    // A field is drawn when it is added, or when a style, class or `hidden`
    // change shows it.
    observer.observe(doc, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "style",
        "class",
        "hidden",
        "inert",
        "disabled",
        "contenteditable",
      ],
    });
    tryFocus();
    return () => {
      if (ended) return;
      ended = true;
      observer.disconnect();
      doc.removeEventListener("pointerdown", end, true);
      doc.removeEventListener("keydown", end, true);
      doc.removeEventListener("focusin", onFocusIn, true);
    };
    // A new request, or a new document, starts a new watch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.id, doc]);
  return null;
}

/** Draws a watcher inside each canvas document. */
function CanvasFrame({
  children,
  document: frameDocument,
}: {
  children: ReactNode;
  document?: Document;
}) {
  return (
    <>
      {frameDocument === undefined ? null : (
        <PendingFocusWatcher doc={frameDocument} />
      )}
      {children}
    </>
  );
}

/** The side panel body when no section is selected. */
function PanelWhenEmpty({ children }: { children?: ReactNode }) {
  const selected = useVisualPuck((state) => state.appState.ui.itemSelector);
  if (selected !== null) return null;
  return <div className="editor-side-page">{children}</div>;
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
  onTextFocus = ignoreTextFocus,
  pendingFocus,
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
  /** Called when the owner puts the caret in a text on the canvas. */
  onTextFocus?(fieldPath: string): void;
  /** Brings one text in front of the owner ("Next missing text"). */
  pendingFocus?: PendingFocusControl;
}) {
  const textFocusRef = useRef(onTextFocus);
  textFocusRef.current = onTextFocus;
  const canvasText = useMemo<CanvasTextContext>(
    () => ({
      page,
      missingPaths,
      missingLabel,
      onTextFocus: (fieldPath) => textFocusRef.current(fieldPath),
    }),
    [page, missingPaths, missingLabel],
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
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const validationRef = useRef(onValidationChange);
  validationRef.current = onValidationChange;
  const mediaRef = useRef(media);
  mediaRef.current = media;
  // The photo picker lives here, in the editor's own document, so it opens as a
  // full-screen dialog. A "Change photo" control on a canvas image asks to open
  // it and says what to do with the chosen photo.
  const [photoPickerChoose, setPhotoPickerChoose] = useState<
    ((photo: ChosenPhoto) => void) | null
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
  // The control that opens this sheet lives in the editor menu, and opening the
  // sheet closes that menu. Focus would otherwise stay on a button that has
  // just slid off screen, leaving a keyboard or screen-reader user tabbing
  // through the page from a place they cannot see. Move it into the sheet.
  const panelRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!panelOpen) return;
    const panel = panelRef.current;
    if (panel === null) return;
    // Done exists only in the phone sheet, so its being laid out is the test
    // for "this is a sheet". A docked panel on a wide screen never took focus
    // and should not start.
    const done = panel.querySelector<HTMLElement>(".editor-side-done");
    if (done === null || done.offsetParent === null) return;
    done.focus({ preventScroll: true });
  }, [panelOpen]);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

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

  return (
    <section
      className="visual-component-editor"
      aria-label="Page editor"
      data-panel-open={panelOpen ? "true" : "false"}
    >
      {message !== "" ? (
        <p className="editor-message" role="status" aria-live="polite">{message}</p>
      ) : null}
      <div className="puck-editor-frame" aria-disabled={disabled} inert={disabled ? true : undefined}>
        <CanvasText.Provider value={canvasText}>
        <PendingFocusContext.Provider value={pendingFocus}>
        <Puck
          config={config as Config}
          data={initialData as Data}
          iframe={{ enabled: iframeEnabled, syncHostStyles: iframeEnabled }}
          height="46rem"
          permissions={{ insert: !disabled, drag: !disabled, duplicate: !disabled, delete: !disabled, edit: !disabled }}
          overrides={panelFieldOverrides}
          onChange={(data) => accept(data as Data)}
        >
          <Puck.Layout>
            <PermissionRefresher definition={definition} />
            <LanguageSync
              language={language}
              getPage={getPage}
              canvasLanguage={canvasLanguage}
            />
            <PendingFocusSelection />
            <PendingFocusWatcher doc={document} />
            {/* The page is the editing surface: the live preview dominates,
              * and everything about the selected section sits beside it. */}
            <div className="editor-workbench">
              <div
                className="editor-canvas"
                aria-label="Your page — click a section to edit it"
              >
                <Puck.Preview />
              </div>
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
                <PanelSheetHeader onClose={() => setPanelOpen(false)} />
                <SelectedSectionActions
                  disabled={disabled}
                  protectedComponentIds={referencedPageComponentIds(
                    definition,
                    page,
                  )}
                />
                <PanelFields />
                <PanelWhenEmpty>{panelWhenEmpty}</PanelWhenEmpty>
                <AddSectionMenu disabled={disabled} />
              </aside>
            </div>
          </Puck.Layout>
        </Puck>
        </PendingFocusContext.Provider>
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
            photoPickerChoose?.(photo);
            setPhotoPickerChoose(null);
          }}
          onClose={() => setPhotoPickerChoose(null)}
        />
      ) : null}
    </section>
  );
}
