"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  contentTranslationNeeds,
  type ContentRevision,
} from "@humber-foundry/application";
import {
  applyLanguageViewChange,
  editorLanguageView,
  findPageById,
  isPageCompositionSlotId,
  languageName,
  listEditableSiteFields,
  listTranslatableSiteFields,
  setSectionHiddenIn,
  setTranslation,
  pageCompositionSlotId,
  pageTranslationTexts,
  translationSaveChanges,
  toPageComposition,
  siteFieldEditRefusal,
  updateEditableSiteField,
  type EditableSiteField,
  type OutOfDateTranslation,
  type PageComponentField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import {
  concurrentConflicts,
  contentEditorReducer,
  contentEditorStatusLocked,
  createContentEditorState,
  definitionsAreEqual,
  saveAnswerIsCurrent,
  takeLatestRevision,
  type LatestPersistedRevision,
  type MergeRefusal,
} from "../src/content-editor-history";
import { outboxRecordEdits } from "../src/content-editor-outbox";
import {
  contentPublicationCanRetry,
  contentPublicationHistoryRefreshKey,
  contentPublicationPollDelay,
  loadContentPublication,
  ownerOnlyRefusal,
  repeatedSectionIdRefusal,
  refreshContentPublication,
  releaseMarkerRefusal,
  sendContentPublicationAttempt,
  type OwnerMessageWithDetail,
} from "../src/content-publication-client";
import {
  saveRefusalMessage,
  sendContentRevisionAttempt,
} from "../src/content-revision-client";
import {
  addRecoveryConflicts,
  applyRecoveredFieldEdit,
  applyRecoveryEdit,
  attemptSendsBlankText,
  type BlankRecoveredText,
  removeStaleRecoveryEdits,
  translationsToCheckNote,
  withFieldCheckedBasis,
  applyStructuralRecovery,
  choiceNotOffered,
  clearStaleEdits,
  comparableRecoveryBaseValue,
  comparableRecoveryValue,
  recoveryBasisApplied,
  recoveryCompositionIdentity,
  changedFieldEdits,
  draftRecoveryEdits,
  mergeStaleRecoveryEdits,
  mergeRecoverySources,
  noLongerOnSite,
  noTranslation,
  planStructuralFirstRecovery,
  preserveStaleEdits,
  recoveryEditKey,
  recoveryFieldValues,
  recoveredPartPlace,
  recoveryToForward,
  recoverStaleEdits,
  resolveStructuralRecovery,
  synchronizeStaleEdits,
  upgradeLegacyRichTextRecoveryEdit,
  withFieldRecordsFromStructure,
  withoutHeldListValues,
  type StaleRecoveryConflict,
  type StaleRecoveryEdit,
} from "../src/content-editor-recovery";
import {
  installedPageComponentRegistry,
  listItemName,
} from "../foundry/page-components";
import { LanguageSwitch } from "./language-switch";
import { TranslationWarning } from "./translation-warning";
import {
  outboxAttemptMatchesWorkspace,
  attemptBaseRevision,
  contentEditorAutosaveInput,
  useContentEditorAutosave,
  useContentEditorPersistence,
  type ContentEditorAttemptEdits,
} from "../src/content-editor-persistence";
import { pageCompositionChanged } from "../src/page-composition-puck";
import {
  editorPageForLinkPath,
  editorPageHref,
  fieldsForEditorPage,
  recoveryReloadHref,
  resolveEditorLanguage,
  resolveEditorPage,
  type EditorPageSummary,
} from "../src/editor-page-selection";
import {
  conflictNote,
  errorsInLanguage,
  recoveredBlankTextsNote,
  recoveredLanguagesNote,
  hideOutsideLanguage,
  listOfLanguageNames,
  nextMissingTranslation,
  translatedLanguagesByPath,
  translationExistsHint,
  sectionIdOfFieldPath,
} from "../src/editor-language";
import { OutOfDateMark, type CanvasTypingFlush } from "./inline-text";
import {
  notCheckedLabel,
  outOfDateLabel,
  TranslationCheck,
  translationCheckLabel,
} from "./translation-check";
import {
  TranslationFieldCheck,
  TranslationFieldMarks,
  translationMarkIds,
  useOpenTranslationChecks,
} from "./translation-field-mark";
import { PublishingConnectionStatus } from "./connection-status";
import { DashboardBackLink } from "./dashboard-back-link";
import { DesignDestination } from "./design-destination";
import { HelpTip } from "./help-tip";
import { RichTextEditor, type RichTextRefusal } from "./rich-text-editor";
import { FieldAnnouncer } from "./changed-elsewhere-notice";
import {
  choiceNotOfferedMessage,
  refusedInFieldStatusMessage,
  refusedInLanguageStatusMessage,
  refusedOnPageInLanguageStatusMessage,
  refusedOnPageStatusMessage,
  refusedRichText,
  refusedRichTextAfterLeavingMessage,
  refusedWhileTypingMessage,
} from "../src/refused-text-messages";
import {
  PublicationHistory,
  publicationLabels,
  type PublicationRecord,
} from "./publication-history";
import {
  MergeRefusalShown,
  PageFieldChangedElsewhere,
  type PageFieldEditResult,
} from "./page-field-changed-elsewhere";
import { phoneScreen, useScreenMatches } from "./phone-screen";
import { SiteHrefField } from "./site-href-field";
import { SiteRenderer } from "./site-renderer";
import {
  VisualComponentEditor,
  type MissingTextHighlight,
  type MissingTextHighlightControl,
  useMissingTextHighlight,
} from "./visual-component-editor";
// Type only — erased at compile, so the server-only module is never bundled
// into this client component.
import type { SiteImageTile } from "../src/site-used-photos";

/**
 * A refused link as the "Not saved" message quotes it: an email address
 * without "mailto:", which the picker adds, so the message quotes what the
 * owner typed (#525).
 */
function emailAddressAsTyped(href: string): string {
  return href.startsWith("mailto:") ? href.slice("mailto:".length) : href;
}

/**
 * Reading mode: in-page anchors work; any click that would leave the editor —
 * including a middle-click opening a new tab — is stopped. Switching to Edit
 * is the way to change where a link goes.
 */
function blockedNavigationHref(event: React.MouseEvent): string | undefined {
  const anchor = (event.target as HTMLElement).closest?.("a");
  if (anchor === null || anchor === undefined) return undefined;
  const href = anchor.getAttribute("href") ?? "";
  if (href.startsWith("#")) return undefined;
  event.preventDefault();
  return href;
}

type SaveResponse = ContentRevision & Readonly<{ previewUrl: string }>;

/**
 * The field groups the Site Definition exposes. Each dashboard destination
 * renders a subset, so the owner sees only the fields for the job they opened.
 */
export const allEditableFieldGroups = [
  "Design",
  "Page",
  "Navigation",
  "Footer",
  "SEO",
  "Blog",
] as const;

export type EditableFieldGroup = (typeof allEditableFieldGroups)[number];

/** Everything that changes what a page says, without the design tokens. */
export const pageFieldGroups = [
  "Page",
  "Navigation",
  "Footer",
  "SEO",
] as const satisfies ReadonlyArray<EditableFieldGroup>;

/** The controlled design primitives: typography, colour, spacing, width. */
export const designFieldGroups = [
  "Design",
] as const satisfies ReadonlyArray<EditableFieldGroup>;

function publicationIsActive(publication: PublicationRecord): boolean {
  return !["verified-live", "blocked", "failed"].includes(publication.status);
}

/** A save attempt's idempotency key, and the working draft it was built from. */
type SentAttemptDraft = Readonly<{
  idempotencyKey: string;
  definition: SiteDefinition;
}>;

export function ContentEditor({
  csrfToken,
  initialRevision,
  initialPreviewUrl,
  initialStale = false,
  activeWorkspaceUrl,
  staleRecovery,
  revisionHead = initialRevision,
  revisionHeadPreviewUrl = initialPreviewUrl,
  onRevisionSaved = () => undefined,
  onContentStale = () => undefined,
  heading = "Content editor",
  fieldGroups = allEditableFieldGroups,
  showComposition = true,
  showDesignDestination = false,
  showPublicationHistory = true,
  siteImages = [],
  selectedPageId,
  selectedLanguage,
  pages = [],
}: {
  csrfToken: string;
  initialRevision: ContentRevision;
  initialPreviewUrl: string;
  initialStale?: boolean;
  activeWorkspaceUrl: string;
  staleRecovery?: Readonly<{
    id: string;
    sourceWorkspaceId: string;
  }>;
  revisionHead?: ContentRevision;
  revisionHeadPreviewUrl?: string;
  onRevisionSaved?(revision: ContentRevision, previewUrl: string): void;
  onContentStale?(): void;
  mediaAccessToken?: string;
  /** The accessible name for this editing surface, e.g. "Pages" or "Design". */
  heading?: string;
  /**
   * Which field groups this destination shows. Pages and Design edit the same
   * revision through the same save and publish controls; they differ only in
   * which fields they put in front of the owner.
   */
  fieldGroups?: ReadonlyArray<EditableFieldGroup>;
  /** The visual page canvas belongs to Pages, not to Design or Blog. */
  showComposition?: boolean;
  /**
   * Design replaces the plain list of fields with the preset looks, the
   * fine-tune controls and a live preview of the site.
   */
  showDesignDestination?: boolean;
  showPublicationHistory?: boolean;
  /**
   * Every photo the site already shows, so the canvas photo picker lists
   * existing photos, not only uploaded ones. Empty on surfaces that pass none.
   */
  siteImages?: ReadonlyArray<SiteImageTile>;
  /**
   * The page the owner opened, from `?page=` in the address. Absent on a
   * destination that edits the whole site, which then works on the home page.
   */
  selectedPageId?: string;
  /**
   * The language the owner edits in, from `&lang=` in the address. Absent,
   * or a language the site does not have, opens the default language.
   */
  selectedLanguage?: string;
  /** Every page of the draft, for the page switcher. Empty when there is no
   * switcher to show. */
  pages?: ReadonlyArray<EditorPageSummary>;
}) {
  const [state, dispatch] = useReducer(
    contentEditorReducer,
    createContentEditorState({
      definition: initialRevision.definition,
      revision: initialRevision.revision,
      stale: initialStale,
    }),
  );
  // The newest revision this editor has taken. It moves in the same step
  // as each dispatch that takes a newer revision, so a save answer that
  // comes before the next render is checked against it (#456).
  const latestPersistedRevision = useRef<LatestPersistedRevision>({
    current: state.persistedRevision,
  });
  // The message, and whether it needs the Owner: a refused or failed save,
  // a conflict or a stale draft. It is one value, set in one call, so the
  // two never differ. On a phone such a message is also on the screen (#550).
  const [shownMessage, showMessage] = useState({
    text: initialStale
      ? "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved."
      : "",
    needsOwner: initialStale,
  });
  const message = shownMessage.text;
  const setMessage = useCallback((text: string) => showMessage({ text, needsOwner: false }), []);
  const setOwnerMessage = (text: string) => showMessage({ text, needsOwner: true });
  // Technical detail for the current message, shown behind "Technical
  // details" (ADR-0046 section 2). It belongs to one message only, so it
  // shows only while that message is the one on screen.
  const [messageDetail, setMessageDetail] =
    useState<OwnerMessageWithDetail | null>(null);
  const technicalDetails =
    messageDetail !== null && messageDetail.message === message ? (
      <details className="connection-status-details">
        <summary>Technical details</summary>
        <p>{messageDetail.technicalDetail}</p>
      </details>
    ) : null;
  // The page opens in browse mode: the site reads and scrolls as itself, with
  // no editing chrome, until the owner deliberately switches to editing.
  const [editorMode, setEditorMode] = useState<"browse" | "edit">("browse");

  // On a phone the top controls are hidden by default so the site fills the
  // screen; a floating button opens them as a sheet. This flag is that sheet's
  // open state. On a wide screen the controls are always shown and this is
  // ignored — the sheet styling only exists in the phone media query.
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  // Mirrors the page editor's own side-panel sheet state up here, so the
  // floating Menu button can hide while that sheet is open (and the reverse).
  const [editorPanelOpen, setEditorPanelOpen] = useState(false);
  const onPhone = useScreenMatches(phoneScreen);

  // The full-window editor covers the dashboard chrome; anything under the
  // overlay leaves the keyboard and screen-reader order unless made inert.
  useEffect(() => {
    if (!showComposition) return;
    const covered = document.querySelectorAll(
      ".dashboard-header, .dashboard-nav",
    );
    covered.forEach((element) => element.setAttribute("inert", ""));
    return () =>
      covered.forEach((element) => element.removeAttribute("inert"));
  }, [showComposition]);
  const [mutationToken, setMutationToken] = useState(csrfToken);
  const [previewUrl, setPreviewUrl] = useState(initialPreviewUrl);
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [previewedRevision, setPreviewedRevision] = useState<number | null>(
    null,
  );
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [publication, setPublication] =
    useState<PublicationRecord | null>(null);
  const [publicationBusy, setPublicationBusy] = useState(false);
  const [publicationPollAttempt, setPublicationPollAttempt] = useState(0);
  const [openingPreview, setOpeningPreview] = useState(false);
  const [invalidRichTextSources, setInvalidRichTextSources] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const hasInvalidRichText = invalidRichTextSources.size > 0;
  // Anything but "saved" means the working definition holds edits the saved
  // revision does not: "dirty" and "saving" while a save is pending,
  // "conflict" while another session's revision has landed underneath, and
  // "stale" when the whole workspace is behind production.
  const hasUnsavedChanges = state.status !== "saved";
  // The address the owner asked to go to while edits were still unsaved. The
  // prompt holds it until they choose to leave or to stay.
  const [addressToLeaveFor, setAddressToLeaveFor] = useState<string | null>(null);
  // Ties the "Editing" label to its control. Generated, because the editor may
  // be mounted more than once on a screen and an id must stay unique.
  const pageChooserId = useId();
  const [recoveryConflicts, setRecoveryConflicts] = useState<
    ReadonlyArray<StaleRecoveryConflict>
  >([]);
  const pendingWorkspaceAttempt = useRef<{
    body: string;
    idempotencyKey: string;
  } | null>(null);
  const pendingApprovalAttempt = useRef<{
    body: string;
    idempotencyKey: string;
    revision: number;
  } | null>(null);
  const pendingPublicationAttempt = useRef<{
    body: string;
    idempotencyKey: string;
  } | null>(null);
  const pendingDeploymentRetryAttempt = useRef<{
    body: string;
    idempotencyKey: string;
  } | null>(null);
  const activeRecovery = useRef(staleRecovery);
  const recoveryApplied = useRef(false);
  const recoverySyncReady = useRef(false);
  const recoveryPending = useRef<StaleRecoveryEdit[]>([]);
  // Recovered rich texts with no visible text that the draft did not take,
  // by recovery key (#516): the text, and why it was refused. They are not
  // conflicts, and they leave the browser recovery record. The field says
  // that the text was not saved, until the Owner changes the field.
  const [blankRecoveredTexts, setBlankRecoveredTexts] = useState<
    ReadonlyMap<string, Readonly<{ value: string; reason: string }>>
  >(() => new Map());
  /** Takes recovered edits out of this tab's browser recovery record. */
  const setAsideRecoveredEdits = (
    edits: ReadonlyArray<StaleRecoveryEdit>,
  ): void => {
    const keys = new Set(edits.map((edit) => recoveryEditKey(edit)));
    recoveryPending.current = recoveryPending.current.filter(
      (edit) => !keys.has(recoveryEditKey(edit)),
    );
  };
  /**
   * Keeps blank recovered rich texts out of the draft and out of the
   * browser recovery record (#516).
   */
  const setAsideBlankRecoveredTexts = (
    blank: ReadonlyArray<BlankRecoveredText>,
  ): void => {
    if (blank.length === 0) return;
    setAsideRecoveredEdits(blank.map(({ edit }) => edit));
    setBlankRecoveredTexts((current) => {
      const next = new Map(current);
      for (const { edit, reason } of blank) {
        next.set(recoveryEditKey(edit), { value: edit.value, reason });
      }
      return next;
    });
  };
  /** A recovered part's name and page, as a recovery row shows it (#576). */
  const partName = (path: string): string => {
    const place = recoveredPartPlace(state.workingDefinition, path);
    return place === undefined
      ? noLongerOnSite
      : `${place.name} on the page “${place.page.title}”`;
  };
  /** The sentence for each recovered choice the site no longer offers. */
  const notOfferedNote = (edits: ReadonlyArray<StaleRecoveryEdit>): string =>
    edits
      .map((edit) => {
        const place = recoveredPartPlace(state.workingDefinition, edit.path);
        const page =
          place?.page.id === selectedPage.id ? undefined : place?.page.title;
        const kept = optionLabel(place?.field, place?.value);
        const name = place?.name ?? noLongerOnSite;
        return ` ${choiceNotOfferedMessage(name, page, kept)}`;
      })
      .join("");
  const [recoverySourcesReady, setRecoverySourcesReady] = useState(
    staleRecovery === undefined,
  );
  const saveInFlight = useRef(false);
  /**
   * The flush of the canvas text that has the caret, if it has one. Called
   * just before a conflict locks the editor, so typing not sent yet goes
   * into the draft first, as leaving the text puts it there (#462).
   */
  const canvasTyping: CanvasTypingFlush = useRef<(() => void) | null>(null);
  /**
   * The idempotency key of the last attempt this page built, and the working
   * draft it was built from. A retry sends the same attempt, so the editor
   * compares the result with the draft that attempt carries, not with a newer
   * one made since.
   */
  const attemptDraft = useRef<SentAttemptDraft | null>(null);
  /**
   * The same as `attemptDraft`, as state, so browser recovery storage is
   * written again when it changes (#335).
   */
  const [attemptSent, setAttemptSent] = useState<SentAttemptDraft | null>(
    null,
  );
  const rememberAttemptDraft = (draft: SentAttemptDraft) => {
    attemptDraft.current = draft;
    setAttemptSent(draft);
  };
  /** The working draft of the latest render, for a save that ends later. */
  const latestWorkingDefinition = useRef(state.workingDefinition);
  latestWorkingDefinition.current = state.workingDefinition;
  const latestRevisionHead = useRef(revisionHead.revision);
  latestRevisionHead.current = revisionHead.revision;
  const persistedFields = useMemo(
    () => listEditableSiteFields(state.persistedDefinition),
    [state.persistedDefinition],
  );
  useEffect(() => {
    setPreviewUrl(revisionHeadPreviewUrl);
  }, [revisionHeadPreviewUrl]);
  const workingFields = useMemo(
    () => listEditableSiteFields(state.workingDefinition),
    [state.workingDefinition],
  );
  // The page the owner opened. One rule, in editor-page-selection.ts, answers
  // this for every screen that has to know.
  const selectedPage = useMemo(
    () => resolveEditorPage(state.workingDefinition, selectedPageId).page,
    [state.workingDefinition, selectedPageId],
  );
  /**
   * The language the owner edits in (spec #291 section 4.1). Switching it
   * changes the view, not the draft: the working state stays the whole
   * stored definition, default text and every translation, so Undo works
   * across a switch. The canvas and the field list draw the view.
   */
  const [requestedLanguage, setRequestedLanguage] = useState(selectedLanguage);
  const siteLanguages = state.workingDefinition.site.languages;
  const language = resolveEditorLanguage(
    state.workingDefinition,
    requestedLanguage,
  );
  const inDefaultLanguage = language === siteLanguages.default;
  const languageView = useMemo(
    () =>
      editorLanguageView(
        state.workingDefinition,
        language,
        installedPageComponentRegistry,
      ),
    [state.workingDefinition, language],
  );
  const viewPage = useMemo(
    () => resolveEditorPage(languageView.definition, selectedPageId).page,
    [languageView.definition, selectedPageId],
  );
  const translatablePaths = useMemo(
    () =>
      new Set(
        listTranslatableSiteFields(
          state.workingDefinition,
          installedPageComponentRegistry,
        ).map(({ path }) => path),
      ),
    [state.workingDefinition],
  );
  // The texts this page still needs in the language, in field-list order:
  // to write (missing) and to check (out of date). The page list and MCP
  // count the same lists (`pageTranslationTexts`, issue #300).
  const pageTexts = useMemo(
    () =>
      pageTranslationTexts(
        state.workingDefinition,
        languageView,
        selectedPage.id,
        installedPageComponentRegistry,
      ),
    [state.workingDefinition, languageView, selectedPage.id],
  );
  // The pages that still need texts in another language. The Publish panel
  // warns with them, and the Draft review screen warns with the same list
  // (`contentTranslationNeeds`, #301). A warning never stops a publish
  // (spec #291 decision 6).
  const translationNeeds = useMemo(
    () =>
      contentTranslationNeeds(
        state.workingDefinition,
        installedPageComponentRegistry,
      ),
    [state.workingDefinition],
  );
  const missingTexts = pageTexts.missing;
  const outOfDateTexts = pageTexts.outOfDate;
  // The texts among them that were not checked against any default-language
  // text, so their mark says "Not checked yet" (#391).
  const notCheckedPaths = useMemo(
    () =>
      new Set(
        [...languageView.outOfDate]
          .filter(([, check]) => check.basis === undefined)
          .map(([path]) => path),
      ),
    [languageView.outOfDate],
  );
  const outOfDatePaths = useMemo(
    () => new Set(languageView.outOfDate.keys()),
    [languageView],
  );
  // In the default language: which texts have a translation, so the field
  // hint can say a change marks it for checking (spec #291 section 4.3).
  const translatedByPath = useMemo(
    () =>
      inDefaultLanguage
        ? translatedLanguagesByPath(state.workingDefinition)
        : undefined,
    [inDefaultLanguage, state.workingDefinition],
  );
  const translatedHint = useCallback(
    (path: string) => {
      const languages = translatedByPath?.get(path);
      return languages === undefined || languages.length === 0
        ? undefined
        : translationExistsHint(languages);
    },
    [translatedByPath],
  );
  const missingLabel = `needs ${languageName(language)}`;
  const outOfDateMarkLabel = outOfDateLabel(languageName(siteLanguages.default));
  // The text the owner last moved to or put the caret in, so "Next missing
  // text" goes on from there and "Same in French" knows which text it means.
  const [focusedText, setFocusedText] = useState<string | undefined>();
  // The sections the owner added from "Add section" while editing a language
  // that is not the default. Each starts hidden in the other languages
  // (decision 13). A duplicate is not here: it is shared like a move.
  const addedInLanguage = useRef(new Map<string, string>());
  // "Layout and photos are shared by English and French": said once in each
  // browser session, the first time the owner edits another language (spec
  // #291 section 4.5).
  const [sharedLayoutNoteShown, setSharedLayoutNoteShown] = useState(false);
  useEffect(() => {
    if (inDefaultLanguage) return;
    try {
      if (window.sessionStorage.getItem(sharedLayoutNoteKey) !== null) return;
      window.sessionStorage.setItem(sharedLayoutNoteKey, "said");
    } catch {
      // Without session storage the note is said each time; that is better
      // than never.
    }
    setSharedLayoutNoteShown(true);
  }, [inDefaultLanguage]);
  // "Next missing text": the text the owner asked to see. The editor
  // selects its place, scrolls it into view and marks it; the owner clicks
  // to edit it. The mark ends when the owner acts, or at the next press.
  const [highlight, setHighlight] = useState<MissingTextHighlight | undefined>();
  const highlightIds = useRef(0);
  const highlightSelected = useCallback((id: number) => {
    setHighlight((current) =>
      current?.id === id ? { ...current, selected: true } : current,
    );
  }, []);
  const endHighlight = useCallback((id: number) => {
    setHighlight((current) => (current?.id === id ? undefined : current));
  }, []);
  const highlightControl = useMemo<MissingTextHighlightControl>(
    () => ({
      highlight,
      selected: highlightSelected,
      end: endHighlight,
    }),
    [highlight, highlightSelected, endHighlight],
  );
  /** The language to put in an address: none for the default language. */
  const addressLanguage = inDefaultLanguage ? undefined : language;
  /**
   * The address of the editor on this page. A save and a recovery clean-up
   * both rewrite the address, so they must keep the page the owner is on
   * instead of dropping back to the home page, and the language too.
   */
  const editorUrl = editorPageHref(
    activeWorkspaceUrl,
    selectedPage.id,
    addressLanguage,
  );
  /**
   * The fields this page shows: its own, plus the fields that belong to the
   * whole site. Every page's fields stay in the draft and stay saved; this
   * only decides what is put in front of the owner.
   */
  const viewFields = useMemo(
    () =>
      languageView.definition === state.workingDefinition
        ? workingFields
        : listEditableSiteFields(languageView.definition),
    [languageView.definition, state.workingDefinition, workingFields],
  );
  const shownFields = useMemo(
    () => fieldsForEditorPage(viewFields, selectedPage.id),
    [viewFields, selectedPage.id],
  );
  // The keys of the left-out values a field on screen shows (#525). A
  // field adds its key in a layout effect, which runs before this
  // editor's, so the announcement below already knows it.
  const shownRefusals = useRef(new Set<string>());
  const [, setShownRefusalsVersion] = useState(0);
  // A screen reader hears each left-out value once: at its field, or here.
  const announcedRefusals = useRef(new WeakSet<MergeRefusal>());
  const showRefusal = useMemo(
    () =>
      Object.assign(
        (key: string) => {
          shownRefusals.current.add(key);
          setShownRefusalsVersion((version) => version + 1);
          return () => {
            shownRefusals.current.delete(key);
            setShownRefusalsVersion((version) => version + 1);
          };
        },
        { announced: (entry: MergeRefusal) => announcedRefusals.current.has(entry) },
      ),
    [],
  );
  const [refusalAnnouncement, setRefusalAnnouncement] = useState("");
  useLayoutEffect(() => {
    const fresh = (state.refusedByMerge ?? []).filter(
      (entry) => !announcedRefusals.current.has(entry),
    );
    fresh.forEach((entry) => announcedRefusals.current.add(entry));
    const offScreen = fresh.filter(({ key }) => !shownRefusals.current.has(key));
    if (offScreen.length > 0) {
      setRefusalAnnouncement(offScreen.map(refusalSentence).join(" "));
    }
    // A new entry is a new object, so the list alone decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.refusedByMerge]);
  const richTextPaths = useMemo(
    () =>
      new Set(
        workingFields
          .filter((field) => field.format === "richText")
          .map((field) => field.path),
      ),
    [workingFields],
  );
  const edits = useMemo(
    () => changedFieldEdits(persistedFields, workingFields),
    [persistedFields, workingFields],
  );
  /**
   * The structural change of each page whose sections differ from the stored
   * draft, at most one per page.
   *
   * Every page is checked, not only the page the owner has open. A restored
   * draft or a revision saved elsewhere can leave an unsaved structural change
   * on a page the owner is not looking at, and a save that carried the open
   * page alone would throw it away. See ADR-0032.
   */
  const changedPages = useMemo(
    () =>
      state.workingDefinition.pages.flatMap((page) => {
        const persistedPage = findPageById(state.persistedDefinition, page.id);
        return pageCompositionChanged(persistedPage, page)
          ? [{ page, persistedPage, composition: toPageComposition(page) }]
          : [];
      }),
    [state.persistedDefinition, state.workingDefinition],
  );
  const compositions = useMemo(
    () => changedPages.map(({ composition }) => composition),
    [changedPages],
  );
  /**
   * The translations this draft writes or takes out. The field edits above
   * carry default-language text only, so a save carries these beside them
   * (spec #291 section 4.6).
   */
  const translationSave = useMemo(
    () =>
      translationSaveChanges(
        state.persistedDefinition,
        state.workingDefinition,
        installedPageComponentRegistry,
      ),
    [state.persistedDefinition, state.workingDefinition],
  );
  const hasUnsavedTranslations =
    translationSave.edits.length > 0 || translationSave.cleared.length > 0;
  /**
   * Whether this draft holds a change the server has not stored yet.
   *
   * Read from the edits themselves, not from the editor's status. A workspace
   * that is merely stale, or mid-save, has nothing the owner would lose, and
   * telling them otherwise would be untrue.
   */
  const hasUnsavedEdits =
    edits.length > 0 || compositions.length > 0 || hasUnsavedTranslations;
  const recoverableEdits = useMemo<StaleRecoveryEdit[]>(
    () =>
      draftRecoveryEdits(
        state.persistedDefinition,
        state.workingDefinition,
        state.conflictBaseDefinition,
      ),
    [
      state.conflictBaseDefinition,
      state.persistedDefinition,
      state.workingDefinition,
    ],
  );
  /**
   * The recovery record of the attempt whose sent draft this page knows: the
   * edits the attempt sends, and the edits made after it started, on the sent
   * draft. An undo made during the save is a newer edit back to the start
   * value, so it is kept (#335).
   */
  const attemptEdits = useMemo<ContentEditorAttemptEdits | null>(
    () =>
      attemptSent === null
        ? null
        : {
            idempotencyKey: attemptSent.idempotencyKey,
            edits: draftRecoveryEdits(
              state.persistedDefinition,
              attemptSent.definition,
              state.conflictBaseDefinition,
            ),
            newerEdits: draftRecoveryEdits(
              attemptSent.definition,
              state.workingDefinition,
            ),
          },
    [
      attemptSent,
      state.conflictBaseDefinition,
      state.persistedDefinition,
      state.workingDefinition,
    ],
  );
  const persistence = useContentEditorPersistence({
    workspaceId: initialRevision.workspaceId,
    baseRevision: state.persistedRevision,
    edits: recoverableEdits,
    attemptEdits,
    // A workspace that opened stale holds its recovered edits outside the
    // draft, so the stored record is their only copy.
    recoveryBlocked: recoveryConflicts.length > 0 || initialStale,
    onStorageError: setMessage,
  });
  // The sent draft is needed only while its attempt is the stored one.
  useEffect(() => {
    if (
      attemptSent !== null &&
      persistence.attempt?.idempotencyKey !== attemptSent.idempotencyKey
    ) {
      setAttemptSent(null);
    }
  }, [attemptSent, persistence.attempt]);
  const discardPersistenceAttempt = useRef(persistence.discardAttempt);
  discardPersistenceAttempt.current = persistence.discardAttempt;
  const updateRichTextValidation = useCallback(
    (source: string, invalid: boolean) => {
      setInvalidRichTextSources((current) => {
        if (current.has(source) === invalid) {
          return current;
        }
        const next = new Set(current);
        if (invalid) {
          next.add(source);
        } else {
          next.delete(source);
        }
        return next;
      });
      if (!invalid) {
        return;
      }
      // The same rule as `discardEvidenceForChangedDraft`: a running save
      // attempt is not ended.
      if (!saveInFlight.current) {
        discardPersistenceAttempt.current();
      }
      setApprovalId(null);
      setPreviewedRevision(null);
      pendingApprovalAttempt.current = null;
      pendingPublicationAttempt.current = null;
    },
    [],
  );
  const updateVisualRichTextValidation = useCallback(
    (source: string, invalid: boolean) =>
      updateRichTextValidation(`visual:${source}`, invalid),
    [updateRichTextValidation],
  );
  const groups = fieldGroups;
  const editorLocked =
    !persistence.coordinated ||
    !persistence.ready ||
    contentEditorStatusLocked(state.status) ||
    recoveryConflicts.length > 0 ||
    publicationBusy;

  // The fields a conflict lists as changed elsewhere, in the language the
  // owner edits in. The canvas text with the caret shows its message for
  // one of them while the conflict lasts (#462).
  const canvasConflictPaths = useMemo<ReadonlySet<string>>(() => {
    if (state.status !== "conflict") return new Set();
    const errors = errorsInLanguage(state.errors, language, siteLanguages.default);
    return new Set(
      Object.keys(errors).filter((path) => (errors[path] ?? "") !== ""),
    );
  }, [state.status, state.errors, language, siteLanguages.default]);

  // The mark of "Next missing text" ends when the language or the page
  // changes, and when a recovery choice opens: the text it named is no
  // longer the one in front of the owner.
  const recoveryOpen =
    state.status === "conflict" ||
    state.status === "stale" ||
    recoveryConflicts.length > 0;
  useEffect(() => {
    setHighlight(undefined);
  }, [language, selectedPage.id]);
  useEffect(() => {
    if (!recoveryOpen) return;
    setHighlight(undefined);
    // The locked canvas frame is inert, Done with it, so the phone panel
    // sheet closes, and the notice above the page shows its button (#550).
    setEditorPanelOpen(false);
  }, [recoveryOpen]);

  // A message that needs the Owner ends when the draft is saved, by any
  // path: an answer, a newer revision first, or Undo back to the stored
  // draft. Other messages stay (#550).
  useEffect(() => {
    if (state.status !== "saved") return;
    showMessage((shown) => (shown.needsOwner ? { text: "", needsOwner: false } : shown));
  }, [state.status]);

  useEffect(() => {
    if (revisionHead.revision > state.persistedRevision) {
      // The draft an attempt that has not ended was sent from, if this page
      // built it. Read before the attempt is discarded.
      const sent =
        attemptDraft.current !== null &&
        attemptDraft.current.idempotencyKey ===
          persistence.attempt?.idempotencyKey
          ? attemptDraft.current.definition
          : undefined;
      persistence.discardAttempt();
      takeLatestRevision(latestPersistedRevision.current, revisionHead.revision);
      // When the reducer will find a conflict, the typing in the canvas text
      // with the caret goes into the draft first, and then the conflict locks
      // it. The check is the reducer's own function on the committed draft,
      // so typing that is not sent yet never makes a conflict: that case
      // stays with the #427 message (#462). The
      // reducer then runs the same check again on the draft with the typing.
      if (
        concurrentConflicts(state, revisionHead.definition, sent).hasConflict
      ) {
        canvasTyping.current?.();
      }
      dispatch({
        type: "externalRevision",
        definition: revisionHead.definition,
        revision: revisionHead.revision,
        ...(sent === undefined ? {} : { sent }),
      });
      setApprovalId(null);
      setPublication((current) =>
        current !== null && publicationIsActive(current) ? current : null,
      );
      setPreviewedRevision(null);
      pendingApprovalAttempt.current = null;
      pendingPublicationAttempt.current = null;
      pendingDeploymentRetryAttempt.current = null;
    }
  }, [persistence, revisionHead, state.persistedRevision]);

  useEffect(() => {
    if (state.status !== "saving") {
      saveInFlight.current = false;
    }
  }, [state.status]);

  useEffect(() => {
    let cancelled = false;
    void persistence
      .read()
      .then((record) => {
        const newerEdits = record?.newerEdits ?? [];
        if (
          cancelled ||
          record === null ||
          record.edits.length + newerEdits.length === 0
        ) {
          return;
        }
        const upgrade = (edit: StaleRecoveryEdit) =>
          upgradeLegacyRichTextRecoveryEdit(edit, richTextPaths);
        // A structure record written before #343 also gives a field record
        // for each text it changes. Newer edits are written only by an
        // editor that already writes those field records (#335).
        const recoveredEdits = withFieldRecordsFromStructure(
          state.workingDefinition,
          record.edits.map(upgrade),
        );
        const recoveredNewerEdits = withFieldRecordsFromStructure(
          state.workingDefinition,
          newerEdits.map(upgrade),
        );
        // A fresh workspace takes every edit as one list on the stored
        // revision. A newer edit replaces the attempt's edit at its path
        // (#335).
        recoveryPending.current = mergeRecoverySources(
          recoveryPending.current,
          outboxRecordEdits({
            edits: recoveredEdits,
            newerEdits: recoveredNewerEdits,
          }),
        );
        if (initialStale) {
          setMessage(
            "Unsaved browser edits were recovered. Start a fresh workspace to carry them forward.",
          );
          return;
        }
        const conflicts: StaleRecoveryConflict[] = [];
        const recovered: StaleRecoveryEdit[] = [];
        // Recovered rich texts with no visible text (#516). They are not
        // conflicts: nobody changed them elsewhere.
        const blank: BlankRecoveredText[] = [];
        // Recovered choices that the site no longer offers (#576).
        const notOffered: StaleRecoveryEdit[] = [];
        let alreadyAppliedCount = 0;
        // Whether a recovered basis failed the field checks and was taken
        // out (#391). The message then asks the owner to check.
        let basisTakenOut = false;
        let recoveryDefinition = state.workingDefinition;
        /**
         * Puts recovered edits back into the draft, each where its base value
         * still stands. Returns how many edits did not go into the draft: the
         * conflicts, and the rich texts with no visible text (#516).
         */
        const applyRecovered = (
          editsToApply: ReadonlyArray<StaleRecoveryEdit>,
        ): number => {
          const conflictsBefore = conflicts.length;
          const blankBefore = blank.length;
          const {
            orderedEdits,
            destinationValues: currentValues,
          } = planStructuralFirstRecovery(recoveryDefinition, editsToApply);
          for (const orderedEdit of orderedEdits) {
            // The same field checks as the save. A basis the field refuses
            // is taken out, and the text is kept (#391).
            const edit = withFieldCheckedBasis(recoveryDefinition, orderedEdit);
            if (edit !== orderedEdit) basisTakenOut = true;
            const currentValue = currentValues.get(recoveryEditKey(edit));
            if (currentValue === undefined) {
              conflicts.push({
                ...edit,
                currentValue: null,
                reason: "missing",
              });
              continue;
            }
            if (
              currentValue === comparableRecoveryValue(edit) &&
              recoveryBasisApplied(recoveryDefinition, edit)
            ) {
              alreadyAppliedCount += 1;
              continue;
            }
            // A choice the site no longer offers is never a row: it goes on
            // to be set aside with its sentence (#576).
            if (
              currentValue !== comparableRecoveryBaseValue(edit) &&
              !choiceNotOffered(recoveryDefinition, edit)
            ) {
              conflicts.push({
                ...edit,
                currentValue,
                reason: "changed",
              });
              continue;
            }
            if (isPageCompositionSlotId(edit.path)) {
              const result = applyStructuralRecovery(
                recoveryDefinition,
                edit,
              );
              if (result.ok) {
                recoveryDefinition = result.definition;
                dispatch({
                  type: "compose",
                  definition: result.definition,
                  refreshProjection: true,
                });
                recovered.push(edit);
              } else {
                conflicts.push({
                  ...edit,
                  currentValue,
                  reason: "changed",
                });
              }
            } else {
              const outcome = applyRecoveredFieldEdit(
                recoveryDefinition,
                edit,
              );
              if (outcome.kind === "applied") {
                recoveryDefinition = outcome.definition;
                dispatchRecoveredEdit(edit, outcome.definition);
                recovered.push(edit);
              } else if (outcome.kind === "blank") {
                blank.push(outcome.blank);
              } else if (outcome.kind === "notOffered") {
                notOffered.push(edit);
              } else {
                conflicts.push({
                  ...edit,
                  currentValue,
                  reason: "changed",
                });
              }
            }
          }
          return (
            conflicts.length - conflictsBefore + (blank.length - blankBefore)
          );
        };
        // First the stored attempt's own edits. When the server already took
        // the attempt, the page opens on that revision, and they read as
        // already applied.
        const attemptConflicts = applyRecovered(recoveredEdits);
        const attemptDefinition = recoveryDefinition;
        // Then the edits made after the attempt started, on top of it (#335).
        applyRecovered(recoveredNewerEdits);
        setAsideBlankRecoveredTexts(blank);
        setAsideRecoveredEdits(notOffered);
        if (
          alreadyAppliedCount ===
          recoveredEdits.length + recoveredNewerEdits.length
        ) {
          recoveryPending.current = [];
          void persistence.clear();
          setMessage(
            "Your last unsaved edits were already in this draft.",
          );
          return;
        }
        setRecoveryConflicts((current) =>
          addRecoveryConflicts(current, withoutHeldListValues(conflicts)),
        );
        if (
          attemptConflicts === 0 &&
          record.baseRevision === state.persistedRevision &&
          outboxAttemptMatchesWorkspace(
            record,
            initialRevision.workspaceId,
          ) &&
          // An older record's attempt can send a blank text that its edits
          // no longer hold. It is not sent again (#516).
          !attemptSendsBlankText(attemptDefinition, record.attempt!.body)
        ) {
          // The attempt is sent again unchanged. In a record with a newer
          // edits list, the record's edits are exactly the attempt's edits,
          // so the draft it sends is the stored revision with those edits.
          // The edits made after it started then stay newer edits across
          // more reloads and retries. A record from an older editor has no
          // such list: its edits can hold more than the attempt sends, so
          // the sent draft stays unknown, as before.
          if (record.newerEdits !== undefined) {
            rememberAttemptDraft({
              idempotencyKey: record.attempt!.idempotencyKey,
              definition: attemptDefinition,
            });
          }
          persistence.restoreAttempt(record.attempt!);
        }
        // Blank recovered texts left the record, so the message says so,
        // in every case (#516).
        const blankNote =
          recoveredBlankTextsNote(
            blank,
            state.workingDefinition.site.languages.default,
          ) + notOfferedNote(notOffered);
        if (conflicts.length > 0) {
          setMessage(
            `Unsaved browser edits were recovered, but some overlap newer values. Resolve each one before saving.${blankNote}`,
          );
        } else if (recovered.length > 0) {
          // The message names any other language, because the owner sees
          // one language at a time (#299).
          const languages =
            recoveredLanguagesNote(recovered) +
            translationsToCheckNote(basisTakenOut);
          setMessage(
            record.baseRevision === state.persistedRevision
              ? `Unsaved browser edits were recovered.${languages} Review and save them when ready.${blankNote}`
              : `Unsaved browser edits were added to the latest revision.${languages} Review and save them when ready.${blankNote}`,
          );
        } else if (blankNote !== "") {
          setMessage(blankNote.trim());
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessage(
            "Browser recovery storage is unavailable. Keep this tab open until your edits are saved.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          persistence.finishHydration();
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadContentPublication({
      workspaceId: initialRevision.workspaceId,
    })
      .then((result) => {
        if (
          !cancelled &&
          typeof result === "object" &&
          result !== null &&
          "publication" in result &&
          typeof result.publication === "object" &&
          result.publication !== null
        ) {
          setPublication(
            (current) => current ?? (result.publication as PublicationRecord),
          );
        }
      })
      .catch(() => {
        // A missing publication configuration must not block draft editing.
      });
    return () => {
      cancelled = true;
    };
  }, [initialRevision.workspaceId]);

  useEffect(() => {
    pendingDeploymentRetryAttempt.current = null;
  }, [publication?.id]);

  useEffect(() => {
    if (
      publication === null ||
      !publicationIsActive(publication)
    ) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await refreshContentPublication({
          workspaceId: initialRevision.workspaceId,
          publicationId: publication.id,
          mutationToken,
        });
        if (cancelled) {
          return;
        }
        setMutationToken(result.mutationToken);
        if (
          typeof result.body === "object" &&
          result.body !== null &&
          "publication" in result.body &&
          typeof result.body.publication === "object" &&
          result.body.publication !== null &&
          !cancelled
        ) {
          setPublication(result.body.publication as PublicationRecord);
        }
      } catch {
        if (!cancelled) {
          setMessage(
            "The latest publish state could not be confirmed. The operation remains recorded; retry status shortly.",
          );
        }
      } finally {
        if (!cancelled) {
          setPublicationPollAttempt((attempt) => attempt + 1);
        }
      }
    }, contentPublicationPollDelay(publicationPollAttempt));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    initialRevision.workspaceId,
    mutationToken,
    publication,
    publicationPollAttempt,
  ]);

  useEffect(() => {
    if (
      !persistence.coordinated ||
      !persistence.ready ||
      staleRecovery === undefined ||
      recoveryApplied.current
    ) {
      return;
    }
    recoveryApplied.current = true;
    let recoveryStorage: Storage;
    try {
      recoveryStorage = window.localStorage;
    } catch {
      setRecoverySourcesReady(true);
      setMessage(
        "Browser recovery storage is unavailable. The fresh workspace remains usable; return to the preserved old workspace to copy unsaved edits.",
      );
      return;
    }
    const destinationValues = new Map([
      // Each field, registered-section text included, and each translation
      // under its language and path.
      ...recoveryFieldValues(state.workingDefinition),
      // Every page offers its own structure under its own slot id, so a
      // stored record is compared with the page it was made on.
      ...state.workingDefinition.pages.map(
        (page) =>
          [pageCompositionSlotId(page), recoveryCompositionIdentity(page)] as const,
      ),
    ]);
    let recovery = recoverStaleEdits(
      recoveryStorage,
      staleRecovery.id,
      staleRecovery.sourceWorkspaceId,
      destinationValues,
      richTextPaths,
      state.workingDefinition,
    );
    if (!recovery.available) {
      setRecoverySourcesReady(true);
      setMessage(
        "Browser recovery storage is unavailable. The fresh workspace remains usable; return to the preserved old workspace to copy unsaved edits.",
      );
      return;
    }
    if (initialStale) {
      recoveryPending.current = mergeRecoverySources(
        recoveryPending.current,
        [...recovery.recovered, ...recovery.conflicts],
      );
      setRecoverySourcesReady(true);
      return;
    }
    const projectedRecovery = planStructuralFirstRecovery(
      state.workingDefinition,
      recovery.recovered,
    );
    if (projectedRecovery.projected) {
      recovery = recoverStaleEdits(
        recoveryStorage,
        staleRecovery.id,
        staleRecovery.sourceWorkspaceId,
        projectedRecovery.destinationValues,
        richTextPaths,
        state.workingDefinition,
      );
      if (!recovery.available) {
        setRecoverySourcesReady(true);
        setMessage(
          "Browser recovery storage is unavailable. The fresh workspace remains usable; return to the preserved old workspace to copy unsaved edits.",
        );
        return;
      }
    }
    const applied: StaleRecoveryEdit[] = [];
    const nextConflicts = [...recovery.conflicts];
    const { orderedEdits: orderedRecovered } =
      planStructuralFirstRecovery(
        state.workingDefinition,
        recovery.recovered,
      );
    let recoveryDefinition = state.workingDefinition;
    let basisTakenOut = false;
    const blankStale: BlankRecoveredText[] = [];
    const notOfferedStale: StaleRecoveryEdit[] = [];
    for (const orderedEdit of orderedRecovered) {
      // The same field checks as the save (#391).
      const edit = withFieldCheckedBasis(recoveryDefinition, orderedEdit);
      if (edit !== orderedEdit) basisTakenOut = true;
      if (isPageCompositionSlotId(edit.path)) {
        const result = resolveStructuralRecovery(
          recoveryDefinition,
          edit,
          destinationValues.get(edit.path) ?? null,
        );
        if (result.ok) {
          applied.push(edit);
          recoveryDefinition = result.definition;
          dispatch({
            type: "compose",
            definition: result.definition,
            refreshProjection: true,
          });
        } else {
          nextConflicts.push(result.conflict);
        }
      } else {
        const outcome = applyRecoveredFieldEdit(recoveryDefinition, edit);
        if (outcome.kind === "applied") {
          applied.push(edit);
          recoveryDefinition = outcome.definition;
          dispatchRecoveredEdit(edit, outcome.definition);
        } else if (outcome.kind === "blank") {
          // Not a conflict: nobody changed it elsewhere (#516).
          blankStale.push(outcome.blank);
        } else if (outcome.kind === "notOffered") {
          notOfferedStale.push(edit);
        } else {
          nextConflicts.push({
            ...edit,
            currentValue:
              destinationValues.get(recoveryEditKey(edit)) ?? null,
            reason: "changed",
          });
        }
      }
    }
    recoveryPending.current = mergeRecoverySources(
      recoveryPending.current,
      [...applied, ...nextConflicts],
    );
    setAsideBlankRecoveredTexts(blankStale);
    setRecoveryConflicts((current) =>
      addRecoveryConflicts(current, nextConflicts),
    );
    // The message is set before the blank texts leave the record. If the
    // record cannot be written, the storage message below replaces it
    // (#516).
    const blankNote =
      recoveredBlankTextsNote(
        blankStale,
        state.workingDefinition.site.languages.default,
      ) + notOfferedNote(notOfferedStale);
    if (nextConflicts.length > 0) {
      setMessage(
        `Some unsaved edits overlap newer values or changed field paths. Choose how to resolve each one.${blankNote}`,
      );
    } else if (applied.length > 0) {
      setMessage(
        `Unsaved edits were recovered in this fresh workspace.${recoveredLanguagesNote(applied)}${translationsToCheckNote(basisTakenOut)} Review and save them when ready.${blankNote}`,
      );
    } else if (blankNote !== "") {
      setMessage(blankNote.trim());
    }
    const setAside = [
      ...blankStale.map(({ edit }) => edit),
      ...notOfferedStale,
    ];
    if (setAside.length > 0) {
      // The stale workspace's browser recovery record loses the blank texts
      // and the choices the site no longer offers now: the record sync
      // below does not run again when nothing else changes (#516, #576).
      const left = removeStaleRecoveryEdits(
        recoveryStorage,
        staleRecovery.id,
        staleRecovery.sourceWorkspaceId,
        recoveryPending.current,
        setAside,
      );
      if (left === null) {
        setMessage(
          "Browser recovery storage could not be updated. Keep this tab open and copy your edits before reloading.",
        );
      } else {
        recoveryPending.current = left;
        if (left.length === 0) {
          activeRecovery.current = undefined;
          window.history.replaceState(null, "", editorUrl);
        }
      }
    }
    setRecoverySourcesReady(true);
  }, [
    initialStale,
    persistence.coordinated,
    persistence.ready,
    staleRecovery,
    state.workingDefinition,
  ]);

  useEffect(() => {
    if (
      !persistence.coordinated ||
      staleRecovery === undefined ||
      initialStale ||
      !recoveryApplied.current ||
      activeRecovery.current === undefined
    ) {
      return;
    }
    if (!recoverySyncReady.current) {
      recoverySyncReady.current = true;
      return;
    }
    const pending = mergeStaleRecoveryEdits(
      recoveryPending.current,
      recoverableEdits,
      new Set(recoveryConflicts.map((conflict) => recoveryEditKey(conflict))),
    );
    try {
      if (
        !synchronizeStaleEdits(
          window.localStorage,
          staleRecovery.id,
          staleRecovery.sourceWorkspaceId,
          pending,
        )
      ) {
        setMessage(
          "Browser recovery storage could not be updated. Keep this tab open and copy your edits before reloading.",
        );
        return;
      }
      recoveryPending.current = pending;
      if (pending.length === 0) {
        activeRecovery.current = undefined;
        window.history.replaceState(null, "", editorUrl);
      }
    } catch {
      setMessage(
        "Browser recovery storage could not be updated. Keep this tab open and copy your edits before reloading.",
      );
    }
  }, [
    editorUrl,
    recoverableEdits,
    initialStale,
    persistence.coordinated,
    persistedFields,
    recoveryConflicts,
    staleRecovery,
  ]);

  /**
   * Ends a save the route refused as a conflict or as stale. Both lock the
   * editor. Typing not sent yet in the canvas text with the caret goes into
   * the draft first, as leaving the text puts it there, and then the refusal
   * locks the editor, in the same step (#462).
   */
  function lockAfterRefusal(refusal: {
    baseRevision: number | undefined;
    conflict: "conflict" | "stale";
    acknowledgedRevision?: number | undefined;
  }): void {
    canvasTyping.current?.();
    dispatch({ type: "failed", ...refusal, errors: {} });
  }

  function startSave(): boolean {
    if (
      hasInvalidRichText ||
      saveInFlight.current ||
      state.status === "saving" ||
      !persistence.coordinated ||
      !persistence.ready ||
      contentEditorStatusLocked(state.status)
    ) {
      return false;
    }
    void save();
    return true;
  }

  async function save() {
    if (saveInFlight.current) {
      return;
    }
    saveInFlight.current = true;
    dispatch({ type: "saving" });
    const draftAtStart = state.workingDefinition;
    // An attempt that already exists is sent again, not rebuilt from the
    // working draft. It may be older than this page: a reload restores it
    // from browser recovery storage.
    const resending = persistence.attempt !== null;
    const { attempt, stored } = persistence.beginAttempt(
      JSON.stringify({
        workspaceId: initialRevision.workspaceId,
        schemaVersion: state.persistedDefinition.schemaVersion,
        baseRevision: state.persistedRevision,
        edits: [...edits, ...translationSave.edits],
        ...(compositions.length === 0 ? {} : { compositions }),
        ...(translationSave.cleared.length === 0
          ? {}
          : { clearedTranslations: translationSave.cleared }),
      }),
    );
    // Named before anything renders, so an edit made while the save runs is
    // stored as a newer edit beside this attempt (#335).
    if (!resending) {
      rememberAttemptDraft({
        idempotencyKey: attempt.idempotencyKey,
        definition: draftAtStart,
      });
    }
    // The revision this save was built on: the attempt's own base. A
    // restored attempt can be older than the revision the editor has. An
    // answer to a save from an older revision than the latest one is late,
    // also when the editor took the newer revision before it sent the save.
    const sentFrom = attemptBaseRevision(attempt) ?? state.persistedRevision;
    const failureIsLate = () =>
      !saveAnswerIsCurrent(latestPersistedRevision.current.current, { sentFrom });
    /**
     * A late answer (#456) changes no revision, no draft, no conflict and no
     * error, and shows no message. It only ends "saving"; if that makes the
     * status "saved", a message that needs the Owner ends. Its attempt is
     * dropped, so the next save is built again on the newer revision and
     * this one is not sent again. No newer attempt can exist yet: a save
     * starts only after this one ends.
     */
    const endLateSave = () => {
      persistence.discardAttempt();
      dispatch({ type: "lateAnswer" });
    };
    // The request leaves after browser recovery storage holds the attempt.
    await stored;
    // The draft this attempt was built from. Edits made while the save runs
    // are compared with it when the attempt ends. It is unknown (null) for an
    // attempt restored after a reload: this page never held that draft.
    const sent =
      attemptDraft.current?.idempotencyKey === attempt.idempotencyKey
        ? attemptDraft.current.definition
        : null;
    try {
      const result = await sendContentRevisionAttempt({
        attempt,
        mutationToken,
      });
      const { response, body } = result;
      setMutationToken(result.mutationToken);
      if (response.ok) {
        const answered = (body as Partial<SaveResponse> | null)?.revision;
        if (
          typeof answered === "number" &&
          !saveAnswerIsCurrent(latestPersistedRevision.current.current, {
            revision: answered,
          })
        ) {
          // A success for an older revision than the latest one is late. It
          // does not touch browser recovery storage, the message or the
          // revision head.
          endLateSave();
          return;
        }
      } else if (failureIsLate()) {
        endLateSave();
        return;
      }
      if (
        response.status === 422 &&
        typeof body === "object" &&
        body !== null &&
        "fields" in body &&
        typeof body.fields === "object" &&
        body.fields !== null
      ) {
        persistence.discardAttempt();
        dispatch({
          type: "failed",
          baseRevision: sentFrom,
          errors: body.fields as Record<string, string>,
        });
        setOwnerMessage(
          saveRefusalMessage(
            body.fields as Record<string, string>,
            draftAtStart,
            installedPageComponentRegistry,
            // The compositions this save sent, from the JSON of its body.
            JSON.parse(attempt.body).compositions,
          ),
        );
        return;
      }
      if (
        response.status === 409 &&
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        body.error === "revision_conflict"
      ) {
        persistence.discardAttempt();
        lockAfterRefusal({ baseRevision: sentFrom, conflict: "conflict" });
        setOwnerMessage(
          "This draft changed somewhere else — maybe in another tab. Reload the latest before continuing.",
        );
        return;
      }
      if (
        response.status === 409 &&
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        body.error === "revision_stale"
      ) {
        const acknowledgedRevision =
          "acknowledgedRevision" in body &&
          Number.isSafeInteger(body.acknowledgedRevision) &&
          (body.acknowledgedRevision as number) >= 0
            ? (body.acknowledgedRevision as number)
            : undefined;
        persistence.discardAttempt();
        if (acknowledgedRevision !== undefined) {
          takeLatestRevision(latestPersistedRevision.current, acknowledgedRevision);
        }
        lockAfterRefusal({
          baseRevision: sentFrom,
          conflict: "stale",
          acknowledgedRevision,
        });
        onContentStale();
        setOwnerMessage(
          acknowledgedRevision === undefined
            ? "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved."
            : `Revision ${acknowledgedRevision} was saved, but the current deployment cannot render it. Start a fresh workspace to recover those edits; the saved revision remains preserved.`,
        );
        return;
      }
      if (
        response.status === 409 &&
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        body.error === "idempotency_key_conflict"
      ) {
        // The server holds a receipt for this attempt, but for a different
        // request than the one being sent now. That happens when the editor is
        // updated while a tab is open. The receipt is not this request's to
        // replay, so the attempt is dropped and the next Save asks afresh.
        // Keeping it would re-send the same refused request for ever.
        persistence.discardAttempt();
        dispatch({ type: "failed", baseRevision: sentFrom, errors: {} });
        setOwnerMessage("The save did not finish. Press Save to try again.");
        return;
      }
      if (!response.ok) {
        throw new Error("content_revision_save_failed");
      }
      const saved = body as SaveResponse;
      if (saved.revision === latestPersistedRevision.current.current) {
        // An answer for the revision the editor already has: the editor took
        // this save's own revision before the answer came. It only ends
        // "saving", and browser recovery storage takes the acknowledgement
        // as for any answer (#456). A failed acknowledgement is shown as for
        // any answer. The "saved" status ends a message that needs the
        // Owner, as for any save. Nothing else on the page changes.
        const acknowledged = persistence
          .acknowledge(
            attempt.idempotencyKey,
            saved.revision,
            definitionsAreEqual(latestWorkingDefinition.current, sent ?? saved.definition)
              ? []
              : draftRecoveryEdits(saved.definition, latestWorkingDefinition.current),
          )
          .then(
            () => true,
            () => false,
          );
        dispatch({
          type: "saved",
          definition: saved.definition,
          revision: saved.revision,
          sent,
        });
        if (!(await acknowledged)) {
          setMessage(
            "Saved, but this browser could not clear its local recovery copy.",
          );
        }
        return;
      }
      // The edits still to save after this one: the working draft against
      // the stored revision, as the "saved" step below works them out. One
      // write replaces the record with them, before that step renders, so
      // there is no moment with no record while they wait (#335).
      const workingNow = latestWorkingDefinition.current;
      const outboxCleared = persistence
        .acknowledge(
          attempt.idempotencyKey,
          saved.revision,
          definitionsAreEqual(workingNow, sent ?? saved.definition)
            ? []
            : draftRecoveryEdits(saved.definition, workingNow),
        )
        .then(
          () => true,
          () => false,
        );
      if (staleRecovery !== undefined) {
        try {
          const recoveryStorage = window.localStorage;
          if (recoveryConflicts.length === 0) {
            recoveryPending.current = [];
            activeRecovery.current = undefined;
            clearStaleEdits(
              recoveryStorage,
              staleRecovery.id,
              staleRecovery.sourceWorkspaceId,
            );
            window.history.replaceState(null, "", editorUrl);
          } else {
            const unresolved = recoveryConflicts.map(
              ({ currentValue: _currentValue, reason: _reason, ...edit }) =>
                edit,
            );
            recoveryPending.current = unresolved;
            preserveStaleEdits(
              recoveryStorage,
              staleRecovery.id,
              staleRecovery.sourceWorkspaceId,
              unresolved,
            );
          }
        } catch {
          window.history.replaceState(null, "", editorUrl);
        }
      }
      takeLatestRevision(latestPersistedRevision.current, saved.revision);
      dispatch({
        type: "saved",
        definition: saved.definition,
        revision: saved.revision,
        sent,
      });
      setApprovalId(null);
      setPublication((current) =>
        current !== null && publicationIsActive(current) ? current : null,
      );
      setPreviewedRevision(null);
      pendingApprovalAttempt.current = null;
      pendingPublicationAttempt.current = null;
      pendingDeploymentRetryAttempt.current = null;
      onRevisionSaved(saved, saved.previewUrl);
      // The message is cleared in the same step as the saved status. The
      // write to browser recovery storage ends later, and only a failed write
      // shows a message then.
      setMessage("");
      if (!(await outboxCleared)) {
        setMessage(
          "Saved, but this browser could not clear its local recovery copy.",
        );
      }
    } catch {
      if (failureIsLate()) {
        endLateSave();
        return;
      }
      dispatch({ type: "failed", baseRevision: sentFrom, errors: {} });
      setOwnerMessage(
        "The save did not finish. Press Save to try again — the same change is sent, so nothing is duplicated.",
      );
    }
  }

  async function openPreview() {
    if (hasInvalidRichText) {
      return;
    }
    const popup = window.open("", "_blank");
    if (popup !== null) popup.opener = null;
    setOpeningPreview(true);
    try {
      const result = await sendContentRevisionAttempt({
        attempt: {
          body: JSON.stringify({
            operation: "open_preview",
            workspaceId: initialRevision.workspaceId,
            revision: state.persistedRevision,
          }),
          idempotencyKey: crypto.randomUUID(),
        },
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      if (
        !result.response.ok ||
        typeof result.body !== "object" ||
        result.body === null ||
        !("previewUrl" in result.body) ||
        typeof result.body.previewUrl !== "string"
      ) {
        throw new Error("preview_access_grant_failed");
      }
      setPreviewedRevision(state.persistedRevision);
      if (popup === null) {
        window.open(result.body.previewUrl, "_blank", "noopener,noreferrer");
      } else {
        popup.location.href = result.body.previewUrl;
      }
    } catch {
      popup?.close();
      setMessage("The preview could not be opened. Try again.");
    } finally {
      setOpeningPreview(false);
    }
  }

  const autosave = contentEditorAutosaveInput({
    status: state.status,
    baseRevision:
      (persistence.attempt === null
        ? undefined
        : attemptBaseRevision(persistence.attempt)) ?? state.persistedRevision,
    edits: recoverableEdits,
    // A kept attempt is sent again even with nothing else to save: an undo
    // made while it ran can leave no pending edits, and the server may
    // still hold the attempt (#326).
    attemptKept: persistence.attempt !== null,
    canSave:
      !hasInvalidRichText &&
      persistence.coordinated &&
      persistence.ready &&
      recoveryConflicts.length === 0,
  });
  useContentEditorAutosave({
    enabled: autosave.enabled,
    fingerprint: autosave.fingerprint,
    onSave: startSave,
  });

  /**
   * Whether the draft will take an edit at all. A running publication,
   * storage that is not coordinated or not ready, and a conflict or stale
   * status refuse it. A running save does not: an edit made while it runs
   * stays on screen and in memory, and is handled when the save ends (#326).
   */
  function editsAreAccepted(): boolean {
    return !(
      publicationBusy ||
      !persistence.coordinated ||
      !persistence.ready ||
      contentEditorStatusLocked(state.status)
    );
  }

  /**
   * What every edit invalidates. An approval and a preview both name one exact
   * revision, so changing the draft ends them, and any save attempt already
   * queued is for content that no longer exists.
   */
  function discardEvidenceForChangedDraft(): void {
    // A running save attempt is not ended: it has been sent, and ending it
    // here would send the next save under a new key (#326).
    if (!saveInFlight.current) {
      persistence.discardAttempt();
    }
    setApprovalId(null);
    setPreviewedRevision(null);
    pendingApprovalAttempt.current = null;
    pendingPublicationAttempt.current = null;
  }

  /**
   * Sends one field edit to the draft. Returns the new draft, or `null` when
   * the edit is refused. The new draft is the one the reducer stores: the
   * reducer's edit step calls the same `updateEditableSiteField` with the
   * same arguments.
   *
   * `drawInPlace` is for an edit the owner types in the page field list
   * beside the canvas: the canvas takes the new draft in place, so the field
   * keeps the caret (#490). Other edits, such as recovery and "Use my
   * value", build the canvas again.
   */
  function edit(
    edit: SiteDefinitionEdit,
    drawInPlace = false,
  ): SiteDefinition | null {
    if (!editsAreAccepted()) {
      return null;
    }
    // The same check the reducer makes. With the registry, "Use my value"
    // can put back the text of a registered section (#343).
    const edited = updateEditableSiteField(
      state.workingDefinition,
      edit,
      installedPageComponentRegistry,
    );
    if (edited === null) {
      return null;
    }
    discardEvidenceForChangedDraft();
    dispatch({ type: "edit", ...edit, ...(drawInPlace ? { drawInPlace } : {}) });
    return edited;
  }

  /**
   * An edit from the field list. In another language, a text field writes
   * its translation; a shared field, such as a link, writes the field for
   * every language (spec #291 section 4.6).
   *
   * Returns the text the draft stores for the field, as the field list
   * shows it. A field's write step can store a tidied copy of the text sent
   * (#441). The text is read from the new draft the same way the field list
   * reads it (`viewFields`).
   *
   * When the draft refuses the edit, it returns the sentence that says why
   * (#485), or no sentence when the editor is locked: the fields are then
   * disabled, and the editor already says why.
   */
  function editInView(fieldEdit: SiteDefinitionEdit): PageFieldEditResult {
    const sent =
      inDefaultLanguage || !translatablePaths.has(fieldEdit.path)
        ? fieldEdit
        : { ...fieldEdit, language };
    // The Owner changes the field, so the message about a blank recovered
    // text goes (#516).
    const sentKey = recoveryEditKey(sent);
    if (blankRecoveredTexts.has(sentKey)) {
      setBlankRecoveredTexts((current) => {
        const next = new Map(current);
        next.delete(sentKey);
        return next;
      });
    }
    const edited = edit(sent, true);
    if (edited === null) {
      return {
        refused: editsAreAccepted()
          ? siteFieldEditRefusal(
              state.workingDefinition,
              sent,
              installedPageComponentRegistry,
            )
          : null,
      };
    }
    const view = editorLanguageView(
      edited,
      language,
      installedPageComponentRegistry,
    ).definition;
    const stored = listEditableSiteFields(view).find(
      (field) => field.path === fieldEdit.path,
    )?.value;
    return typeof stored === "string" ? { stored } : { refused: null };
  }

  /**
   * "Same in French" (spec #291 section 4.4): store a translation equal to
   * the default-language text. It counts as translated, and it is still
   * marked out of date when the default-language text changes.
   */
  function sameInLanguage(path: string): void {
    if (inDefaultLanguage || !editsAreAccepted()) return;
    const field = listTranslatableSiteFields(
      state.workingDefinition,
      installedPageComponentRegistry,
    ).find((candidate) => candidate.path === path);
    if (field === undefined) return;
    discardEvidenceForChangedDraft();
    dispatch({
      type: "compose",
      definition: setTranslation(
        state.workingDefinition,
        language,
        path,
        field.value,
        installedPageComponentRegistry,
      ),
    });
  }

  /**
   * "Still correct" (spec #291 section 4.3): keep the translation as it is,
   * and store a copy of the current default-language text as its `basis`.
   * This is the same write as "Same in French" and as an edit of the
   * translation, so the save carries it through `translationSaveChanges`.
   */
  function stillCorrect(path: string): void {
    if (inDefaultLanguage || !editsAreAccepted()) return;
    const check = languageView.outOfDate.get(path);
    if (check === undefined) return;
    discardEvidenceForChangedDraft();
    dispatch({
      type: "compose",
      definition: setTranslation(
        state.workingDefinition,
        language,
        path,
        check.value,
        installedPageComponentRegistry,
      ),
    });
  }

  /**
   * "Hide in French" and "Show in French" from the section menu, and "Show
   * in English" on a section another language hides (spec #291 section 4.5).
   * The section stays in the shared layout; only the language list changes.
   */
  function setSectionShown(
    sectionId: string,
    tag: string,
    shown: boolean,
  ): void {
    if (!editsAreAccepted()) return;
    const next = setSectionHiddenIn(
      state.workingDefinition,
      selectedPage.id,
      sectionId,
      tag,
      !shown,
    );
    if (next === state.workingDefinition) return;
    discardEvidenceForChangedDraft();
    dispatch({ type: "compose", definition: next });
  }

  /**
   * Put one recovered edit into the draft. A translation edit can also take a
   * translation out, so it is applied as a whole definition and the canvas
   * draws it again.
   */
  function dispatchRecoveredEdit(
    recovered: StaleRecoveryEdit,
    definition: SiteDefinition,
  ): void {
    if (recovered.language === undefined && recovered.part !== true) {
      dispatch({ type: "edit", ...recovered });
    } else {
      dispatch({ type: "compose", definition, refreshProjection: true });
    }
  }

  /**
   * Several field edits as one step, so choosing a preset look is one change
   * to undo instead of six. It fails the same way a single edit does: if any
   * one value is not registered, nothing changes.
   */
  function editMany(edits: ReadonlyArray<SiteDefinitionEdit>): boolean {
    if (edits.length === 0 || !editsAreAccepted()) {
      return false;
    }
    discardEvidenceForChangedDraft();
    dispatch({ type: "editMany", edits });
    return true;
  }

  function moveEditHistory(direction: "undo" | "redo") {
    if (editorLocked) {
      return;
    }
    discardEvidenceForChangedDraft();
    dispatch({ type: direction });
  }

  /**
   * Records the owner's approval of the previewed revision. The approval is
   * bound server-side to a fingerprint of that exact revision; the owner
   * never sees this step — it runs inside the publish flow.
   */
  async function approveRevision(): Promise<string | null> {
    if (hasInvalidRichText) {
      return null;
    }
    pendingApprovalAttempt.current ??= {
      body: JSON.stringify({
        operation: "approve",
        workspaceId: initialRevision.workspaceId,
        revision: state.persistedRevision,
        previewConfirmed: true,
      }),
      idempotencyKey: crypto.randomUUID(),
      revision: state.persistedRevision,
    };
    const attempt = pendingApprovalAttempt.current;
    setPublicationBusy(true);
    setMessage("");
    try {
      const result = await sendContentPublicationAttempt({
        attempt,
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      const refusal =
        ownerOnlyRefusal(result.body) ?? repeatedSectionIdRefusal(result.body);
      if (refusal !== null) {
        // Only the Owner may publish a change to the site languages (#376).
        pendingApprovalAttempt.current = null;
        setMessage(refusal);
        return null;
      }
      if (
        !result.response.ok ||
        typeof result.body !== "object" ||
        result.body === null ||
        !("approval" in result.body) ||
        typeof result.body.approval !== "object" ||
        result.body.approval === null ||
        !("id" in result.body.approval) ||
        typeof result.body.approval.id !== "string"
      ) {
        throw new Error("content_approval_failed");
      }
      if (latestRevisionHead.current !== attempt.revision) {
        // The draft moved on while this approval was in flight, so the
        // approval is bound to a revision that is no longer the latest one.
        // Say so: without a message, Publish looks like a dead button.
        pendingApprovalAttempt.current = null;
        setMessage(
          "The draft changed while this was getting ready. Preview it again, then publish.",
        );
        return null;
      }
      setApprovalId(result.body.approval.id);
      pendingPublicationAttempt.current = null;
      pendingDeploymentRetryAttempt.current = null;
      setPublication((current) =>
        current !== null && publicationIsActive(current) ? current : null,
      );
      pendingApprovalAttempt.current = null;
      return result.body.approval.id;
    } catch {
      setMessage(
        "The draft changed since you looked at the preview. Open the preview again, then publish.",
      );
      return null;
    } finally {
      setPublicationBusy(false);
    }
  }

  async function publishRevision(approval: string) {
    if (hasInvalidRichText) {
      return;
    }
    pendingPublicationAttempt.current ??= {
      body: JSON.stringify({
        operation: "publish",
        workspaceId: initialRevision.workspaceId,
        approvalId: approval,
      }),
      idempotencyKey: crypto.randomUUID(),
    };
    setPublicationBusy(true);
    setMessage("");
    try {
      const result = await sendContentPublicationAttempt({
        attempt: pendingPublicationAttempt.current,
        mutationToken,
      });
      setMutationToken(result.mutationToken);
      const notBuilt = releaseMarkerRefusal(result.body);
      if (notBuilt !== null) {
        // The check before the claim found no release marker on the live
        // site, so nothing was published (#386). A later publish sends a new
        // request.
        pendingPublicationAttempt.current = null;
        setMessage(notBuilt.message);
        setMessageDetail(notBuilt);
        return;
      }
      if (
        !result.response.ok ||
        typeof result.body !== "object" ||
        result.body === null ||
        !("publication" in result.body) ||
        typeof result.body.publication !== "object" ||
        result.body.publication === null
      ) {
        const reason =
          typeof result.body === "object" &&
          result.body !== null &&
          "error" in result.body &&
          typeof result.body.error === "string"
            ? result.body.error.replaceAll("_", " ")
            : "publish request failed";
        throw new Error(reason);
      }
      const recorded = result.body.publication as PublicationRecord;
      setPublicationPollAttempt(0);
      setPublication(recorded);
      pendingPublicationAttempt.current = null;
      setMessage(publicationLabels[recorded.status]);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `Publishing could not be confirmed: ${error.message}. Check the live site before trying again.`
          : "Publishing could not be confirmed. Check the live site before trying again.",
      );
    } finally {
      setPublicationBusy(false);
    }
  }

  /**
   * The one publish action the owner sees. It records the approval of the
   * previewed revision, then starts the publication with it. Both steps keep
   * their own idempotent attempts, so a retry never duplicates either.
   */
  async function approveAndPublish() {
    const approval = approvalId ?? (await approveRevision());
    if (approval === null) {
      return;
    }
    await publishRevision(approval);
  }

  async function retryDeployment() {
    if (publication === null || !contentPublicationCanRetry(publication)) {
      return;
    }
    pendingDeploymentRetryAttempt.current ??= {
      body: JSON.stringify({
        operation: "retry_deployment",
        workspaceId: initialRevision.workspaceId,
        publicationId: publication.id,
      }),
      idempotencyKey: crypto.randomUUID(),
    };
    setPublicationBusy(true);
    setMessage("");
    try {
      const result = await sendContentPublicationAttempt({
        attempt: pendingDeploymentRetryAttempt.current,
        mutationToken,
      });
      pendingDeploymentRetryAttempt.current = null;
      setMutationToken(result.mutationToken);
      if (
        !result.response.ok ||
        typeof result.body !== "object" ||
        result.body === null ||
        !("publication" in result.body) ||
        typeof result.body.publication !== "object" ||
        result.body.publication === null
      ) {
        throw new Error("deployment_retry_failed");
      }
      const recorded = result.body.publication as PublicationRecord;
      setPublicationPollAttempt(0);
      setPublication(recorded);
      setMessage(
        recorded.status === "failed" && recorded.commitSha === null
          ? "Nothing reached the live site, so retrying is safe."
          : recorded.status === "unknown"
            ? "Still checking what happened to this publish."
            : recorded.commitSha !== null
              ? "Your changes were recorded and the live site is being rebuilt."
              : "The retry is recorded.",
      );
    } catch {
      setMessage(
        "The retry did not finish. Try it again — the same request is sent.",
      );
    } finally {
      setPublicationBusy(false);
    }
  }

  async function recoverEdits(destination: "current" | "fresh") {
    if (
      !persistence.coordinated ||
      !persistence.ready ||
      !recoverySourcesReady
    ) {
      return;
    }
    const forwardedRecovery =
      destination === "fresh"
        ? recoveryToForward(
            state.status === "stale",
            activeRecovery.current,
          )
        : undefined;
    const recoveryId = forwardedRecovery?.id ?? crypto.randomUUID();
    const recoverySourceWorkspaceId =
      forwardedRecovery?.sourceWorkspaceId ?? initialRevision.workspaceId;
    const editsToPreserve = mergeStaleRecoveryEdits(
      recoveryPending.current,
      recoverableEdits,
      new Set(
        initialStale
          ? recoveryPending.current.map((edit) => recoveryEditKey(edit))
          : recoveryConflicts.map((conflict) => recoveryEditKey(conflict)),
      ),
    );
    try {
      if (
        !preserveStaleEdits(
          window.localStorage,
          recoveryId,
          recoverySourceWorkspaceId,
          editsToPreserve,
        )
      ) {
        throw new Error("stale_edit_recovery_unavailable");
      }
      let workspaceId: string = initialRevision.workspaceId;
      if (destination === "fresh") {
        pendingWorkspaceAttempt.current ??= {
          body: JSON.stringify({ operation: "create_workspace" }),
          idempotencyKey: crypto.randomUUID(),
        };
        setCreatingWorkspace(true);
        const result = await sendContentRevisionAttempt({
          attempt: pendingWorkspaceAttempt.current,
          mutationToken,
        });
        setMutationToken(result.mutationToken);
        if (
          !result.response.ok ||
          typeof result.body !== "object" ||
          result.body === null ||
          !("workspaceId" in result.body) ||
          typeof result.body.workspaceId !== "string" ||
          !/^workspace_[a-z0-9_]+$/u.test(result.body.workspaceId)
        ) {
          throw new Error("content_workspace_creation_failed");
        }
        workspaceId = result.body.workspaceId;
      }
      // Stay on the destination, the page and the language the owner is
      // editing in.
      window.location.assign(
        recoveryReloadHref(window.location.pathname, {
          recoveryId,
          sourceWorkspaceId: recoverySourceWorkspaceId,
          workspaceId,
          pageId: selectedPage.id,
          language: addressLanguage,
        }),
      );
    } catch {
      setCreatingWorkspace(false);
      setMessage(
        "The browser could not preserve these edits for recovery. Copy them before reloading or starting a fresh workspace.",
      );
    }
  }

  function resolveRecoveryConflict(
    conflict: StaleRecoveryConflict,
    resolution: "latest" | "mine",
  ) {
    if (!persistence.coordinated || !persistence.ready) {
      return;
    }
    if (resolution === "mine" && conflict.currentValue !== null) {
      if (isPageCompositionSlotId(conflict.path)) {
        const result = applyStructuralRecovery(
          state.workingDefinition,
          conflict,
        );
        if (result.ok) {
          persistence.discardAttempt();
          dispatch({
            type: "compose",
            definition: result.definition,
            refreshProjection: true,
          });
        } else {
          setMessage(
            "That structural recovery no longer fits the current Site Definition. It remains preserved until you keep the latest structure.",
          );
          return;
        }
      } else if (conflict.language !== undefined || conflict.part === true) {
        const recovered = editsAreAccepted()
          ? applyRecoveryEdit(state.workingDefinition, conflict)
          : null;
        if (recovered === null) {
          setMessage(
            "That recovered value no longer fits the current Site Definition. It remains preserved until you keep the latest value.",
          );
          return;
        }
        discardEvidenceForChangedDraft();
        dispatchRecoveredEdit(conflict, recovered);
      } else {
        if (edit(conflict) === null) {
          setMessage(
            "That recovered value no longer fits the current Site Definition. It remains preserved until you keep the latest value.",
          );
          return;
        }
      }
    }
    const conflictKey = recoveryEditKey(conflict);
    const remaining = recoveryConflicts.filter(
      (candidate) => recoveryEditKey(candidate) !== conflictKey,
    );
    // "Keep latest" on a list also ends the values that wait with it (#576).
    recoveryPending.current = recoveryPending.current.filter(
      (candidate) =>
        resolution === "mine" ||
        (recoveryEditKey(candidate) !== conflictKey &&
          !(
            conflict.part === true &&
            candidate.path.startsWith(`${conflict.path}.`)
          )),
    );
    void (recoveryPending.current.length === 0
      ? persistence.clear()
      : persistence.snapshot(recoveryPending.current)
    ).catch(() => {
      setMessage(
        "That choice is active in this tab, but browser recovery storage could not be updated.",
      );
    });
    setRecoveryConflicts(remaining);
    if (staleRecovery !== undefined) {
      try {
        if (recoveryPending.current.length === 0) {
          activeRecovery.current = undefined;
          clearStaleEdits(
            window.localStorage,
            staleRecovery.id,
            staleRecovery.sourceWorkspaceId,
          );
          window.history.replaceState(null, "", editorUrl);
        } else {
          preserveStaleEdits(
            window.localStorage,
            staleRecovery.id,
            staleRecovery.sourceWorkspaceId,
            recoveryPending.current,
          );
        }
      } catch {
        // The in-memory choice remains usable; the durable record stays intact.
      }
    }
    const conflictName =
      conflict.part === true
        ? partName(conflict.path)
        : conflict.language === undefined
          ? conflict.path
          : `${conflict.path} (${languageName(conflict.language)})`;
    setMessage(
      resolution === "mine"
        ? `Your value for ${conflictName} is ready to save.`
        : `The latest value for ${conflictName} was kept.`,
    );
  }

  // One toolbar carries the whole draft workflow — undo/redo, save, preview,
  // publish — and stays in reach while the page below is edited. The order
  // left to right follows the order the work happens.
  const publicationNote =
    state.status === "conflict"
      ? conflictNote(state.errors)
      : state.status !== "saved"
      ? ""
      : publication !== null
        ? publicationLabels[publication.status]
        : approvalId !== null || previewedRevision === state.persistedRevision
          ? "Previewed. Ready to publish."
          : "Saved. Preview your draft, then publish it.";

  // The chip answers one question — is my work safe? — in plain words. The
  // revision number stays available to tests and support as data, and to
  // anyone who opens the help tip, but it is never the chip's own copy.
  const statusChipLabels: Record<typeof state.status, string> = {
    saved: "Saved",
    saving: "Saving…",
    dirty: "Unsaved changes",
    conflict: "Out of date",
    stale: "Out of date",
  };
  const statusChip = (
    <span
      className={`state-label state-${state.status}`}
      data-revision={state.persistedRevision}
    >
      {statusChipLabels[state.status]}
      <HelpTip label="What's a revision number?">
        Revision {state.persistedRevision}. Every save creates a new
        revision, so support can find this exact version of your work.
      </HelpTip>
    </span>
  );

  const historyButtons = (
    <>
      <button
        type="button"
        className="copy-button"
        disabled={state.past.length === 0 || editorLocked}
        onClick={() => moveEditHistory("undo")}
      >
        Undo
      </button>
      <button
        type="button"
        className="copy-button"
        disabled={state.future.length === 0 || editorLocked}
        onClick={() => moveEditHistory("redo")}
      >
        Redo
      </button>
    </>
  );

  // Publishing is one button. The panel behind it holds the two checks the
  // model requires — everything saved, and the exact draft previewed — in
  // plain words, and the publish action itself. The underlying flow is
  // unchanged: approval of the previewed revision, then publication with it.
  const previewChecked = previewedRevision === state.persistedRevision;
  // A retryable publication is not listed here. The only button that reads
  // this is the "Publish now" arm of the ternary in the publish panel, and
  // that arm renders only when the publication is not retryable — the other
  // arm shows "Retry publish" instead. Listing it would always be false.
  const publishBlocked =
    publicationBusy ||
    hasInvalidRichText ||
    edits.length > 0 ||
    hasUnsavedTranslations ||
    state.status !== "saved" ||
    (!previewChecked && approvalId === null) ||
    (publication !== null && publicationIsActive(publication));
  /*
   * What the first publish step says. Three states look unsaved but cannot
   * save on their own, and each one disables both the Save button and
   * autosave, so none of them may say it is waiting:
   *
   *   conflict            another session's revision landed underneath
   *   recoveryConflicts   edits recovered from this browser clash with the draft
   *   hasInvalidRichText  a body has markup the editor will not store
   *
   * No direction words: the notice sits below the toolbar in both layouts and
   * the publish panel opens downward, so "above" was wrong. The resolve
   * buttons are also not always the same pair — a field the draft no longer
   * has offers only "I've copied this value" — so the text does not name them.
   */
  const saveStepText =
    state.status === "saved"
      ? "All changes are saved."
      : state.status === "conflict"
        ? "Someone else changed this draft. Deal with that notice first, then publish."
        : recoveryConflicts.length > 0
          ? "Recovered edits clash with this draft. Settle each one in the notice, then publish."
          : hasInvalidRichText
            ? "Some text cannot be saved yet. Fix the highlighted body, then publish."
            : "Waiting for your latest change to save…";

  const publishMenu = (
    <details className="publish-menu">
      <summary className="button button-primary">Publish</summary>
      <div className="publish-panel">
        <p className="publish-panel-title">Put this draft on the live site</p>
        <PublishingConnectionStatus />
        <ol className="publish-steps">
          <li data-done={state.status === "saved"}>{saveStepText}</li>
          <li data-done={previewChecked}>
            {previewChecked ? (
              "You have looked at the preview."
            ) : (
              <>
                Look at the preview first — it shows exactly what will go
                live.{" "}
                <button
                  type="button"
                  className="copy-button"
                  disabled={
                    hasInvalidRichText ||
                    openingPreview ||
                    previewUrl === undefined
                  }
                  onClick={() => void openPreview()}
                >
                  {openingPreview
                    ? "Opening…"
                    : hasUnsavedChanges
                      ? "Open the last save ↗"
                      : "Open the preview ↗"}
                </button>
              </>
            )}
          </li>
        </ol>
        <TranslationWarning
          needs={translationNeeds}
          pageHref={(pageId, tag) =>
            editorPageHref(
              activeWorkspaceUrl,
              pageId,
              tag === siteLanguages.default ? undefined : tag,
            )
          }
          onOpenPage={(event, href) => {
            // Unsaved edits live only in this tab, so ask first, as opening
            // another page does.
            if (!hasUnsavedEdits) return;
            event.preventDefault();
            setAddressToLeaveFor(href);
          }}
        />
        {publication !== null && contentPublicationCanRetry(publication) ? (
          <button
            type="button"
            className="button button-primary"
            disabled={publicationBusy}
            onClick={() => void retryDeployment()}
          >
            {publicationBusy ? "Retrying…" : "Retry publish"}
          </button>
        ) : (
          <button
            type="button"
            className="button button-primary"
            disabled={publishBlocked}
            onClick={() => void approveAndPublish()}
          >
            {publicationBusy ? "Publishing…" : "Publish now"}
          </button>
        )}
        {publication === null ? null : (
          <p className="publish-panel-state">
            {publicationLabels[publication.status]}
          </p>
        )}
      </div>
    </details>
  );

  // Reload latest, Start a fresh draft and Save: the Menu sheet shows them,
  // and so does the notice on a phone (#550).
  const ownerButtons = (
    <>
      {state.status === "conflict" || state.status === "stale" ? (
        <button
          type="button"
          className="copy-button"
          disabled={
            creatingWorkspace ||
            !persistence.coordinated ||
            !persistence.ready ||
            !recoverySourcesReady
          }
          onClick={() =>
            void recoverEdits(state.status === "stale" ? "fresh" : "current")
          }
        >
          {creatingWorkspace
            ? "Starting…"
            : state.status === "stale"
              ? "Start a fresh draft"
              : "Reload latest"}
        </button>
      ) : null}
      {/* Saving is automatic. The button appears only while there is
        * something unsaved, so a failed autosave always leaves a way to save
        * by hand. */}
      {state.status === "dirty" || state.status === "saving" ? (
        <button
          type="button"
          className="copy-button"
          // editorLocked already covers recoveryConflicts.length > 0.
          disabled={
            (edits.length === 0 &&
              compositions.length === 0 &&
              !hasUnsavedTranslations &&
              persistence.attempt === null) ||
            hasInvalidRichText ||
            state.status === "saving" ||
            editorLocked
          }
          onClick={startSave}
        >
          {state.status === "saving" ? "Saving…" : "Save"}
        </button>
      ) : null}
    </>
  );
  const workflowButtons = (
    <>
      {ownerButtons}
      {state.status === "stale" ? null : (
        <button
          type="button"
          className="copy-button"
          // Preview always opens the last save, never the words being typed
          // right now. The label says which, because a title attribute is
          // invisible on a touch screen. The button is not disabled while
          // unsaved: with a recovery conflict, autosave is off and Save is
          // disabled, so disabling this too would leave no way to look at the
          // draft at all.
          title="Opens the last saved draft in a new tab. This is what visitors would see."
          disabled={
            hasInvalidRichText || openingPreview || previewUrl === undefined
          }
          onClick={() => void openPreview()}
        >
          {openingPreview
            ? "Opening preview…"
            : hasUnsavedChanges
              ? "Preview last save ↗"
              : "Preview ↗"}
        </button>
      )}
      {state.status === "stale" ? null : publishMenu}
    </>
  );

  /** A left-out value's sentence, naming its page and language when not shown. */
  const refusalSentence = (entry: MergeRefusal): string => {
    const left = { text: entry.text, reason: entry.reason };
    const page =
      entry.pageId === undefined || entry.pageId === selectedPage.id
        ? undefined
        : entry.pageName;
    const entryLanguage = entry.language ?? siteLanguages.default;
    const other = entryLanguage === language ? undefined : languageName(entryLanguage);
    if (page !== undefined && other !== undefined) {
      return refusedOnPageInLanguageStatusMessage(entry.label, page, other, left);
    }
    if (page !== undefined) return refusedOnPageStatusMessage(entry.label, page, left);
    if (other !== undefined) return refusedInLanguageStatusMessage(entry.label, other, left);
    return refusedInFieldStatusMessage(entry.label, left);
  };

  // The notice that some Undo or Redo steps were dropped when another tab's
  // save merged (#339). The screen with the canvas and the screen without
  // it both show it.
  const historyNoticeNode =
    state.historyNotice === undefined ? null : (
      <p role="status" aria-live="polite" className="editor-message">
        {state.historyNotice}
      </p>
    );

  // The values that merges left out and that no field on screen shows
  // (#525). Each has its own sentence, in field order. Like the side
  // panel's sentence, they have their own line and announcer, with no
  // timer. "Saved", Undo, Redo and a rebuild do not end them.
  const refusalsOffScreen = (state.refusedByMerge ?? []).filter(
    ({ key }) => !shownRefusals.current.has(key),
  );
  const refusalsNode = refusalsOffScreen.map((entry) => (
    <p key={entry.key} className="editor-message" data-merge-not-saved="">
      {refusalSentence(entry)}
    </p>
  ));

  const staleNote =
    "This draft was made against an older version of the site. Start a fresh workspace to keep editing; these edits stay preserved.";
  // The Owner must act: a save the message says was refused or failed, or a
  // conflict, also one that came with another tab's save and has no message
  // of its own, or a stale draft (#550). Recovered edits that overlap newer
  // values have their own list above the page, with its buttons.
  const ownerMustAct = shownMessage.needsOwner || state.status === "conflict" || state.status === "stale";
  // On a phone the Menu sheet is closed most of the time. So what needs the
  // Owner is also on the screen, with its button: above the page, in the
  // panel sheet, or first in Browse (#550). Its sentence is the message, or
  // with no message, the Menu sheet's sentence for the state. It is not a
  // live region: the status line in the Menu sheet reads each message once.
  const ownerNotice = onPhone && (ownerMustAct || refusalsOffScreen.length > 0) ? (
    <>
      <div className="editor-save-notice-text">
        {ownerMustAct ? <p>{message || (state.status === "stale" ? staleNote : publicationNote)}</p> : null}
        {refusalsOffScreen.map((entry) => <p key={entry.key}>{refusalSentence(entry)}</p>)}
      </div>
      {ownerButtons}
    </>
  ) : null;

  const notesNode =
    publicationNote !== "" ||
    message !== "" ||
    state.historyNotice !== undefined ||
    refusalsOffScreen.length > 0 ||
    state.status === "stale" ? (
      <div className="editor-notes">
        <p role="status" aria-live="polite" className="editor-message">
          {message}
        </p>
        {historyNoticeNode}
        {refusalsNode}
        {technicalDetails}
        {state.status === "stale" ? (
          <p className="editor-message">{staleNote}</p>
        ) : publicationNote !== "" ? (
          <p className="editor-publication-note">{publicationNote}</p>
        ) : null}
      </div>
    ) : null;

  const conflictsNode =
    recoveryConflicts.length > 0 ? (
      <div className="editor-recovery-conflicts" role="alert">
        <p>Resolve these changed field paths manually:</p>
        <ul>
          {recoveryConflicts.map((edit) => {
            // A part shows its values as the Owner knows them (#576).
            const [latest, mine] =
              edit.part === true
                ? recoveredPartValues(
                    edit,
                    recoveredPartPlace(state.workingDefinition, edit.path),
                  )
                : [
                    displayRecoveredText(edit.currentValue),
                    displayEditableValue(edit),
                  ];
            return (
            <li key={recoveryEditKey(edit)}>
              {edit.part === true ? (
                <span>{partName(edit.path)}</span>
              ) : (
                <code>{edit.path}</code>
              )}
              {/* The recovered text may be a translation, so the owner is
                * told which language it is in (#299). */}
              {edit.language === undefined ? null : (
                <span className="editor-conflict-language">
                  {languageName(edit.language)}
                </span>
              )}
              {edit.reason === "changed" ? (
                <>
                  <span>Latest: {latest}</span>
                  <span>Your unsaved value: {mine}</span>
                  <span className="editor-conflict-actions">
                    <button
                      type="button"
                      className="copy-button"
                      disabled={!persistence.coordinated}
                      onClick={() => resolveRecoveryConflict(edit, "latest")}
                    >
                      Keep latest
                    </button>
                    <button
                      type="button"
                      className="copy-button"
                      disabled={!persistence.coordinated}
                      onClick={() => resolveRecoveryConflict(edit, "mine")}
                    >
                      Use my value
                    </button>
                  </span>
                </>
              ) : (
                <>
                  <span>
                    This field no longer exists.
                    {mine === null ? null : " Your unsaved value: "}
                    {mine}
                  </span>
                  <button
                    type="button"
                    className="copy-button"
                    disabled={!persistence.coordinated}
                    onClick={() => resolveRecoveryConflict(edit, "latest")}
                  >
                    {mine === null ? "OK" : "I’ve copied this value"}
                  </button>
                </>
              )}
            </li>
            );
          })}
        </ul>
      </div>
    ) : null;

  /**
   * Opening another page reloads the editor on that page. Edits that are not
   * saved live only in this tab, so an owner with unsaved work is asked first.
   */
  /** Leaves the editor for another address in this workspace. */
  function leaveEditorFor(address: string) {
    window.location.assign(address);
  }

  function openPage(pageId: string) {
    if (pageId === selectedPage.id) return;
    const address = editorPageHref(activeWorkspaceUrl, pageId, addressLanguage);
    if (hasUnsavedEdits) {
      setAddressToLeaveFor(address);
      return;
    }
    leaveEditorFor(address);
  }

  /** Goes back to the list of pages, asking first about unsaved edits. */
  function openPagesList(event: React.MouseEvent) {
    event.preventDefault();
    if (hasUnsavedEdits) {
      setAddressToLeaveFor(activeWorkspaceUrl);
      return;
    }
    leaveEditorFor(activeWorkspaceUrl);
  }

  /**
   * A click in the reading canvas. A link to another page of this site opens
   * that page in the editor; every other link is stopped, because reading mode
   * must not leave the editor.
   */
  function browseNavigation(event: React.MouseEvent) {
    const href = blockedNavigationHref(event);
    if (href === undefined) return;
    // A middle click asks for a new tab. Opening the other page in this tab
    // instead is not what was asked, so the click is only stopped.
    if (event.button !== 0) return;
    const target = editorPageForLinkPath(state.workingDefinition, href);
    if (target !== undefined) openPage(target.id);
  }

  const pageSwitcherNode =
    pages.length === 0 ? null : (
      <div className="editor-page-switcher">
        <span className="editor-page-choose">
          {/* "Editing", not "Page": the screen is already headed Pages, and
            * this says which one of them the owner has open. The label is tied
            * to the control by id, so the name a screen reader reads is that
            * one word and not the chosen page's title as well. */}
          <label htmlFor={pageChooserId}>Editing</label>
          <select
            id={pageChooserId}
            value={selectedPage.id}
            onChange={(event) => openPage(event.target.value)}
          >
            {pages.map((page) => (
              <option key={page.id} value={page.id}>
                {page.title}
              </option>
            ))}
          </select>
        </span>
        <a
          className="editor-page-all"
          href={activeWorkspaceUrl}
          onClick={openPagesList}
        >
          All pages
        </a>
      </div>
    );

  /** Changes the language shown. The draft and the canvas stay as they are. */
  function switchLanguage(tag: string) {
    if (tag === language) return;
    setRequestedLanguage(tag);
    setFocusedText(undefined);
    // The address names the language, so a reload and the return from a
    // preview keep it (spec #291 section 4.1). Nothing reloads.
    window.history.replaceState(
      null,
      "",
      editorPageHref(
        activeWorkspaceUrl,
        selectedPage.id,
        tag === siteLanguages.default ? undefined : tag,
      ),
    );
  }

  /**
   * "Next missing text" and "Next text to check": select the place of the
   * next text in `paths`, scroll it into view and mark it. The caret stays
   * where it is (#350).
   */
  function goToNextText(paths: ReadonlySet<string>) {
    const path = nextMissingTranslation(
      languageView.definition,
      selectedPage.id,
      paths,
      focusedText,
    );
    if (path === undefined) return;
    setEditorMode("edit");
    setMobileControlsOpen(false);
    setFocusedText(path);
    // A new press replaces the mark; there is only ever one.
    highlightIds.current += 1;
    setHighlight({
      id: highlightIds.current,
      fieldPath: path,
      sectionId: sectionIdOfFieldPath(viewPage, path),
      inPageList: shownFields.some((field) => field.path === path),
      selected: false,
    });
  }

  // EN | FR in the top bar. Only a site with more than one language has it.
  const languageSwitchNode = (
    <LanguageSwitch
      languages={siteLanguages.available}
      current={language}
      onSwitch={switchLanguage}
    />
  );

  const editedLanguageName = languageName(language);
  const defaultLanguageName = languageName(siteLanguages.default);
  const focusedTextIsMissing =
    focusedText !== undefined && languageView.missingPaths.has(focusedText);
  const focusedOutOfDate =
    focusedText === undefined ? undefined : languageView.outOfDate.get(focusedText);
  const focusedTranslatedHint =
    focusedText === undefined ? undefined : translatedHint(focusedText);
  const pageCount = [
    missingTexts.length === 0
      ? `Every text on this page is in ${editedLanguageName}.`
      : `${missingTexts.length} ${
          missingTexts.length === 1 ? "text needs" : "texts need"
        } ${editedLanguageName} on this page`,
    ...(outOfDateTexts.length === 0
      ? []
      : [`${outOfDateTexts.length} to check`]),
  ].join(" · ");
  // In another language: how many texts on this page still show the default
  // text or must be checked, and the way to the next one (spec #291 sections
  // 4.2 and 4.3). A post's texts are not on the page, so they are not here.
  const missingTextNode = inDefaultLanguage ? (
    // In the default language the strip shows only while the caret is in a
    // canvas text that has a translation (spec #291 section 4.3).
    focusedTranslatedHint === undefined ? null : (
      <div className="language-strip" role="group" aria-label="Translations">
        <p className="language-strip-count" role="status" aria-live="polite">
          {focusedTranslatedHint}
        </p>
      </div>
    )
  ) : (
    <div
      className="language-strip"
      role="group"
      aria-label={`${editedLanguageName} text`}
    >
      <p className="language-strip-count" role="status" aria-live="polite">
        {pageCount}
      </p>
      {missingTexts.length === 0 ? null : (
        <button
          type="button"
          className="copy-button language-strip-next"
          onClick={() => goToNextText(languageView.missingPaths)}
        >
          Next missing text <span aria-hidden="true">→</span>
        </button>
      )}
      {outOfDateTexts.length === 0 ? null : (
        <button
          type="button"
          className="copy-button language-strip-next"
          onClick={() => goToNextText(outOfDatePaths)}
        >
          Next text to check <span aria-hidden="true">→</span>
        </button>
      )}
      {focusedTextIsMissing ? (
        <button
          type="button"
          className="copy-button"
          disabled={editorLocked}
          title={`Keep the ${defaultLanguageName} text as the ${editedLanguageName} text`}
          onClick={() => sameInLanguage(focusedText!)}
        >
          Same in {editedLanguageName}
        </button>
      ) : null}
      {sharedLayoutNoteShown ? (
        <p className="language-strip-note">
          Layout and photos are shared by{" "}
          {listOfLanguageNames(siteLanguages.available)}.{" "}
          <button
            type="button"
            className="editor-field-same"
            onClick={() => setSharedLayoutNoteShown(false)}
          >
            OK
          </button>
        </p>
      ) : null}
      {focusedOutOfDate === undefined ? null : (
        // The text the caret is in changed in the default language: its old
        // and new text, next to it on the strip (decision 14).
        <div className="language-strip-check">
          <OutOfDateMark
            label={translationCheckLabel(defaultLanguageName, focusedOutOfDate)}
            labelledElsewhere
          />
          <TranslationCheck
            check={focusedOutOfDate}
            defaultLanguage={siteLanguages.default}
            disabled={editorLocked}
            onStillCorrect={() => stillCorrect(focusedText!)}
          />
        </div>
      )}
    </div>
  );

  const pageSwitchPromptNode =
    addressToLeaveFor === null ? null : (
      <div className="editor-page-switch-prompt" role="alert">
        <p>
          You have edits here that are not saved yet. Leaving this page now
          loses them. Save first, or leave and lose them.
        </p>
        <span className="editor-page-switch-actions">
          <button
            type="button"
            className="button"
            onClick={() => setAddressToLeaveFor(null)}
          >
            Stay on this page
          </button>
          <button
            type="button"
            className="button"
            onClick={() => leaveEditorFor(addressToLeaveFor)}
          >
            Leave and lose them
          </button>
        </span>
      </div>
    );

  // The canvas draws the page the owner opened, so every page is edited the
  // same way: its words, its photos, and adding, moving, duplicating and
  // removing its sections.
  const showCanvas = showComposition;

  const editorBodyNode = showDesignDestination ? (
    <DesignDestination
      definition={state.workingDefinition}
      page={selectedPage}
      disabled={editorLocked}
      onEdit={edit}
      onEditMany={editMany}
    />
  ) : (
    // On a phone a closed panel sheet hides the fields, so the status line
    // names their left-out values (#525).
    <MergeRefusalShown.Provider
      value={showCanvas && onPhone && !editorPanelOpen ? null : showRefusal}
    >
    <EditorFieldGroups
      groups={groups}
      collapsed={false}
      workingFields={shownFields}
      errors={errorsInLanguage(state.errors, language, siteLanguages.default)}
      editorLocked={editorLocked}
      edit={editInView}
      updateRichTextValidation={updateRichTextValidation}
      recoveredTextMessage={(path) => {
        const blank = blankRecoveredTexts.get(
          recoveryEditKey(inDefaultLanguage ? { path } : { path, language }),
        );
        return blank === undefined
          ? undefined
          : refusedRichTextAfterLeavingMessage(
              refusedRichText(blank.value, blank.reason),
            );
      }}
      missingPaths={languageView.missingPaths}
      missingLabel={missingLabel}
      sameLabel={`Same in ${editedLanguageName}`}
      onSame={sameInLanguage}
      highlight={highlightControl}
      outOfDate={languageView.outOfDate}
      outOfDateMark={outOfDateMarkLabel}
      defaultLanguage={siteLanguages.default}
      onStillCorrect={stillCorrect}
      translatedHint={translatedHint}
      refusedByMerge={(path) =>
        state.refusedByMerge?.find(
          ({ key }) =>
            key === recoveryEditKey(inDefaultLanguage ? { path } : { path, language }),
        )
      }
    />
    </MergeRefusalShown.Provider>
  );

  const historyPanelNode = showPublicationHistory ? (
    <details className="publication-history-panel">
      <summary>Publishing history</summary>
      <PublicationHistory
        mutationToken={mutationToken}
        onMutationToken={setMutationToken}
        onMessage={setMessage}
        refreshKey={contentPublicationHistoryRefreshKey(publication)}
      />
    </details>
  ) : null;
  const activeWorkspaceQuery = activeWorkspaceUrl.includes("?")
    ? activeWorkspaceUrl.slice(activeWorkspaceUrl.indexOf("?"))
    : "";

  if (!showCanvas) {
    // Design, which edits the whole site and shows no canvas: a toolbar
    // and the fields.
    return (
      <section className="content-editor" aria-label={heading}>
        <div className="editor-toolbar" role="group" aria-label="Draft controls">
          {statusChip}
          <span className="editor-toolbar-actions">
            {historyButtons}
            {workflowButtons}
          </span>
        </div>
        {pageSwitcherNode}
        {pageSwitchPromptNode}
        <FieldAnnouncer text={refusalAnnouncement} />
        {notesNode}
        {conflictsNode}
        {editorBodyNode}
        {historyPanelNode}
      </section>
    );
  }

  // Browsing has no panel, so it can never report one as open. The phone
  // stylesheet hides the Menu button while the panel sheet is up, so a flag
  // left true by an earlier edit would hide the Menu with no sheet on screen
  // to close — the editor with no way back short of a reload.
  const panelSheetOpen = editorPanelOpen && editorMode === "edit";

  // Pages: the editor takes the whole window, the way a visual CMS does. One
  // slim bar carries the workflow; below it the site fills the screen. Browse
  // mode is the site as itself — no highlights, no chrome in the page — and
  // Edit mode brings the canvas, the selection panel, and in-place text.
  return (
    <section
      className="content-editor editor-immersive"
      aria-label={heading}
      data-mobile-controls-open={mobileControlsOpen ? "true" : "false"}
      data-panel-open={panelSheetOpen ? "true" : "false"}
    >
      {/* Phone only: a floating button that opens the controls sheet. On a wide
        * screen it is hidden and the controls below show as a normal top bar. */}
      <button
        type="button"
        className="editor-mobile-menu"
        aria-expanded={mobileControlsOpen}
        onClick={() => setMobileControlsOpen((open) => !open)}
      >
        <span aria-hidden="true">☰</span> Menu
        {/* A save-state dot, distinct from the full status chip in the sheet, so
          * the collapsed button still says at a glance whether work is safe. */}
        <span
          className="editor-mobile-menu-status"
          data-status={state.status}
          data-needs-owner={ownerMustAct ? "" : undefined}
          aria-hidden="true"
        />
      </button>
      {/* Phone only: tapping the dimmed area behind the sheet closes it. */}
      <div
        className="editor-mobile-scrim"
        aria-hidden="true"
        onClick={() => setMobileControlsOpen(false)}
      />
      {/* On a wide screen this is `display: contents`, so the top bar and the
        * notes strip lay out exactly as before. On a phone it becomes the sheet
        * that the floating Menu button slides down. */}
      <div className="editor-controls">
        <header className="editor-topbar">
          <button
            type="button"
            className="editor-mobile-close"
            onClick={() => setMobileControlsOpen(false)}
          >
            <span aria-hidden="true">✕</span> Close
          </button>
          <DashboardBackLink
            href={`/dash${activeWorkspaceQuery}`}
            label="Dashboard"
          />
          <h1 className="topbar-title">{heading}</h1>
          {/* Inside the controls, so on a phone the one Menu sheet carries the
            * way to another page as well. */}
          {pageSwitcherNode}
          {languageSwitchNode}
          <div className="mode-toggle" role="group" aria-label="Editor mode">
            <button
              type="button"
              aria-pressed={editorMode === "browse"}
              onClick={() => {
                setEditorMode("browse");
                setMobileControlsOpen(false);
                // Leaving Edit takes the panel with it; drop the flag with it.
                setEditorPanelOpen(false);
              }}
            >
              Browse
            </button>
            <button
              type="button"
              aria-pressed={editorMode === "edit"}
              onClick={() => {
                setEditorMode("edit");
                setMobileControlsOpen(false);
              }}
            >
              Edit
            </button>
          </div>
          {/* Phone only: the one menu is the only way into the page settings
            * sheet, so it carries the way in. On a wide screen the panel is
            * always docked beside the canvas and this button is hidden. There
            * is nothing to open while browsing. */}
          {editorMode === "edit" ? (
            <button
              type="button"
              className="editor-menu-page-options"
              // The canvas frame is inert while the editor is locked, so
              // the panel's Done and its notice would be out of reach.
              disabled={editorLocked}
              onClick={() => {
                setEditorPanelOpen(true);
                setMobileControlsOpen(false);
              }}
            >
              Page options
            </button>
          ) : null}
          <div className="topbar-grow" />
          {statusChip}
          <div className="editor-toolbar-actions">
            {historyButtons}
            {workflowButtons}
          </div>
        </header>
        {/* Always rendered at a stable height: the note's text changes with
          * the autosave cycle, and mounting it in and out made the canvas jump
          * on every edit. */}
        <FieldAnnouncer text={refusalAnnouncement} />
        <div className="editor-notes editor-notes-immersive">
          <p role="status" aria-live="polite" className="editor-message">
            {message}
          </p>
          {historyNoticeNode}
          {refusalsNode}
          {technicalDetails}
          {state.status === "stale" ? (
            <p className="editor-message">{staleNote}</p>
          ) : (
            <p className="editor-publication-note">{publicationNote}</p>
          )}
        </div>
        {missingTextNode}
      </div>
      {pageSwitchPromptNode}
      {conflictsNode}
      {editorMode === "browse" ? (
        <div
          className="editor-browse"
          onClickCapture={(event) => browseNavigation(event)}
          onAuxClickCapture={(event) => browseNavigation(event)}
        >
          <div className="editor-save-notice">{ownerNotice}</div>
          <SiteRenderer
            definition={languageView.definition}
            page={viewPage}
            editingSurface
          />
        </div>
      ) : (
        <div className="editor-stage">
          <VisualComponentEditor
            // Keyed by projection only: the canvas rebuilds when the
            // definition is changed from outside it (undo, redo, recovery).
            // An edit the owner types in the page field list beside it is
            // drawn in place instead, so that field keeps the caret (#490).
            // Saves advance persistedRevision without touching what the
            // canvas shows, so a save — including the automatic ones — must
            // not remount the editor and destroy the owner's selection
            // mid-edit.
            key={`projection:${selectedPage.id}:${state.projectionVersion}`}
            // The canvas draws the view of the language the owner edits in.
            // A language switch is not in the key: the canvas draws the new
            // text in place and keeps the selection and the scroll position.
            definition={languageView.definition}
            page={viewPage}
            language={language}
            // A copy that "Duplicate" makes in another language takes the
            // default-language texts of the item it copies from here (#506).
            workingDefinition={state.workingDefinition}
            missingPaths={languageView.missingPaths}
            missingLabel={missingLabel}
            outOfDatePaths={outOfDatePaths}
            outOfDateLabel={outOfDateMarkLabel}
            notCheckedPaths={notCheckedPaths}
            notCheckedLabel={notCheckedLabel}
            siteLanguages={siteLanguages}
            onSectionShown={setSectionShown}
            onSectionAdded={(sectionId) => {
              if (!inDefaultLanguage) {
                addedInLanguage.current.set(sectionId, language);
              }
            }}
            onTextFocus={setFocusedText}
            missingTextHighlight={highlightControl}
            // Another tab's merged text is drawn in place, not by a rebuild,
            // so the owner keeps the caret and the selection (#427).
            mergeVersion={state.mergeVersion}
            fieldEditVersion={state.fieldEditVersion}
            conflictPaths={canvasConflictPaths}
            typing={canvasTyping}
            disabled={editorLocked}
            media={{
              csrfToken: mutationToken,
              workspaceId: initialRevision.workspaceId,
              siteImages,
            }}
            onValidationChange={updateVisualRichTextValidation}
            panelOpen={editorPanelOpen}
            onPanelOpenChange={setEditorPanelOpen}
            notice={ownerNotice}
            panelWhenEmpty={
              <>
                {editorBodyNode}
                {historyPanelNode}
              </>
            }
            onChange={(definition) => {
              if (
                publicationBusy ||
                contentEditorStatusLocked(state.status)
              ) {
                return;
              }
              // A change made in another language keeps the shared layout and
              // turns changed text into translations (spec #291 section 4.6).
              let next = applyLanguageViewChange(
                state.workingDefinition,
                language,
                languageView.definition,
                definition,
                installedPageComponentRegistry,
              );
              for (const [sectionId, addedIn] of addedInLanguage.current) {
                const added = findPageById(next, selectedPage.id)?.sections.find(
                  ({ id }) => id === sectionId,
                );
                if (added === undefined) continue;
                addedInLanguage.current.delete(sectionId);
                next = hideOutsideLanguage(next, selectedPage.id, sectionId, addedIn);
              }
              if (
                JSON.stringify(next) ===
                JSON.stringify(state.workingDefinition)
              ) {
                return;
              }
              discardEvidenceForChangedDraft();
              dispatch({ type: "compose", definition: next });
            }}
          />
        </div>
      )}
    </section>
  );
}

function EditorFieldGroups({
  groups,
  collapsed,
  workingFields,
  errors,
  editorLocked,
  edit,
  updateRichTextValidation,
  recoveredTextMessage = () => undefined,
  missingPaths = noMissingPaths,
  missingLabel = "",
  sameLabel = "",
  onSame = () => undefined,
  highlight,
  outOfDate = noOutOfDate,
  outOfDateMark = "",
  defaultLanguage = "",
  onStillCorrect = () => undefined,
  translatedHint = () => undefined,
  refusedByMerge = () => undefined,
}: {
  groups: ReadonlyArray<EditableFieldGroup>;
  collapsed: boolean;
  workingFields: ReadonlyArray<EditableSiteField>;
  errors: Readonly<Record<string, string>>;
  editorLocked: boolean;
  /**
   * Sends one field edit. Returns the text the draft stores for the field,
   * or why the edit is refused.
   */
  edit(edit: SiteDefinitionEdit): PageFieldEditResult;
  updateRichTextValidation(source: string, invalid: boolean): void;
  /**
   * The message on a rich-text field whose recovered text had no visible
   * text, so the draft did not take it (#516), or `undefined`.
   */
  recoveredTextMessage?(path: string): string | undefined;
  /** Fields with no translation in the language shown. */
  missingPaths?: ReadonlySet<string>;
  /** The mark beside such a field, such as "needs French". */
  missingLabel?: string;
  /** The name of the action that keeps the default text, "Same in French". */
  sameLabel?: string;
  onSame?(path: string): void;
  /** The text "Next missing text" marks, if it is in this list. */
  highlight?: MissingTextHighlightControl;
  /**
   * The translations shown whose default-language text changed, keyed by
   * field path (spec #291 section 4.3). Each gets the out-of-date mark, and
   * the mark opens the old and the new default-language text side by side.
   */
  outOfDate?: ReadonlyMap<string, OutOfDateTranslation>;
  /** The out-of-date mark, such as "English changed — check this". */
  outOfDateMark?: string;
  /** The default language's tag, such as `en`, for the old and new texts. */
  defaultLanguage?: string;
  /** "Still correct": keep the translation, and confirm it. */
  onStillCorrect?(path: string): void;
  /**
   * In the default language: the hint on a text that has a translation, such
   * as "French exists for this text. It will be marked for checking."
   */
  translatedHint?(path: string): string | undefined;
  /** The field's value in the language shown that a merge left out (#525). */
  refusedByMerge?(path: string): MergeRefusal | undefined;
}) {
  // The out-of-date fields whose old and new text the owner has opened.
  const { openChecks, toggleCheck } = useOpenTranslationChecks();
  // The rich text each rich-text field shows that the draft refused, by
  // field path (#516). The field says why in its error slot.
  const [richTextRefusals, setRichTextRefusals] = useState<
    ReadonlyMap<string, RichTextRefusal>
  >(() => new Map());
  const setRichTextRefusal = useCallback(
    (path: string, refusal: RichTextRefusal | null) =>
      setRichTextRefusals((current) => {
        if ((current.get(path) ?? null) === refusal) return current;
        const next = new Map(current);
        if (refusal === null) next.delete(path);
        else next.set(path, refusal);
        return next;
      }),
    [],
  );
  const highlightedPath = highlight?.highlight?.fieldPath;
  const { highlighted: hasHighlight, ref: highlightRef } =
    useMissingTextHighlight(highlight, highlightedPath);
  /** The mark of "Next missing text" on one field. */
  const highlightProps = (path: string) =>
    hasHighlight && path === highlightedPath
      ? { ref: highlightRef, "aria-current": "true" as const }
      : {};
  // On a phone each group is a collapsible section, closed by default so the
  // panel is a short list of section names instead of an endless scroll of
  // fields. This holds which groups the owner has opened. On a wide screen the
  // fields are always shown and this is ignored.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Each destination breaks its groups into short cards. Every "Page" field
  // carries a finer `section` (Site settings, Hero, Services…), so that one
  // long list becomes one card per area. Groups with no section (Navigation,
  // Footer, SEO) stay a single card under their own name. Cards keep the
  // destination's group order, then the order the sections first appear.
  const cards = groups.flatMap((group) => {
    const groupFields = workingFields.filter(
      (field) => field.group === group,
    );
    const keysInOrder: string[] = [];
    for (const field of groupFields) {
      const key = field.section ?? group;
      if (!keysInOrder.includes(key)) keysInOrder.push(key);
    }
    return keysInOrder.map((key) => ({
      key,
      fields: groupFields.filter((field) => (field.section ?? group) === key),
    }));
  });
  const fieldGroups = (
      <div className="editor-groups">
        {cards.map((card) => {
          // A group that holds the marked text, or a value a merge left out
          // (#525), shows it, even on a phone.
          const open =
            openGroups.has(card.key) ||
            card.fields.some(
              (field) =>
                field.path === highlightedPath ||
                refusedByMerge(field.path) !== undefined,
            );
          return (
          <fieldset
            key={card.key}
            className="editor-group"
            data-open={open ? "true" : "false"}
          >
            {/* On a phone this header is the tap target that shows or hides the
              * card's fields; on a wide screen it is a plain heading and the
              * fields stay open. A lone card needs no header at all. */}
            {cards.length > 1 ? (
              <button
                type="button"
                className="editor-group-toggle"
                aria-expanded={open}
                onClick={() =>
                  setOpenGroups((current) => {
                    const next = new Set(current);
                    if (next.has(card.key)) next.delete(card.key);
                    else next.add(card.key);
                    return next;
                  })
                }
              >
                <span className="editor-group-name">{card.key}</span>
                <span className="editor-group-chevron" aria-hidden="true" />
              </button>
            ) : null}
            <div className="editor-group-fields">
            {card.fields
              .map((field) => {
                const labelId = `${field.path}-label`;
                // The schema path stays on the element as data-field-path for
                // debugging and tests. It is not shown, because a site owner
                // reads "SEO title", not "page.home.seo.title".
                // In another language, a field with no translation shows the
                // default-language text dimmed, with a mark, and offers to keep
                // that text as the translation (spec #291 sections 4.2, 4.4).
                const missing = missingPaths.has(field.path);
                const check = outOfDate.get(field.path);
                const checkOpen = check !== undefined && openChecks.has(field.path);
                // A field with an out-of-date mark holds buttons: the mark and
                // "Still correct". Buttons inside a <label> take its name from
                // the input, so such a field is a <div> and only its name is
                // a <label>, tied to the input by id (#300).
                // A rich-text field is a group named by its label already.
                const hasCheck =
                  check !== undefined && field.format !== "richText";
                const inputId = `${field.path}-field`;
                const fieldLabel = (
                  <>
                    {hasCheck ? (
                      <label id={labelId} htmlFor={inputId}>
                        {field.label}
                      </label>
                    ) : (
                      <span id={labelId}>{field.label}</span>
                    )}
                    <TranslationFieldMarks
                      path={field.path}
                      check={check}
                      checkOpen={checkOpen}
                      onToggleCheck={() => toggleCheck(field.path)}
                      outOfDateMark={outOfDateMark}
                      missing={missing}
                      missingLabel={missingLabel}
                      sameLabel={sameLabel}
                      disabled={editorLocked}
                      onSame={() => onSame(field.path)}
                    />
                  </>
                );
                // While the mark shows, the control is named by its label
                // alone, and the mark describes it. Otherwise the label
                // element names it, as before.
                const missingNaming = missing
                  ? {
                      "aria-labelledby": labelId,
                    }
                  : {};
                // An optional field needs to say what happens when it is left
                // blank, or the owner cannot tell "empty" from "broken".
                // In the default language, a text with a translation also
                // says that a change marks the translation for checking.
                const hintText = [field.hint, translatedHint(field.path)]
                  .filter((part): part is string => part !== undefined)
                  .join(" ");
                const fieldHint =
                  hintText === "" ? null : (
                    <small
                      className="editor-field-hint"
                      id={`${field.path}-hint`}
                    >
                      {hintText}
                    </small>
                  );
                // The old and the new default-language text, side by side,
                // next to the translation (decision 14). Shown on demand.
                const fieldCheck = (
                  <TranslationFieldCheck
                    path={field.path}
                    check={check}
                    open={checkOpen}
                    defaultLanguage={defaultLanguage}
                    disabled={editorLocked}
                    onStillCorrect={() => onStillCorrect(field.path)}
                  />
                );
                // A hint a screen reader never reaches is not a hint. Name it
                // ahead of the error so the control reads out what the field
                // is for before what is wrong with it.
                const fieldDescribedBy = [
                  ...translationMarkIds(field.path, missing, check !== undefined),
                  ...(hintText === "" ? [] : [`${field.path}-hint`]),
                  `${field.path}-error`,
                ].join(" ");
                if (field.format === "richText") {
                  // The field's own message about a refused text is newer
                  // than a message from a save, so it shows in its place
                  // (#485, #516).
                  const refusal = richTextRefusals.get(field.path);
                  const ownMessage =
                    refusal === undefined
                      ? recoveredTextMessage(field.path)
                      : refusal.state === "typing"
                        ? refusedWhileTypingMessage(refusal.reason)
                        : refusedRichTextAfterLeavingMessage(
                            refusedRichText(refusal.value, refusal.reason),
                          );
                  const errorText = ownMessage ?? errors[field.path] ?? "";
                  return (
                    <div
                      className={[
                        "editor-field",
                        missing ? "editor-field-missing" : "",
                        highlightedPath === field.path ? "editor-field-highlight" : "",
                      ]
                        .filter((name) => name !== "")
                        .join(" ")}
                      key={field.path}
                      {...highlightProps(field.path)}
                      data-field-path={field.path}
                      role="group"
                      aria-labelledby={labelId}
                    >
                      {fieldLabel}
                      {fieldHint}
                      {fieldCheck}
                      <FieldAnnouncer text={ownMessage ?? ""} />
                      <RichTextEditor
                        id={`${field.path}-editor`}
                        disabled={editorLocked}
                        value={field.value}
                        invalid={errorText !== ""}
                        describedBy={fieldDescribedBy}
                        labelledBy={labelId}
                        onChange={(value) =>
                          edit({
                            path: field.path,
                            format: "richText",
                            value,
                          })
                        }
                        onValidationChange={(invalid) =>
                          updateRichTextValidation(field.path, invalid)
                        }
                        onRefusalChange={(next) =>
                          setRichTextRefusal(field.path, next)
                        }
                      />
                      <small id={`${field.path}-error`}>{errorText}</small>
                    </div>
                  );
                }
                const FieldWrapper = hasCheck ? "div" : "label";
                const editText = (value: string) =>
                  edit({
                    path: field.path,
                    format: "plainText",
                    value,
                  });
                // `shownValue` is the text the field shows. A text field
                // shows the text that `PageFieldChangedElsewhere` gives it,
                // so another tab's save does not change it under the caret
                // (#441). `ownMessage` is the field's own message about a
                // text the draft refused (#485). It is newer than a message
                // from a save or a conflict, so it shows in its place.
                const renderField = (
                  shownValue: string,
                  onTextChange: (value: string) => void,
                  ownMessage?: string,
                ) => {
                  const errorText = ownMessage ?? errors[field.path] ?? "";
                  return (
                    <FieldWrapper
                      key={field.path}
                      {...highlightProps(field.path)}
                      data-field-path={field.path}
                      className={
                        [
                          hasCheck ? "editor-field" : "",
                          missing ? "editor-field-missing" : "",
                          highlightedPath === field.path
                            ? "editor-field-highlight"
                            : "",
                        ]
                          .filter((name) => name !== "")
                          .join(" ") || undefined
                      }
                    >
                      {fieldLabel}
                      {fieldHint}
                      {fieldCheck}
                      {field.siteHrefTargets !== undefined ? (
                        <SiteHrefField
                          id={`${field.path}-field`}
                          value={shownValue}
                          targets={field.siteHrefTargets}
                          disabled={editorLocked}
                          invalid={errorText !== ""}
                          describedBy={fieldDescribedBy}
                          onChange={onTextChange}
                        />
                      ) : field.values !== undefined ? (
                        <select
                          id={inputId}
                          {...missingNaming}
                          disabled={editorLocked}
                          value={field.value}
                          aria-invalid={errorText !== ""}
                          aria-describedby={fieldDescribedBy}
                          onChange={(event) =>
                            edit({
                              path: field.path,
                              format: "plainText",
                              value: event.target.value,
                            })
                          }
                        >
                          {field.values.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                      ) : field.multiline ? (
                        <textarea
                          id={inputId}
                          rows={3}
                          {...missingNaming}
                          className="editor-field-textarea"
                          disabled={editorLocked}
                          value={shownValue}
                          aria-invalid={errorText !== ""}
                          aria-describedby={fieldDescribedBy}
                          onChange={(event) =>
                            onTextChange(event.target.value)
                          }
                        />
                      ) : (
                        <input
                          id={inputId}
                          {...missingNaming}
                          disabled={editorLocked}
                          value={shownValue}
                          aria-invalid={errorText !== ""}
                          aria-describedby={fieldDescribedBy}
                          onChange={(event) =>
                            onTextChange(event.target.value)
                          }
                        />
                      )}
                      <small id={`${field.path}-error`}>{errorText}</small>
                    </FieldWrapper>
                  );
                };
                // A choice from a list is not text: it shows the draft's
                // value at once.
                if (
                  field.siteHrefTargets === undefined &&
                  field.values !== undefined
                ) {
                  return renderField(field.value, editText);
                }
                return (
                  <PageFieldChangedElsewhere
                    key={field.path}
                    value={field.value}
                    locked={editorLocked}
                    onChange={editText}
                    refusedByMerge={refusedByMerge(field.path)}
                    // A link quotes an email address as the owner typed it,
                    // without "mailto:" (#525).
                    {...(field.siteHrefTargets === undefined
                      ? {}
                      : { quote: emailAddressAsTyped })}
                  >
                    {(text) => renderField(text.value, text.onChange, text.message)}
                  </PageFieldChangedElsewhere>
                );
              })}
            </div>
          </fieldset>
          );
        })}
      </div>
  );
  if (!collapsed) {
    return fieldGroups;
  }
  return (
    <details className="page-settings">
      <summary>Page details — name, navigation, footer and SEO</summary>
      {fieldGroups}
    </details>
  );
}

const noMissingPaths: ReadonlySet<string> = new Set();
const noOutOfDate: ReadonlyMap<string, OutOfDateTranslation> = new Map();

/** The session storage key that says the shared-layout note was said. */
const sharedLayoutNoteKey = "foundry-cms:editor:shared-layout-note";

function displayEditableValue(edit: SiteDefinitionEdit): string {
  return edit.format === "richText"
    ? edit.value === noTranslation
      ? displayRecoveredText(edit.value)
      : "Rich-text content"
    : displayRecoveredText(edit.value);
}

/**
 * The latest value and the Owner's value of a recovered part, as the Owner
 * knows them (#576): a small picture, an option's label, an address, or
 * the names of a list's items. When the two lists read the same, each item
 * also shows its place in the list both started from.
 */
function recoveredPartValues(
  edit: StaleRecoveryEdit,
  place: ReturnType<typeof recoveredPartPlace>,
): [ReactNode, ReactNode] {
  if (place?.field === undefined) return [null, goneValue(edit.value)];
  const field = place.field;
  if (field?.control === "array") {
    const idOf = (item: unknown) => (item as { id?: unknown } | null)?.id;
    const base = parsedList(edit.baseValue).map(idOf);
    const names = (items: unknown[], numbered: boolean) =>
      items
        .map((item) => {
          const at = base.indexOf(idOf(item));
          const name = listItemName(item) ?? field.label;
          return numbered && at >= 0 ? `${at + 1}. ${name}` : name;
        })
        .join(", ");
    const [latest, mine] = [parsedList(place.value), parsedList(edit.value)];
    const same = names(latest, false) === names(mine, false);
    return [names(latest, same), names(mine, same)];
  }
  const shown = (value: unknown): ReactNode =>
    field?.control === "image" ? (
      <img
        className="editor-conflict-photo"
        src={String(value)}
        alt={field.label}
      />
    ) : (
      (optionLabel(field, value) ?? String(value ?? ""))
    );
  return [shown(place.value), shown(edit.value)];
}

/**
 * What a row shows of a value whose field is gone, judged by the value's own
 * form (#576): the names of a list's items, a photo, or a web address. A photo
 * is a site path, as the image rule asks (page-component-registry.ts
 * validateSafeImage) and as an uploaded photo is stored (seo.ts
 * publishedMediaPath). No link starts with "/" (site-href.ts). Anything else,
 * such as an option code, a "page:" link or an anchor, shows no value.
 */
function goneValue(value: string): ReactNode {
  const names = parsedList(value).flatMap((item) => listItemName(item) ?? []);
  if (names.length > 0) return names.join(", ");
  if (value.startsWith("/")) {
    return (
      <img className="editor-conflict-photo" src={value} alt="Your photo" />
    );
  }
  return /^(https?|mailto):/u.test(value) ? value : null;
}

/** A list, or the list a stored JSON text holds, else no items (#576). */
function parsedList(value: unknown): unknown[] {
  try {
    const items: unknown =
      typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

/** The label of a choice's option, or `undefined` (#576). */
function optionLabel(field: PageComponentField | undefined, value: unknown) {
  return field?.control === "select"
    ? field.options.find((option) => option.value === value)?.label
    : undefined;
}

/** A recovered text as the owner reads it. */
function displayRecoveredText(value: string | null): string {
  return value === noTranslation
    ? "No translation (the default-language text shows)"
    : (value ?? "");
}
