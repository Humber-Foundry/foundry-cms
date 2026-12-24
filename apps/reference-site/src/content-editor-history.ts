import {
  applyEditableSiteFieldStep,
  breaksFinalCheck,
  serializeRichTextDocument,
  siteFieldEditRefusal,
  type RichTextDocument,
  type Translation,
  languageName,
  clearTranslation,
  findPageById,
  listTranslatableSiteFields,
  findTranslation,
  setTranslationEntry,
  translationChanges,
  listEditableSiteFields,
  pageCompositionSlotId,
  toPageCompositionIdentity,
  updateEditableSiteField,
  type PageSection,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
  replacePage,
} from "@humber-foundry/site-definition";
import { canonicalJson } from "@humber-foundry/application";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  parseRecoveryEditKey,
  recoveryEditKey,
  translationRecoveryValues,
  withSiteHiddenLanguages,
} from "./content-editor-recovery";

/**
 * Every default-language field of a draft, registered-section text
 * included. Each merge step uses this one list, so none of them misses a
 * registered field.
 */
function editableFields(definition: SiteDefinition) {
  return listEditableSiteFields(definition, installedPageComponentRegistry);
}

/** One default-language field edit, registered-section text included. */
function applyFieldEdit(definition: SiteDefinition, edit: SiteDefinitionEdit) {
  return updateEditableSiteField(
    definition,
    edit,
    installedPageComponentRegistry,
  );
}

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
 * Whether the owner and a revision saved elsewhere both changed one value, in
 * different ways. `sent` is the value in the draft a running save was sent
 * from, or the confirmed value when no save runs. A working value that
 * differs from either is a local change: the owner may have put back the
 * confirmed value during the save. An incoming value equal to either is not
 * a change made elsewhere (#326). Page structure, default-language text and
 * translations all use this one rule.
 */
function changedOnBothSides<Value>({
  baseline,
  sent,
  working,
  incoming,
}: Readonly<{
  baseline: Value;
  sent: Value;
  working: Value;
  incoming: Value;
}>): boolean {
  return (
    (working !== baseline || working !== sent) &&
    incoming !== baseline &&
    incoming !== sent &&
    working !== incoming
  );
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
    const conflicted = changedOnBothSides({
      baseline: persisted,
      sent:
        sent === undefined ? persisted : pageCompositionIdentity(sent, pageId),
      working,
      incoming: external,
    });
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
    editableFields(state.persistedDefinition).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const external = new Map(
    editableFields(incoming).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const working = new Map(
    editableFields(state.workingDefinition).map((field) => [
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
      return changedOnBothSides({
        baseline,
        sent: sentFields === null ? baseline : sentFields.get(path),
        working: working.get(path),
        incoming: external.get(path),
      });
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
 *
 * Each translation is judged as a whole entry: its text and its `basis`, with
 * an absent basis counted as a value (#391). "Still correct" changes only the
 * basis, and `mergeExternalRevision` writes the local entry whole. So a check
 * in this tab and a new text from another tab is a conflict. Without it, the
 * merge would put this tab's old text back over the new text.
 */
function concurrentTranslationConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ReadonlyArray<TranslationConflict> {
  // The whole entry of each translation, as one comparable string. A field
  // with no translation keeps the "no translation" mark.
  const entries = (definition: SiteDefinition) =>
    new Map(
      translationRecoveryValues(definition).map(([key, text]) => {
        const { language, path } = parseRecoveryEditKey(key);
        const entry =
          language === undefined
            ? undefined
            : findTranslation(
                definition,
                language,
                path,
                installedPageComponentRegistry,
              );
        return [
          key,
          entry === undefined
            ? text
            : canonicalJson({ value: entry.value, basis: entry.basis ?? null }),
        ] as const;
      }),
    );
  const persisted = entries(state.persistedDefinition);
  const sentValues = sent === undefined ? null : entries(sent);
  const working = entries(state.workingDefinition);
  const external = entries(incoming);
  return [...new Set([...persisted.keys(), ...working.keys(), ...external.keys()])]
    .filter((key) => {
      const baseline = persisted.get(key);
      return changedOnBothSides({
        baseline,
        sent: sentValues === null ? baseline : sentValues.get(key),
        working: working.get(key),
        incoming: external.get(key),
      });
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
  ) => ReadonlyArray<Readonly<{ path: string }>> = editableFields,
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

/** Each editable field's value by path, or null when there is no draft. */
function fieldValues(
  definition: SiteDefinition | undefined,
): ReadonlyMap<string, string> | null {
  return definition === undefined
    ? null
    : new Map(
        editableFields(definition).map((field) => [
          field.path,
          field.value,
        ]),
      );
}

/**
 * The translations the working draft changed against the confirmed draft,
 * and against the draft a running save was sent from. Each language and path
 * is listed once.
 */
function localTranslationChanges(
  state: ContentEditorState,
  sent: SiteDefinition | undefined,
): ReturnType<typeof translationChanges> {
  const changes = [
    translationChanges(state.persistedDefinition, state.workingDefinition),
    ...(sent === undefined
      ? []
      : [translationChanges(sent, state.workingDefinition)]),
  ];
  const once = <Change extends Readonly<{ language: string; path: string }>>(
    list: ReadonlyArray<Change>,
  ) => [
    ...new Map(
      list.map((change) => [
        recoveryEditKey({ language: change.language, path: change.path }),
        change,
      ]),
    ).values(),
  ];
  return {
    written: once(changes.flatMap((change) => change.written)),
    cleared: once(changes.flatMap((change) => change.cleared)),
  };
}

/**
 * Where a section is: its page, its id, and how many sections with the same
 * id come before it on that page. A section id can repeat on a page and
 * across pages, so the id alone does not name one section (#339).
 */
type SectionPlace = Readonly<{
  pageId: string;
  sectionId: string;
  occurrence: number;
}>;

/** Each section of a page with its place on that page. */
function sectionPlaces(
  page: SitePage,
): ReadonlyArray<Readonly<{ section: PageSection; place: SectionPlace }>> {
  const seen = new Map<string, number>();
  return page.sections.map((section) => {
    const occurrence = seen.get(section.id) ?? 0;
    seen.set(section.id, occurrence + 1);
    return {
      section,
      place: { pageId: page.id, sectionId: section.id, occurrence },
    };
  });
}

/** Every section on the site with this id, in page order. */
function sectionsWithId(
  definition: SiteDefinition,
  sectionId: string,
): ReadonlyArray<PageSection> {
  return definition.pages.flatMap(({ sections }) =>
    sections.filter(({ id }) => id === sectionId),
  );
}

/**
 * The section at `place` in `definition`. `from` is the definition the place
 * was read from.
 *
 * A section that is not on that page is found by its id on another page only
 * when `from` and `definition` each hold that id exactly once on the whole
 * site: then it is one section moved across pages (#431). When either holds
 * the id more than once, the copies are different sections, so only the same
 * page is searched, and a copy that is not there reads as absent (Codex
 * round 1 on #431). The product refuses a repeated section id (ADR-0072), so
 * this is defence in depth.
 */
function sectionAt(
  definition: SiteDefinition | undefined,
  place: SectionPlace,
  from: SiteDefinition,
): PageSection | undefined {
  if (definition === undefined) return undefined;
  const onPage =
    definition.pages
      .find(({ id }) => id === place.pageId)
      ?.sections.filter(({ id }) => id === place.sectionId) ?? [];
  if (onPage.length > 0) return onPage[place.occurrence];
  const elsewhere = sectionsWithId(definition, place.sectionId);
  return elsewhere.length === 1 &&
    sectionsWithId(from, place.sectionId).length === 1
    ? elsewhere[0]
    : undefined;
}

function hiddenInLanguage(
  section: PageSection | undefined,
  language: string,
): boolean {
  return section?.hiddenIn?.includes(language) ?? false;
}

/** A section's hidden languages as one comparable string, in any order. */
function hiddenLanguagesKey(section: PageSection | undefined): string {
  return JSON.stringify([...(section?.hiddenIn ?? [])].sort());
}

/**
 * `merged` with each section's hidden languages merged language by language
 * (#431). For each language, this tab's state is kept when this tab changed
 * it from the confirmed draft, or from the draft a running save was sent
 * from: "Hide in French" or "Show in French" (#300). Otherwise the incoming
 * revision's state is kept, so a hide or show saved in another tab is kept
 * too. A language is only hidden or shown, so when both tabs changed the
 * same language they agree, or this tab's later change wins for that one
 * language. A language the incoming revision removed from the site is
 * dropped (#376). A section this tab does not hold keeps what the merge
 * gave it.
 */
function withLocalSectionLanguages(
  merged: SiteDefinition,
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent: SiteDefinition | undefined,
): SiteDefinition {
  const available = merged.site.languages.available;
  return merged.pages.reduce((result, page) => {
    let changed = false;
    const sections = sectionPlaces(page).map(({ section, place }) => {
      const working = sectionAt(state.workingDefinition, place, merged);
      if (working === undefined) return section;
      const base = sectionAt(state.persistedDefinition, place, merged);
      const sentSection = sectionAt(sent, place, merged);
      const theirs = sectionAt(incoming, place, merged) ?? section;
      const changedHere = (language: string) =>
        hiddenInLanguage(working, language) !== hiddenInLanguage(base, language) ||
        (sent !== undefined &&
          hiddenInLanguage(working, language) !==
            hiddenInLanguage(sentSection, language));
      // This tab's order first, then the other tab's, so a list neither tab
      // changed keeps its stored order.
      const languages = [
        ...new Set([...(working.hiddenIn ?? []), ...(theirs.hiddenIn ?? [])]),
      ];
      const hiddenIn = languages.filter((language) =>
        changedHere(language)
          ? hiddenInLanguage(working, language)
          : hiddenInLanguage(theirs, language),
      );
      const ordered =
        languages.every((language) => !changedHere(language))
          ? [...(theirs.hiddenIn ?? [])]
          : hiddenIn;
      const { hiddenIn: _merged, ...rest } = section;
      const next = withSiteHiddenLanguages(
        (ordered.length === 0
          ? rest
          : { ...rest, hiddenIn: ordered }) as typeof section,
        available,
      );
      if (JSON.stringify(next.hiddenIn ?? []) === JSON.stringify(section.hiddenIn ?? [])) {
        return section;
      }
      changed = true;
      return next;
    });
    return changed ? replacePage(result, { ...page, sections }) : result;
  }, merged);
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
  return withLocalSectionLanguages(incoming, state, incoming, sent);
}

/**
 * Whether going back to `step` would remove a section whose hidden
 * languages another tab changed: the confirmed draft holds the section, the
 * step does not, and the incoming revision changed its languages (#431).
 * For example, the step comes from before this tab added the section and
 * saved it. The incoming list counts as changed when it differs from the
 * confirmed draft and from the draft a running save was sent from.
 */
function stepRemovesSectionChangedElsewhere(
  state: ContentEditorState,
  step: SiteDefinition,
  incoming: SiteDefinition,
  sent: SiteDefinition | undefined,
): boolean {
  return incoming.pages.some((page) =>
    sectionPlaces(page).some(({ section, place }) => {
      const base = sectionAt(state.persistedDefinition, place, incoming);
      if (base === undefined) return false;
      const list = hiddenLanguagesKey(section);
      const changedElsewhere =
        list !== hiddenLanguagesKey(base) &&
        (sent === undefined ||
          list !== hiddenLanguagesKey(sectionAt(sent, place, incoming)));
      return changedElsewhere && sectionAt(step, place, incoming) === undefined;
    }),
  );
}

/**
 * The conflicts between a draft and a revision saved elsewhere: page
 * structure first; text and translations only when the structure agrees.
 * The editor calls this same function before it applies another tab's
 * save, so it knows a conflict will lock the canvas (#462).
 */
export function concurrentConflicts(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
) {
  const compositionConflicts = concurrentCompositionConflicts(
    state,
    incoming,
    sent,
  );
  if (compositionConflicts.length > 0) {
    return {
      compositionConflicts,
      fieldConflicts: [],
      translationConflicts: [],
      hasConflict: true,
    };
  }
  const fieldConflicts = concurrentFieldConflicts(state, incoming, sent);
  const translationConflicts = concurrentTranslationConflicts(
    state,
    incoming,
    sent,
  );
  return {
    compositionConflicts,
    fieldConflicts,
    translationConflicts,
    hasConflict: fieldConflicts.length > 0 || translationConflicts.length > 0,
  };
}

/**
 * One undo or redo step merged onto a revision saved elsewhere, by the same
 * rule as the working draft: what the step differs by from the confirmed
 * draft is kept, and the rest comes from the revision. `null` when the step
 * conflicts with the revision, because going back to it would write over
 * the change saved elsewhere.
 */
function rebaseStep(
  state: ContentEditorState,
  step: SiteDefinition,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): SiteDefinition | null {
  // The step is merged as if it were the working draft.
  const stepState = { ...state, workingDefinition: step };
  if (
    concurrentConflicts(stepState, incoming, sent).hasConflict ||
    stepRemovesSectionChangedElsewhere(state, step, incoming, sent)
  ) {
    return null;
  }
  // Undo and Redo never bring back a value the merge left out, or a draft
  // that fails the save's final check (#525).
  const merged = mergeExternalRevision(stepState, incoming, sent);
  return merged.leftOut.length > 0 ||
    breaksFinalCheck(
      incoming,
      merged.definition,
      [],
      installedPageComponentRegistry,
    )
    ? null
    : merged.definition;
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

function mergeExternalRevision(
  state: ContentEditorState,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): Readonly<{
  definition: SiteDefinition;
  leftOut: ReadonlyArray<MergeRefusal>;
}> {
  const sentFields = fieldValues(sent);
  const persisted = new Map(
    editableFields(state.persistedDefinition).map((field) => [
      field.path,
      field.value,
    ]),
  );
  const workingFields = editableFields(state.workingDefinition);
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
      : editableFields(incoming);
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
  const structured = withLocalSectionLanguages(merged, state, incoming, sent);
  // The local values: each unsaved default-language text, then each unsaved
  // translation. The field list holds only default-language text, so the
  // French text the owner typed would otherwise be lost when another tab
  // saves (#299). As for that text, a translation that differs from the
  // draft a running save was sent from is a local change too (#326).
  const { written, cleared } = localTranslationChanges(state, sent);
  const locals: LocalValue[] = [
    ...workingFields
      .filter((field) => locallyDirtyPaths.has(field.path))
      .map((field): LocalValue => ({ kind: "field", field })),
    ...written.flatMap(({ language, path }): LocalValue[] => {
      // The local entry is written whole, with the English the owner
      // checked it against. With `setTranslation`, a "Still correct" made
      // against English B would be stored against the English C this
      // revision brings, and C was never checked (#300).
      // `written` comes from the working draft, so the entry is there.
      const entry = findTranslation(
        state.workingDefinition,
        language,
        path,
        installedPageComponentRegistry,
      );
      return entry === undefined
        ? []
        : [{ kind: "translation", language, path, entry }];
    }),
    // Clears come last, as a save takes a translation out after it writes.
    ...cleared.map(
      ({ language, path }): LocalValue => ({ kind: "cleared", language, path }),
    ),
  ];
  const context: LocalWriteContext = {
    state,
    incomingFields,
    locallyDirtyPaths,
  };
  // Each local value is written by its field's own rules, and the result is
  // judged once, as a save judges a batch (#525). In the normal case that
  // passes, and that is the only check.
  let first = structured;
  const refusedFirst: LocalValue[] = [];
  for (const local of locals) {
    const result = writeLocalValue(first, local, "step", context);
    if (result === null) refusedFirst.push(local);
    else first = result;
  }
  if (
    !breaksFinalCheck(incoming, first, [], installedPageComponentRegistry)
  ) {
    return {
      definition: first,
      leftOut: leftOutValues(first, refusedFirst, state.workingDefinition),
    };
  }
  // A local value no longer fits beside the other tab's save. Start again
  // from the other tab's draft and put each local value back with the rule
  // for one edit. A value refused in a pass is tried again in the next pass,
  // as long as a pass takes at least one more, so the order of the values
  // does not decide the result. The values still refused are left out: the
  // draft keeps the other tab's value for those fields, and passes the
  // final check.
  let current = structured;
  let pending = locals;
  for (;;) {
    const refused: LocalValue[] = [];
    for (const local of pending) {
      const result = writeLocalValue(current, local, "single", context);
      if (result === null) refused.push(local);
      else current = result;
    }
    const progressed = refused.length < pending.length;
    pending = refused;
    if (!progressed || pending.length === 0) break;
  }
  return {
    definition: current,
    leftOut: leftOutValues(current, pending, state.workingDefinition),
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
  const fields = editableFields(merged);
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

/** One unsaved local value that a merge writes onto another tab's save. */
type LocalValue =
  | Readonly<{
      kind: "field";
      field: ReturnType<typeof editableFields>[number];
    }>
  | Readonly<{
      kind: "translation";
      language: string;
      path: string;
      entry: Translation;
    }>
  /** A translation the owner took out, so the field shows its default text. */
  | Readonly<{ kind: "cleared"; language: string; path: string }>;

type LocalWriteContext = Readonly<{
  state: ContentEditorState;
  incomingFields: ReturnType<typeof editableFields>;
  locallyDirtyPaths: ReadonlySet<string>;
}>;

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

function serializedText(value: string | RichTextDocument): string {
  return typeof value === "string" ? value : serializeRichTextDocument(value);
}

/** A written local value as one field edit. */
function localEdit(
  local: Exclude<LocalValue, Readonly<{ kind: "cleared" }>>,
): SiteDefinitionEdit {
  if (local.kind === "field") return local.field;
  const { entry } = local;
  return {
    path: local.path,
    format: typeof entry.value === "string" ? "plainText" : "richText",
    value: serializedText(entry.value),
    language: local.language,
    basis: entry.basis === undefined ? null : serializedText(entry.basis),
  } as SiteDefinitionEdit;
}

/** The left-out values, each with the sentence the field check gives. */
function leftOutValues(
  definition: SiteDefinition,
  refused: ReadonlyArray<LocalValue>,
  before: SiteDefinition,
): ReadonlyArray<MergeRefusal> {
  const fieldsBefore = editableFields(before);
  return refused.map((local) => {
    // A cleared translation shows the default-language text, so its reason
    // is the one that text gets in that language. The owner sees an empty
    // field.
    const edit =
      local.kind === "cleared"
        ? editableFields(definition)
            .filter(({ path }) => path === local.path)
            .map((field) => ({ ...field, language: local.language }))[0]
        : localEdit(local);
    const language = local.kind === "field" ? undefined : local.language;
    const path = local.kind === "field" ? local.field.path : local.path;
    const field = fieldsBefore.find((candidate) => candidate.path === path);
    const pageId = field?.pageId;
    const pageName = before.pages.find(({ id }) => id === pageId)?.title;
    return {
      key: recoveryEditKey({ language, path }),
      path,
      ...(language === undefined ? {} : { language }),
      label: field?.label ?? path,
      ...(pageId === undefined ? {} : { pageId }),
      ...(pageName === undefined ? {} : { pageName }),
      text: local.kind === "cleared" ? "" : (edit?.value ?? ""),
      reason:
        (edit === undefined
          ? null
          : siteFieldEditRefusal(
              definition,
              edit,
              installedPageComponentRegistry,
            )) ?? "This text cannot be stored in this field.",
    };
  });
}

/**
 * `definition` with one local value written, or `null` when the field takes
 * it no more. With `"step"`, a default-language text is written by its
 * field's own rules only, and a translation as its entry, as before. With
 * `"single"`, each is judged by the rule for one edit, which runs the
 * save's final check.
 *
 * When the other tab's save took the field away, its section is put back,
 * so the owner still sees the text, and the other tab's values are written
 * into it again, only where they differ. The reducer reports the field as
 * a conflict.
 */
function writeLocalValue(
  definition: SiteDefinition,
  local: LocalValue,
  rule: "step" | "single",
  { state, incomingFields, locallyDirtyPaths }: LocalWriteContext,
): SiteDefinition | null {
  const registry = installedPageComponentRegistry;
  if (local.kind === "cleared") {
    // A clear is never refused by a field rule. By the rule for one edit,
    // it is taken only when the draft still passes the final check.
    const result = clearTranslation(definition, local.language, local.path);
    return rule === "step" ||
      !breaksFinalCheck(definition, result, [], registry)
      ? result
      : null;
  }
  const edit = localEdit(local);
  const write = (target: SiteDefinition): SiteDefinition | null => {
    if (rule === "single") return updateEditableSiteField(target, edit, registry);
    if (local.kind === "field") {
      return applyEditableSiteFieldStep(target, edit, registry);
    }
    try {
      return setTranslationEntry(
        target,
        local.language,
        local.path,
        local.entry,
        registry,
      );
    } catch {
      return null;
    }
  };
  const written = write(definition);
  if (written !== null) return written;
  const listed =
    local.kind === "field"
      ? editableFields(definition)
      : listTranslatableSiteFields(definition, registry);
  // The field is there and refuses the value.
  if (listed.some(({ path }) => path === edit.path)) return null;
  const restored = restoreLocalEditableOwner(
    definition,
    state.workingDefinition,
    edit.path,
    local.kind === "field"
      ? undefined
      : (target) => listTranslatableSiteFields(target, registry),
  );
  // Neither the field nor its section can come back, and the reducer
  // reports the field as a conflict. No recovery record keeps this text:
  // the field is in neither the stored draft nor the working draft. Only a
  // save attempt that was already sent holds it, until its answer comes.
  if (restored === null) return definition;
  if (local.kind === "translation") return write(restored) ?? restored;
  const restoredValues = new Map(
    editableFields(restored).map((field) => [field.path, field.value]),
  );
  const withIncoming = incomingFields.reduce(
    (target, incomingField) =>
      locallyDirtyPaths.has(incomingField.path) ||
      restoredValues.get(incomingField.path) === incomingField.value
        ? target
        : (applyEditableSiteFieldStep(target, incomingField, registry) ??
          target),
    restored,
  );
  return write(withIncoming) ?? withIncoming;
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
      const {
        compositionConflicts,
        fieldConflicts,
        translationConflicts,
        hasConflict,
      } = concurrentConflicts(state, action.definition, action.sent);
      const status = hasConflict ? "conflict" : state.status;
      // A conflict stops the editor until "Reload latest", so its history is
      // cleared, as before. A merge without a conflict keeps every step it
      // can (#339).
      const merged = mergeExternalRevision(
        state,
        action.definition,
        action.sent,
      );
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
