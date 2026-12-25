import {
  applyEditableSiteFieldStep,
  breaksFinalCheck,
  mergeContent,
  mergeContentStep,
  mergeHiddenLanguages,
  languageName,
  listEditableSiteFields,
  pageCompositionSlotId,
  updateEditableSiteField,
  type ContentMergeConflicts,
  type ContentMergeDrafts,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { recoveryEditKey } from "./content-editor-recovery";

/** One default-language field edit, registered-section text included. */
function applyFieldEdit(definition: SiteDefinition, edit: SiteDefinitionEdit) {
  return updateEditableSiteField(
    definition,
    edit,
    installedPageComponentRegistry,
  );
}

/**
 * The drafts of one merge of a revision saved elsewhere, for the content
 * merge walk (ADR-0076). `state.workingDefinition` is this tab's draft, or
 * an Undo or Redo step in its place.
 */
function mergeDrafts(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent: SiteDefinition | undefined,
): ContentMergeDrafts {
  return {
    base: state.persistedDefinition,
    ...(sent === undefined ? {} : { sent }),
    working: state.workingDefinition,
    incoming,
    registry: installedPageComponentRegistry,
    ...(state.refusedByMerge === undefined ? {} : { leftOut: state.refusedByMerge }),
  };
}

/**
 * The hidden-language merge alone, for tests (#431). A draft with a
 * repeated section id on one page cannot reach the merge through the
 * reducer, because the field-path check refuses it first, so its tests call
 * this function directly. `state.workingDefinition` is this tab's draft, or
 * an undo or redo step in its place.
 */
export function mergeSectionLanguagesForTest(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): SiteDefinition {
  return mergeHiddenLanguages(mergeDrafts(state, incoming, sent));
}

/**
 * The conflicts between a draft and a revision saved elsewhere: page
 * structure first; text and translations only when the structure agrees.
 * They are the conflicts of the whole merge, so they include each conflict
 * that the final check of the merged draft finds (#547). The editor calls
 * this same function before it applies another tab's save, so it knows a
 * conflict will lock the canvas (#462).
 */
export function concurrentConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
) {
  return conflictsForEditor(mergeContent(mergeDrafts(state, incoming, sent)).conflicts);
}

/**
 * The walk's conflicts in the editor's form. Each translation conflict has
 * its key as browser recovery keys it.
 */
function conflictsForEditor(conflicts: ContentMergeConflicts) {
  return {
    compositionConflicts: [...conflicts.pages],
    fieldConflicts: conflicts.fields,
    translationConflicts: conflicts.translations.map(({ language, path }) => ({
      language,
      path,
      key: recoveryEditKey({ language, path }),
    })),
    hasConflict: conflicts.hasConflict,
  };
}

/**
 * One undo or redo step merged onto a revision saved elsewhere, by the same
 * rule as the working draft. `null` when the step conflicts with the
 * revision, because going back to it would write over the change saved
 * elsewhere, or when its merge leaves a value out or fails the final check
 * (#525).
 */
function rebaseStep(
  state: ContentEditorState,
  step: SiteDefinition,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): SiteDefinition | null {
  return mergeContentStep(mergeDrafts({ ...state, workingDefinition: step }, incoming, sent));
}

/**
 * The steps, nearest first, merged onto a revision saved elsewhere. Undo
 * reaches a step only through every nearer one. So the first step that
 * cannot be merged ends the list, and every step past it is dropped too.
 *
 * A merged step that is the same as the nearer one is left out: the other
 * tab saved that change too, so going back to it would change nothing.
 * `nearest` is the merged working draft.
 */
function rebaseSteps(
  steps: ReadonlyArray<SiteDefinition>,
  rebase: (step: SiteDefinition) => SiteDefinition | null,
  nearest: SiteDefinition,
): Readonly<{ kept: SiteDefinition[]; dropped: boolean }> {
  const kept: SiteDefinition[] = [];
  let previous = nearest;
  for (const step of steps) {
    const rebased = rebase(step);
    if (rebased === null) return { kept, dropped: true };
    if (definitionsAreEqual(rebased, previous)) continue;
    kept.push(rebased);
    previous = rebased;
  }
  return { kept, dropped: false };
}

