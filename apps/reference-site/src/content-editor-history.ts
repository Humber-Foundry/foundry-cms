import {
  findPageById,
  listEditableSiteFields,
  pageCompositionSlotId,
  toPageCompositionIdentity,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
  replacePage,
} from "@humber-foundry/site-definition";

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
    : JSON.stringify(toPageCompositionIdentity(page));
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
  sent?: SiteDefinition,
): SitePage[] {
  return everyPageId(state.workingDefinition, incoming).flatMap((pageId) => {
    const persisted = pageCompositionIdentity(
      state.persistedDefinition,
      pageId,
    );
    const working = pageCompositionIdentity(state.workingDefinition, pageId);
    const external = pageCompositionIdentity(incoming, pageId);
    const sentIdentity =
      sent === undefined ? persisted : pageCompositionIdentity(sent, pageId);
    const conflicted =
      (working !== persisted || working !== sentIdentity) &&
      external !== persisted &&
      external !== sentIdentity &&
      working !== external;
    const page = findPageById(state.workingDefinition, pageId);
    return conflicted && page !== undefined ? [page] : [];
  });
}

function concurrentFieldConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ReadonlyArray<string> {
  const sentFields = fieldValues(sent);
  const persisted = new Map(
    listEditableSiteFields(state.persistedDefinition).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const external = new Map(
    listEditableSiteFields(incoming).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const working = new Map(
    listEditableSiteFields(state.workingDefinition).map((field) => [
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
      const sentValue = sentFields === null ? baseline : sentFields.get(path);
      const workingValue = working.get(path);
      const incomingValue = external.get(path);
      return (
        (workingValue !== baseline || workingValue !== sentValue) &&
        incomingValue !== baseline &&
        incomingValue !== sentValue &&
        workingValue !== incomingValue
      );
    })
    .sort();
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
): SiteDefinition | null {
  const baseFieldPaths = new Set(
    listEditableSiteFields(withoutAnySections(working)).map(
      (field) => field.path,
    ),
  );
  for (const workingPage of working.pages) {
    const localSectionIndex = workingPage.sections.findIndex((_section, at) =>
      listEditableSiteFields(
        withOnlySection(working, workingPage, at),
      ).some(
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

/** Each editable field's value by path, or null when there is no draft. */
function fieldValues(
  definition: SiteDefinition | undefined,
): ReadonlyMap<string, string> | null {
  return definition === undefined
    ? null
    : new Map(
        listEditableSiteFields(definition).map((field) => [
          field.path,
          field.value,
        ]),
      );
}

function mergeExternalRevision(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
) {
  const sentFields = fieldValues(sent);
  const persisted = new Map(
    listEditableSiteFields(state.persistedDefinition).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const workingFields = listEditableSiteFields(state.workingDefinition);
  // A value that differs from the draft a running save was sent from is a
  // local change too: the owner may have put back the confirmed value.
  const locallyDirtyPaths = new Set(
    workingFields
      .filter(
        (field) =>
          persisted.get(field.path) !== field.value ||
          (sentFields !== null && sentFields.get(field.path) !== field.value),
      )
      .map((field) => field.path),
  );
  // Only the pages the owner actually restructured in this session. A page
  // they did not touch takes the incoming order, so a change saved elsewhere
  // to another page is kept rather than overwritten.
  const locallyRestructuredPageIds = new Set(
    everyPageId(state.persistedDefinition, state.workingDefinition).filter(
      (pageId) =>
        pageCompositionIdentity(state.persistedDefinition, pageId) !==
          pageCompositionIdentity(state.workingDefinition, pageId) ||
        (sent !== undefined &&
          pageCompositionIdentity(sent, pageId) !==
            pageCompositionIdentity(state.workingDefinition, pageId)),
    ),
  );
  const incomingFields =
    concurrentCompositionConflicts(state, incoming, sent).length > 0
      ? []
      : listEditableSiteFields(incoming);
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
    const updated = updateEditableSiteField(merged, field);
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
            : (updateEditableSiteField(definition, incomingField) ??
              definition),
        restored,
      );
      merged = updateEditableSiteField(merged, field) ?? merged;
      continue;
    }
    merged = updated;
  }
  return merged;
}

export type ContentEditorState = Readonly<{
  persistedRevision: number;
  persistedDefinition: SiteDefinition;
  workingDefinition: SiteDefinition;
  past: ReadonlyArray<SiteDefinition>;
  future: ReadonlyArray<SiteDefinition>;
  projectionVersion: number;
  status: "saved" | "dirty" | "saving" | "conflict" | "stale";
  errors: Readonly<Record<string, string>>;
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
function statusAfterChange(
  state: ContentEditorState,
  changed: "saved" | "dirty",
): ContentEditorState["status"] {
  return state.status === "saving" ? "saving" : changed;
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
      const workingDefinition = updateEditableSiteField(
        state.workingDefinition,
        action,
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
        past: [...state.past, state.workingDefinition],
        future: [],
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
        future: [state.workingDefinition, ...state.future],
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
        past: [...state.past, state.workingDefinition],
        future,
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
      const compositionConflicts = concurrentCompositionConflicts(
        state,
        action.definition,
        action.sent,
      );
      const fieldConflicts =
        compositionConflicts.length > 0
          ? []
          : concurrentFieldConflicts(state, action.definition, action.sent);
      const hasConflict =
        compositionConflicts.length > 0 || fieldConflicts.length > 0;
      return {
        ...state,
        persistedDefinition: action.definition,
        persistedRevision: action.revision,
        workingDefinition: mergeExternalRevision(
          state,
          action.definition,
          action.sent,
        ),
        past: [],
        future: [],
        status:
          hasConflict
            ? "conflict"
            : state.status === "saved"
              ? "saved"
              : state.status,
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
