import {
  clearTranslation,
  findPageById,
  listTranslatableSiteFields,
  setTranslation,
  translationChanges,
  listEditableSiteFields,
  pageCompositionSlotId,
  toPageCompositionIdentity,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
  replacePage,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  parseRecoveryEditKey,
  translationRecoveryValues,
} from "./content-editor-recovery";
import { languageName } from "./editor-language";

/**
 * The structure of one page of a draft, as a comparable value. A page the
 * draft does not hold reads as an empty string, so an added or removed page
 * differs from every real structure.
 */
function pageCompositionIdentity(
  definition: SiteDefinition,
  pageId: string,
): string {
  const page = findPageById(definition, pageId);
  return page === undefined
    ? ""
    : JSON.stringify(
        toPageCompositionIdentity(page, installedPageComponentRegistry),
      );
}

/** Every page id either of the two drafts holds, without repeats. */
function everyPageId(
  ...definitions: ReadonlyArray<SiteDefinition>
): string[] {
  return [
    ...new Set(
      definitions.flatMap(({ pages }) => pages.map(({ id }) => id)),
    ),
  ];
}

/** The same definition with every page emptied of its sections. */
function withoutAnySections(definition: SiteDefinition): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((page) => ({ ...page, sections: [] })),
  };
}

/** The same definition holding one section, on one page, and nothing else. */
function withOnlySection(
  definition: SiteDefinition,
  page: SitePage,
  sectionIndex: number,
): SiteDefinition {
  return replacePage(withoutAnySections(definition), {
    ...page,
    sections: [page.sections[sectionIndex]!],
  });
}

/**
 * The pages whose structure this editor and a revision saved elsewhere both
 * changed, in different ways.
 *
 * Each page is judged on its own. Comparing every page as one value would call
 * page A conflicted because page B changed elsewhere, and would report the
 * trouble against the wrong page. See ADR-0032.
 */
function concurrentCompositionConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
): SitePage[] {
  return everyPageId(state.workingDefinition, incoming).flatMap((pageId) => {
    const persisted = pageCompositionIdentity(
      state.persistedDefinition,
      pageId,
    );
    const working = pageCompositionIdentity(state.workingDefinition, pageId);
    const external = pageCompositionIdentity(incoming, pageId);
    const conflicted =
      working !== persisted && external !== persisted && working !== external;
    const page = findPageById(state.workingDefinition, pageId);
    return conflicted && page !== undefined ? [page] : [];
  });
}

function concurrentFieldConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
): ReadonlyArray<string> {
  const persisted = new Map(
    listEditableSiteFields(
      state.persistedDefinition,
      installedPageComponentRegistry,
    ).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const external = new Map(
    listEditableSiteFields(
      incoming,
      installedPageComponentRegistry,
    ).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const working = new Map(
    listEditableSiteFields(
      state.workingDefinition,
      installedPageComponentRegistry,
    ).map((field) => [
      field.path,
      field.value,
    ]),
  );
  return [...new Set([
    ...persisted.keys(),
    ...working.keys(),
    ...external.keys(),
  ])]
    .filter((path) => {
      const baseline = persisted.get(path);
      const workingValue = working.get(path);
      const incomingValue = external.get(path);
      return (
        workingValue !== baseline &&
        incomingValue !== baseline &&
        workingValue !== incomingValue
      );
    })
    .sort();
}

type TranslationConflict = Readonly<{
  language: string;
  path: string;
  key: string;
}>;

/**
 * The translations this editor and a revision saved elsewhere both changed,
 * in different ways. Each is judged by its language and path, the same way
 * `concurrentFieldConflicts` judges default-language text.
 *
 * A field with no translation reads as the "no translation" mark, and a field
 * a draft does not hold has no value at all. So a French text the owner took
 * out, and a field another tab removed, both count as changes.
 */
function concurrentTranslationConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
): ReadonlyArray<TranslationConflict> {
  const persisted = new Map(
    translationRecoveryValues(state.persistedDefinition),
  );
  const working = new Map(translationRecoveryValues(state.workingDefinition));
  const external = new Map(translationRecoveryValues(incoming));
  return [...new Set([...persisted.keys(), ...working.keys(), ...external.keys()])]
    .filter((key) => {
      const baseline = persisted.get(key);
      const workingValue = working.get(key);
      const incomingValue = external.get(key);
      return (
        workingValue !== baseline &&
        incomingValue !== baseline &&
        workingValue !== incomingValue
      );
    })
    .sort()
    .flatMap((key) => {
      const { language, path } = parseRecoveryEditKey(key);
      // Every key here is a translation key, so each names a language.
      return language === undefined ? [] : [{ language, path, key }];
    });
}

/**
 * Put one locally edited section back into the incoming revision, on the page
 * it was edited on.
 *
 * Every page is searched, because the owner may have edited a section of a
 * page they are no longer looking at. The section is matched to its own page
 * by id, so restoring an edit to page B never touches page A.
 */
function restoreLocalEditableOwner(
  definition: SiteDefinition,
  working: SiteDefinition,
  path: string,
  listFields: (
    definition: SiteDefinition,
  ) => ReadonlyArray<Readonly<{ path: string }>> = (definition) =>
    listEditableSiteFields(definition, installedPageComponentRegistry),
): SiteDefinition | null {
  const baseFieldPaths = new Set(
    listFields(withoutAnySections(working)).map((field) => field.path),
  );
  for (const workingPage of working.pages) {
    const localSectionIndex = workingPage.sections.findIndex((_section, at) =>
      listFields(withOnlySection(working, workingPage, at)).some(
        (field) => field.path === path && !baseFieldPaths.has(field.path),
      ),
    );
    if (localSectionIndex < 0) continue;
    const localSection = workingPage.sections[localSectionIndex]!;
    const incomingPage = definition.pages.find(
      ({ id }) => id === workingPage.id,
    );
    // The incoming revision no longer holds this page, so there is nowhere to
    // put the section back. The caller keeps the edit as a conflict instead.
    if (incomingPage === undefined) return null;
    const sections = [...incomingPage.sections];
    const incomingIndex = sections.findIndex(
      (section) => section.id === localSection.id,
    );
    if (incomingIndex >= 0) {
      sections[incomingIndex] = localSection;
    } else {
      sections.splice(
        Math.min(localSectionIndex, sections.length),
        0,
        localSection,
      );
    }
    return replacePage(definition, { ...incomingPage, sections });
  }

  const localNavigationIndex = working.site.navigation.findIndex(
    (item) => `${item.id}.label` === path,
  );
  if (localNavigationIndex >= 0) {
    const localItem = working.site.navigation[localNavigationIndex]!;
    const navigation = [...definition.site.navigation];
    const incomingIndex = navigation.findIndex(
      (item) => item.id === localItem.id,
    );
    if (incomingIndex >= 0) {
      navigation[incomingIndex] = localItem;
    } else {
      navigation.splice(
        Math.min(localNavigationIndex, navigation.length),
        0,
        localItem,
      );
    }
    return {
      ...definition,
      site: { ...definition.site, navigation },
    };
  }
  return null;
}

function mergeExternalRevision(
  state: ContentEditorState,
  incoming: SiteDefinition,
) {
  const persisted = new Map(
    listEditableSiteFields(
      state.persistedDefinition,
      installedPageComponentRegistry,
    ).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const workingFields = listEditableSiteFields(
    state.workingDefinition,
    installedPageComponentRegistry,
  );
  const locallyDirtyPaths = new Set(
    workingFields
      .filter((field) => persisted.get(field.path) !== field.value)
      .map((field) => field.path),
  );
  // Only the pages the owner actually restructured in this session. A page
  // they did not touch takes the incoming order, so a change saved elsewhere
  // to another page is kept rather than overwritten.
  const locallyRestructuredPageIds = new Set(
    everyPageId(state.persistedDefinition, state.workingDefinition).filter(
      (pageId) =>
        pageCompositionIdentity(state.persistedDefinition, pageId) !==
        pageCompositionIdentity(state.workingDefinition, pageId),
    ),
  );
  const incomingFields =
    concurrentCompositionConflicts(state, incoming).length > 0
      ? []
      : listEditableSiteFields(incoming, installedPageComponentRegistry);
  // An unsaved structural change is kept on whichever page it was made on.
  // Each page's sections are matched within that page alone, so the order the
  // owner set on one page is never written onto another.
  let merged = state.workingDefinition.pages.reduce(
    (definition, workingPage) => {
      if (!locallyRestructuredPageIds.has(workingPage.id)) return definition;
      const incomingPage = definition.pages.find(
        ({ id }) => id === workingPage.id,
      );
      if (incomingPage === undefined) return definition;
      const incomingSections = new Map(
        incomingPage.sections.map((section) => [
          `${section.type}:${section.id}`,
          section,
        ]),
      );
      return replacePage(definition, {
        ...incomingPage,
        sections: workingPage.sections.map(
          (section) =>
            incomingSections.get(`${section.type}:${section.id}`) ?? section,
        ),
      });
    },
    incoming,
  );
  for (const field of workingFields) {
    if (!locallyDirtyPaths.has(field.path)) continue;
    const updated = updateEditableSiteField(
      merged,
      field,
      installedPageComponentRegistry,
    );
    if (updated === null) {
      const restored = restoreLocalEditableOwner(
        merged,
        state.workingDefinition,
        field.path,
      );
      if (restored === null) {
        continue;
      }
      merged = incomingFields.reduce(
        (definition, incomingField) =>
          locallyDirtyPaths.has(incomingField.path)
            ? definition
            : (updateEditableSiteField(
                definition,
                incomingField,
                installedPageComponentRegistry,
              ) ??
              definition),
        restored,
      );
      merged =
        updateEditableSiteField(merged, field, installedPageComponentRegistry) ??
        merged;
      continue;
    }
    merged = updated;
  }
  // An unsaved translation is kept too. The field list above holds only
  // default-language text, so the French text the owner typed would
  // otherwise be lost when another tab saves (#299).
  const { written, cleared } = translationChanges(
    state.persistedDefinition,
    state.workingDefinition,
  );
  for (const { language, path, value } of written) {
    const translate = (definition: SiteDefinition) =>
      setTranslation(
        definition,
        language,
        path,
        value,
        installedPageComponentRegistry,
      );
    try {
      merged = translate(merged);
    } catch {
      // The incoming revision removed the field. Put its section back, the
      // same way an unsaved default-language edit is kept, so the owner still
      // sees the French text. The reducer reports the field as a conflict.
      const restored = restoreLocalEditableOwner(
        merged,
        state.workingDefinition,
        path,
        (definition) =>
          listTranslatableSiteFields(definition, installedPageComponentRegistry),
      );
      try {
        if (restored !== null) merged = translate(restored);
      } catch {
        // The language is gone too. The text stays in browser recovery,
        // which the conflict keeps unchanged until the owner reloads.
      }
    }
  }
  for (const { language, path } of cleared) {
    merged = clearTranslation(merged, language, path);
  }
  return merged;
}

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
  status: "saved" | "dirty" | "saving" | "conflict" | "stale";
  errors: Readonly<Record<string, string>>;
}>;

export function contentEditorStatusLocked(
  status: ContentEditorState["status"],
): boolean {
  return status === "saving" || status === "conflict" || status === "stale";
}

export type ContentEditorAction =
  | (SiteDefinitionEdit & Readonly<{ type: "edit" }>)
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
    }>
  | Readonly<{
      type: "externalRevision";
      definition: SiteDefinition;
      revision: number;
    }>
  | Readonly<{
      type: "failed";
      errors: Readonly<Record<string, string>>;
      conflict?: "conflict" | "stale";
      acknowledgedRevision?: number;
    }>;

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
    status: stale ? "stale" : "saved",
    errors: {},
  };
}