/** The undo and redo history merged onto a revision saved elsewhere (#339). */
function rebaseHistory(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent: SiteDefinition | undefined,
  mergedWorking: SiteDefinition,
) {
  const rebase = (step: SiteDefinition) =>
    rebaseStep(state, step, incoming, sent);
  // `past` ends with the nearest step; `future` starts with it.
  const past = rebaseSteps([...state.past].reverse(), rebase, mergedWorking);
  const future = rebaseSteps(state.future, rebase, mergedWorking);
  return {
    past: past.kept.reverse(),
    future: future.kept,
    notice:
      past.dropped || future.dropped
        ? historyNotice({ undo: past.dropped, redo: future.dropped })
        : undefined,
  };
}

/**
 * What the owner is told when a merge dropped undo or redo steps (#339).
 * Redo goes forward, so it is named on its own. A merge can keep the
 * nearer redo steps and drop only the farther ones, so the redo text says
 * "some changes".
 */
function historyNotice(
  dropped: Readonly<{ undo: boolean; redo: boolean }>,
): string {
  const opening = "Another tab saved changes to your draft.";
  if (dropped.undo && dropped.redo) {
    return `${opening} Undo cannot go back past them, and some changes you undid cannot be redone, because the other tab changed the same part of the page.`;
  }
  return dropped.redo
    ? `${opening} Some changes you undid cannot be redone, because the other tab changed the same part of the page.`
    : `${opening} Undo cannot go back past them, because an earlier change of yours changed the same part of the page.`;
}


/**
 * The working draft merged onto a revision saved elsewhere by the content
 * merge walk, with the conflicts and the left-out values in the editor's
 * form.
 */
function mergeExternalRevision(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
) {
  const merged = mergeContent(mergeDrafts(state, incoming, sent));
  return {
    ...conflictsForEditor(merged.conflicts),
    definition: merged.definition,
    leftOut: merged.leftOut.map(
      (value): MergeRefusal => ({ key: recoveryEditKey(value), ...value }),
    ),
  };
}

/**
 * The left-out values after a merge, in field order (#525). An entry from
 * an earlier merge stays, unless this merge has a new entry with its key or
 * its field is gone: its message was shown at the earlier merge. An entry
 * from this merge is always kept, so its message is shown once.
 */
function keptRefusals(
  earlier: ReadonlyArray<MergeRefusal>,
  leftOut: ReadonlyArray<MergeRefusal>,
  merged: SiteDefinition,
): ReadonlyArray<MergeRefusal> {
  const fields = listEditableSiteFields(merged, installedPageComponentRegistry);
  const order = new Map(fields.map(({ path }, index) => [path, index]));
  const languages = merged.site.languages.available;
  const fresh = new Set(leftOut.map(({ key }) => key));
  const rank = ({ path, language }: MergeRefusal) =>
    (order.get(path) ?? fields.length) * (languages.length + 1) +
    (language === undefined ? 0 : languages.indexOf(language) + 1);
  return [
    ...earlier.filter(({ key, path }) => !fresh.has(key) && order.has(path)),
    ...leftOut,
  ].sort((first, second) => rank(first) - rank(second));
}


/**
 * A local value that a merge leaves out, because it does not fit beside the
 * other tab's save (#525). Nobody else changed this value, so it is not a
 * conflict. The editor shows it, with the reason, and it goes into no save.
 */
export type MergeRefusal = Readonly<{
  key: string;
  path: string;
  language?: string;
  text: string;
  reason: string;
  /**
   * The field's label, its page and the page's name, from the draft before
   * the merge. They are kept, so the editor can still name a field that a
   * later change takes away.
   */
  label: string;
  pageId?: string;
  pageName?: string;
}>;

export type ContentEditorState = Readonly<{
  persistedRevision: number;
  persistedDefinition: SiteDefinition;
  /**
   * During a conflict: the stored draft from before the revision saved
   * elsewhere. Browser recovery keeps each unsaved value with its value in
   * this draft, so "Reload latest" still offers "Keep latest" or "Use my
   * value". Outside a conflict it is `undefined`.
   */
  conflictBaseDefinition?: SiteDefinition;
  workingDefinition: SiteDefinition;
  past: ReadonlyArray<SiteDefinition>;
  future: ReadonlyArray<SiteDefinition>;
  projectionVersion: number;
  /**
   * Goes up by one each time another tab's save merges and changes the
   * working draft (#427). The canvas then takes the merged text in place,
   * without a rebuild, so the owner keeps the caret and the selection.
   */
  mergeVersion: number;
  /**
   * Goes up by one each time the owner's edit in the page field list beside
   * the canvas changes the working draft (#490). The canvas then takes the
   * new draft in place, without a rebuild, so the field keeps the caret.
   */
  fieldEditVersion: number;
  status: "saved" | "dirty" | "saving" | "conflict" | "stale";
  errors: Readonly<Record<string, string>>;
  /**
   * Set when a revision saved in another tab merged without a conflict, but
   * some undo or redo steps could not be kept (#339). It says so to the
   * owner. It ends at the owner's next edit, Undo or Redo, and the next
   * revision from another tab replaces it.
   */
  historyNotice?: string;
  /**
   * The local values that merges of another tab's save left out, because
   * they do not fit beside it (#525). Each one is shown, with its reason,
   * and goes into no save. A later merge keeps the earlier entries, and a
   * new entry replaces the one with the same key. An entry ends when the
   * owner edits its field, when a later merge finds its field gone, or on
   * "Reload latest", which starts a new editor state.
   */
  refusedByMerge?: ReadonlyArray<MergeRefusal>;
}>;

/**
 * Whether the draft refuses edits in this status. A running save does not
 * lock it: autosave starts a short time after each edit, and an owner who
 * keeps working while it runs must keep what they do (#326).
 */
export function contentEditorStatusLocked(
  status: ContentEditorState["status"],
): boolean {
  return status === "conflict" || status === "stale";
}

/**
 * The status after an edit, undo, redo or canvas change. While a save runs the
 * status stays `saving`, so no second save starts beside it; the `saved` step
 * then says whether the draft still holds a change.
 */
/**
 * The newest revision the editor has taken. The content editor keeps it in a
 * ref and moves it in the same step as it dispatches a newer revision, not
 * in a later effect. A save answer that comes before the next render is
 * then still checked against that newer revision (#456).
 */
export type LatestPersistedRevision = { current: number };

/** Moves the latest revision on. It never moves back. */
export function takeLatestRevision(
  latest: LatestPersistedRevision,
  revision: number,
): void {
  if (revision > latest.current) latest.current = revision;
}

/**
 * Whether a save answer is current (#456). A success is current when it is
 * for the latest revision or a newer one. A failure is current only when
 * its save was sent from the latest revision. An answer that is not current
 * is late: the editor shows nothing of it and only ends "saving".
 */
export function saveAnswerIsCurrent(
  latest: number,
  answer: Readonly<{ revision: number }> | Readonly<{ sentFrom: number }>,
): boolean {
  return "revision" in answer
    ? answer.revision >= latest
    : answer.sentFrom === latest;
}

/**
 * What a late save answer does (#456). The answer is for a revision older
 * than the one the editor has, or for a save sent from an older one. It
 * changes no revision, no draft, no conflict and no error. Only a "saving"
 * status ends, as an answer would end it: the newer revision merged without
 * a conflict, so a change still on screen is sent again on it. "conflict"
 * and "stale" are never changed.
 */
function endSaving(state: ContentEditorState): ContentEditorState {
  if (state.status !== "saving") return state;
  return {
    ...state,
    status: definitionsAreEqual(state.workingDefinition, state.persistedDefinition)
      ? "saved"
      : "dirty",
  };
}

function statusAfterChange(
  state: ContentEditorState,
  changed: "saved" | "dirty",
): ContentEditorState["status"] {
  return state.status === "saving" ? "saving" : changed;
}