function definitionsAreEqual(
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
      const workingDefinition = updateEditableSiteField(
        state.workingDefinition,
        action,
        installedPageComponentRegistry,
      );
      if (workingDefinition === null) {
        return state;
      }
      return {
        ...state,
        workingDefinition,
        past: [...state.past, state.workingDefinition],
        future: [],
        projectionVersion: state.projectionVersion + 1,
        status: "dirty",
        errors: { ...state.errors, [action.path]: "" },
      };
    }
    case "editMany": {
      if (action.edits.length === 0) {
        return state;
      }
      let workingDefinition: SiteDefinition = state.workingDefinition;
      for (const edit of action.edits) {
        const updated = updateEditableSiteField(workingDefinition, edit);
        // All of the batch or none of it. A half-applied preset look would
        // leave the site in a design the owner never chose.
        if (updated === null) {
          return state;
        }
        workingDefinition = updated;
      }
      // A batch can land exactly back on the persisted design — choosing the
      // preset the draft already came from — so the status is computed the way
      // undo, redo and compose compute it, rather than always saying dirty.
      return {
        ...state,
        workingDefinition,
        past: [...state.past, state.workingDefinition],
        future: [],
        projectionVersion: state.projectionVersion + 1,
        status: definitionsAreEqual(
          workingDefinition,
          state.persistedDefinition,
        )
          ? "saved"
          : "dirty",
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
        past: [...state.past, state.workingDefinition],
        future: [],
        projectionVersion:
          state.projectionVersion +
          (action.refreshProjection ? 1 : 0),
        status:
          definitionsAreEqual(
            action.definition,
            state.persistedDefinition,
          )
            ? "saved"
            : "dirty",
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
        future: [state.workingDefinition, ...state.future],
        projectionVersion: state.projectionVersion + 1,
        status:
          definitionsAreEqual(
            workingDefinition,
            state.persistedDefinition,
          )
            ? "saved"
            : "dirty",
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
        past: [...state.past, state.workingDefinition],
        future,
        projectionVersion: state.projectionVersion + 1,
        status:
          definitionsAreEqual(
            workingDefinition,
            state.persistedDefinition,
          )
            ? "saved"
            : "dirty",
        errors: {},
      };
    }
    case "saving":
      return { ...state, status: "saving", errors: {} };
    case "saved":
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
      const compositionConflicts = concurrentCompositionConflicts(
        state,
        action.definition,
      );
      const fieldConflicts =
        compositionConflicts.length > 0
          ? []
          : concurrentFieldConflicts(state, action.definition);
      const translationConflicts =
        compositionConflicts.length > 0
          ? []
          : concurrentTranslationConflicts(state, action.definition);
      const hasConflict =
        compositionConflicts.length > 0 ||
        fieldConflicts.length > 0 ||
        translationConflicts.length > 0;
      const status = hasConflict
        ? "conflict"
        : state.status === "saved"
          ? "saved"
          : state.status;
      return {
        ...state,
        persistedDefinition: action.definition,
        persistedRevision: action.revision,
        // The first conflict's base is kept through any later revision.
        conflictBaseDefinition:
          status === "conflict"
            ? (state.conflictBaseDefinition ?? state.persistedDefinition)
            : undefined,
        workingDefinition: mergeExternalRevision(state, action.definition),
        past: [],
        future: [],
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
    case "failed":
      return {
        ...state,
        persistedRevision:
          action.acknowledgedRevision ?? state.persistedRevision,
        status: action.conflict ?? "dirty",
        errors: action.errors,
      };
  }
}