export type ContentEditorAction =
  /**
   * One field edit. `drawInPlace` is set by the page field list beside the
   * canvas, where the owner types: the canvas then takes the new draft in
   * place and the field keeps the caret (#490). Without it, the canvas is
   * built again, as for any change made from outside it.
   */
  | (SiteDefinitionEdit & Readonly<{ type: "edit"; drawInPlace?: boolean }>)
  /**
   * Several field edits as one undoable step. Choosing a preset look changes
   * every design token at once, and the owner expects one Undo to put the
   * previous look back rather than six.
   */
  | Readonly<{
      type: "editMany";
      edits: ReadonlyArray<SiteDefinitionEdit>;
    }>
  | Readonly<{
      type: "compose";
      definition: SiteDefinition;
      refreshProjection?: boolean;
    }>
  | Readonly<{ type: "undo" }>
  | Readonly<{ type: "redo" }>
  | Readonly<{ type: "saving" }>
  | Readonly<{
      type: "saved";
      definition: SiteDefinition;
      revision: number;
      /**
       * The working draft the save was built from. When the working draft is
       * no longer this one, the owner changed it while the save ran, and the
       * editor keeps that newer draft instead of the stored one.
       *
       * `null` when the editor does not know that draft: the attempt was
       * restored from browser storage after a reload. The working draft then
       * holds recovered edits that may be newer, so the editor keeps it unless
       * it is the same as the stored draft.
       */
      sent: SiteDefinition | null;
    }>
  | Readonly<{
      type: "externalRevision";
      definition: SiteDefinition;
      revision: number;
      /**
       * The draft a save that has not ended was sent from, when this page
       * knows it (#326). A value that differs from it is a local change too,
       * so an undo back to the confirmed value made during the save is kept.
       */
      sent?: SiteDefinition;
    }>
  /**
   * A late save answer (#456): it only ends "saving". It changes no
   * revision, no draft, no conflict and no error.
   */
  | Readonly<{ type: "lateAnswer" }>
  | Readonly<{
      type: "failed";
      errors: Readonly<Record<string, string>>;
      conflict?: "conflict" | "stale";
      acknowledgedRevision?: number;
      /**
       * The revision the save was sent from. A failure of a save sent from
       * another revision than the one the editor has is late (#456).
       */
      baseRevision?: number;
    }>;

/**
 * The most steps Undo, and Redo, each keep (#339). Each save from another
 * tab merges every step again, so the history has a limit.
 */
const HISTORY_STEP_LIMIT = 100;

/** `past` with one more step. Past the limit, the oldest step is dropped. */
function withUndoStep(
  past: ReadonlyArray<SiteDefinition>,
  step: SiteDefinition,
): ReadonlyArray<SiteDefinition> {
  return [...past, step].slice(-HISTORY_STEP_LIMIT);
}

/** `future` with one more step. Past the limit, the last step is dropped. */
function withRedoStep(
  future: ReadonlyArray<SiteDefinition>,
  step: SiteDefinition,
): ReadonlyArray<SiteDefinition> {
  return [step, ...future].slice(0, HISTORY_STEP_LIMIT);
}

export function createContentEditorState({
  definition,
  revision,
  stale = false,
}: {
  definition: SiteDefinition;
  revision: number;
  stale?: boolean;
}): ContentEditorState {
  return {
    persistedRevision: revision,
    persistedDefinition: definition,
    workingDefinition: definition,
    past: [],
    future: [],
    projectionVersion: 0,
    mergeVersion: 0,
    fieldEditVersion: 0,
    status: stale ? "stale" : "saved",
    errors: {},
  };
}

export function definitionsAreEqual(
  first: SiteDefinition,
  second: SiteDefinition,
): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function contentEditorReducer(
  state: ContentEditorState,
  action: ContentEditorAction,
): ContentEditorState {
  if (state.status === "stale") {
    return state;
  }
  if (
    contentEditorStatusLocked(state.status) &&
    (action.type === "edit" ||
      action.type === "editMany" ||
      action.type === "compose" ||
      action.type === "undo" ||
      action.type === "redo")
  ) {
    return state;
  }
  switch (action.type) {
    case "edit": {
      // The registry lets an edit that names a language translate the text
      // of a registered section (ADR-0059 section 3).
      const workingDefinition = applyFieldEdit(state.workingDefinition, action);
      if (workingDefinition === null) {
        return state;
      }
      return {
        ...state,
        workingDefinition,
        past: withUndoStep(state.past, state.workingDefinition),
        future: [],
        historyNotice: undefined,
        refusedByMerge: state.refusedByMerge?.filter(
          ({ key }) =>
            key !== recoveryEditKey({ language: action.language, path: action.path }),
        ),
        ...(action.drawInPlace === true
          ? { fieldEditVersion: state.fieldEditVersion + 1 }
          : { projectionVersion: state.projectionVersion + 1 }),
        status: statusAfterChange(state, "dirty"),
        errors: { ...state.errors, [action.path]: "" },
      };
    }
    case "editMany": {
      if (action.edits.length === 0) {
        return state;
      }
      let workingDefinition: SiteDefinition = state.workingDefinition;
      for (const edit of action.edits) {
        // Each edit by its field's own rules. The batch's result is judged
        // once, below, as the save judges it (#525).
        const updated = applyEditableSiteFieldStep(
          workingDefinition,
          edit,
          installedPageComponentRegistry,
        );
        // All of the batch or none of it. A half-applied preset look would
        // leave the site in a design the owner never chose.
        if (updated === null) {
          return state;
        }
        workingDefinition = updated;
      }
      if (
        breaksFinalCheck(
          state.workingDefinition,
          workingDefinition,
          action.edits,
          installedPageComponentRegistry,
        )
      ) {
        return state;
      }
      // A batch can land exactly back on the persisted design — choosing the
      // preset the draft already came from — so the status is computed the way
      // undo, redo and compose compute it, rather than always saying dirty.
      return {
        ...state,
        workingDefinition,
        past: withUndoStep(state.past, state.workingDefinition),
        future: [],
        historyNotice: undefined,
        projectionVersion: state.projectionVersion + 1,
        status: statusAfterChange(
          state,
          definitionsAreEqual(workingDefinition, state.persistedDefinition)
            ? "saved"
            : "dirty",
        ),
        errors: {
          ...state.errors,
          ...Object.fromEntries(
            action.edits.map(({ path }) => [path, ""]),
          ),
        },
      };
    }
    case "compose":
      return {
        ...state,
        workingDefinition: action.definition,
        past: withUndoStep(state.past, state.workingDefinition),
        future: [],
        historyNotice: undefined,
        projectionVersion:
          state.projectionVersion +
          (action.refreshProjection ? 1 : 0),
        status: statusAfterChange(
          state,
          definitionsAreEqual(action.definition, state.persistedDefinition)
            ? "saved"
            : "dirty",
        ),
        errors: {},
      };
    case "undo": {
      const workingDefinition = state.past.at(-1);
      if (workingDefinition === undefined) {
        return state;
      }
      return {
        ...state,
        workingDefinition,
        past: state.past.slice(0, -1),
        future: withRedoStep(state.future, state.workingDefinition),
        historyNotice: undefined,
        projectionVersion: state.projectionVersion + 1,
        status: statusAfterChange(
          state,
          definitionsAreEqual(workingDefinition, state.persistedDefinition)
            ? "saved"
            : "dirty",
        ),
        errors: {},
      };
    }
    case "redo": {
      const [workingDefinition, ...future] = state.future;
      if (workingDefinition === undefined) {
        return state;
      }
      return {
        ...state,
        workingDefinition,
        past: withUndoStep(state.past, state.workingDefinition),
        future,
        historyNotice: undefined,
        projectionVersion: state.projectionVersion + 1,
        status: statusAfterChange(
          state,
          definitionsAreEqual(workingDefinition, state.persistedDefinition)
            ? "saved"
            : "dirty",
        ),
        errors: {},
      };
    }
    case "saving":
      return { ...state, status: "saving", errors: {} };
    case "saved":
      // An answer for an older revision is late. An answer for the revision
      // the editor already has is for the same save. Neither changes the
      // revision, the drafts, the conflict or the errors (#456).
      if (action.revision <= state.persistedRevision) {
        return endSaving(state);
      }
      if (
        !definitionsAreEqual(
          state.workingDefinition,
          action.sent ?? action.definition,
        )
      ) {
        // Changed while the save ran. The stored revision becomes the base the
        // next save builds on, and the newer draft stays on screen to be sent.
        return {
          ...state,
          persistedDefinition: action.definition,
          persistedRevision: action.revision,
          status: definitionsAreEqual(
            state.workingDefinition,
            action.definition,
          )
            ? "saved"
            : "dirty",
        };
      }
      return {
        ...state,
        persistedDefinition: action.definition,
        persistedRevision: action.revision,
        workingDefinition: action.definition,
        // A save acknowledges persistence; it does not change what the canvas
        // shows. Saves also run automatically after edits, so refreshing the
        // projection here would rebuild the canvas mid-edit and throw away the
        // owner's selection. If a recovered save ever lands content older than
        // the screen, the next canvas change composes the on-screen state
        // again, and every revision stays restorable regardless.
        projectionVersion: state.projectionVersion,
        status: "saved",
        errors: {},
      };
    case "externalRevision":
      // One walk gives the conflicts and the merged draft.
      const merged = mergeExternalRevision(state, action.definition, action.sent);
      const {
        compositionConflicts,
        fieldConflicts,
        translationConflicts,
        hasConflict,
      } = merged;
      const status = hasConflict ? "conflict" : state.status;
      // A conflict stops the editor until "Reload latest", so its history is
      // cleared, as before. A merge without a conflict keeps every step it
      // can (#339).
      const workingDefinition = merged.definition;
      // Each step is merged by the same rule as the working draft, also
      // for hidden languages, language by language (#431).
      const history = hasConflict
        ? { past: [], future: [], notice: undefined }
        : rebaseHistory(
            state,
            action.definition,
            action.sent,
            workingDefinition,
          );
      return {
        ...state,
        persistedDefinition: action.definition,
        persistedRevision: action.revision,
        // The first conflict's base is kept through any later revision.
        conflictBaseDefinition:
          status === "conflict"
            ? (state.conflictBaseDefinition ?? state.persistedDefinition)
            : undefined,
        workingDefinition,
        mergeVersion: definitionsAreEqual(workingDefinition, state.workingDefinition)
          ? state.mergeVersion
          : state.mergeVersion + 1,
        past: history.past,
        future: history.future,
        historyNotice: history.notice,
        refusedByMerge: keptRefusals(
          state.refusedByMerge ?? [],
          merged.leftOut,
          workingDefinition,
        ),
        status,
        errors: {
          // Keyed by the slot of the page that actually changed, so the
          // record says which page is in trouble. The editor renders errors by
          // field path today, so this one is not yet put on screen; the
          // message below is what the owner reads.
          ...Object.fromEntries(
            compositionConflicts.map((page) => [
              pageCompositionSlotId(page),
              "The page structure changed elsewhere. Reload latest to reconcile your unsaved structure.",
            ]),
          ),
          ...Object.fromEntries(
            fieldConflicts.map((path) => [
              path,
              "This field changed elsewhere. Reload latest to reconcile your unsaved value.",
            ]),
          ),
          // Keyed by language and path, as browser recovery keys them, so a
          // French conflict never hides an English one at the same field.
          ...Object.fromEntries(
            translationConflicts.map(({ language, key }) => [
              key,
              `The ${languageName(language)} text of this field changed elsewhere. Reload latest to reconcile your unsaved ${languageName(language)} text.`,
            ]),
          ),
        },
      };
    case "lateAnswer":
      return endSaving(state);
    case "failed":
      if (
        action.baseRevision !== undefined &&
        action.baseRevision !== state.persistedRevision
      ) {
        return endSaving(state);
      }
      return {
        ...state,
        persistedRevision:
          action.acknowledgedRevision ?? state.persistedRevision,
        status: action.conflict ?? "dirty",
        errors: action.errors,
      };
  }
}
