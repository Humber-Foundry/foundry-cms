/**
 * The content merge walk: the three-way merge of the Owner's draft with a
 * draft another tab saved, against the stored draft (ADR-0076).
 *
 * The walk takes plain drafts and the page component registry, so the
 * editor and the server can both call it. It reads each draft as a table of
 * parts, by stable id: the structure of each page, each default-language
 * field, and each translation. One rule decides, for each part, whether the
 * Owner changed it and whether both sides changed it.
 *
 * Three rules from before the walk stay:
 *
 * - Put-back. A field whose section the other tab removed, on a page that
 *   stays, and a navigation item, are put back and reported as a conflict.
 * - Base. The base is the stored draft and, while a save runs, the draft it
 *   was sent from too (#326).
 * - Final check. The merged draft is judged once. When it fails, the local
 *   values are put back one at a time, and the values still refused are
 *   left out (#525).
 */
import { canonicalJson } from "./canonical-json";
import { toPageCompositionIdentity } from "./component-composition";
import {
  applyEditableSiteFieldStep,
  breaksFinalCheck,
  listEditableSiteFields,
  listTranslatableSiteFields,
  siteFieldEditRefusal,
  updateEditableSiteField,
  type EditableSiteField,
  type SiteDefinitionEdit,
} from "./editable-fields";
import type { PageSection, SiteDefinition, SitePage, Translation } from "./index";
import {
  clearTranslation,
  findTranslation,
  setTranslationEntry,
  translationChanges,
  translationOfField,
} from "./languages";
import type { PageComponentRegistry } from "./page-component-registry";
import { findPageById, replacePage } from "./pages";
import { serializeRichTextDocument, type RichTextDocument } from "./rich-text";

/** The drafts of one merge, and the registry that lists their fields. */
export type ContentMergeDrafts = Readonly<{
  /** The stored draft: the base of the merge. */
  base: SiteDefinition;
  /**
   * The draft a running save was sent from. A value that differs from it is
   * a local change too, and an incoming value equal to it is not a change
   * made elsewhere (#326).
   */
  sent?: SiteDefinition;
  /** The Owner's draft, or an Undo or Redo step in its place. */
  working: SiteDefinition;
  /** The draft another tab saved. */
  incoming: SiteDefinition;
  registry: PageComponentRegistry;
}>;

/**
 * The parts both sides changed in different ways. Page structure comes
 * first: text and translations are judged only when the structure agrees.
 */
export type ContentMergeConflicts = Readonly<{
  pages: ReadonlyArray<SitePage>;
  fields: ReadonlyArray<string>;
  translations: ReadonlyArray<Readonly<{ language: string; path: string }>>;
  hasConflict: boolean;
}>;

/**
 * A local value that the merge leaves out, because it does not fit beside
 * the other tab's save (#525). The label, page id and page name come from
 * the Owner's draft before the merge.
 */
export type ContentMergeLeftOut = Readonly<{
  path: string;
  language?: string;
  label: string;
  pageId?: string;
  pageName?: string;
  text: string;
  reason: string;
}>;

/** The result of one merge: the conflicts, the merged draft and the left-out values. */
export type ContentMerge = Readonly<{
  conflicts: ContentMergeConflicts;
  definition: SiteDefinition;
  leftOut: ReadonlyArray<ContentMergeLeftOut>;
}>;

/** One part's value in each draft. With no save running, `sent` is `base`. */
type Sides = Readonly<{ base: unknown; sent: unknown; working: unknown; incoming: unknown }>;

/**
 * Whether the Owner changed the part: the working value differs from the
 * stored value or from the sent value. The Owner may have put back the
 * stored value while a save ran.
 */
function changedHere({ base, sent, working }: Sides): boolean {
  return working !== base || working !== sent;
}

/**
 * Whether both sides changed the part in different ways. An incoming value
 * equal to the stored or the sent value is not a change made elsewhere.
 */
function changedOnBothSides(sides: Sides): boolean {
  const { base, sent, working, incoming } = sides;
  return changedHere(sides) && incoming !== base && incoming !== sent && working !== incoming;
}

/**
 * One kind of part, read from each draft: every key, and the values at a
 * key. The incoming draft is read only when `withIncoming` is set, so a
 * merge with a structure conflict never lists the incoming fields.
 */
function partTable(
  { base, sent, working, incoming }: ContentMergeDrafts,
  read: (definition: SiteDefinition) => ReadonlyMap<string, unknown>,
  withIncoming = true,
) {
  const [stored, ours] = [read(base), read(working)];
  const sentParts = sent === undefined ? stored : read(sent);
  const theirs = withIncoming ? read(incoming) : new Map<string, unknown>();
  return {
    keys: [...new Set([...stored.keys(), ...ours.keys(), ...theirs.keys()])],
    at: (key: string): Sides => ({
      base: stored.get(key),
      sent: sentParts.get(key),
      working: ours.get(key),
      incoming: theirs.get(key),
    }),
  };
}

/** Each page's structure, by page id, as one comparable string. */
function pageStructures(definition: SiteDefinition, registry: PageComponentRegistry) {
  const structures = new Map<string, string>();
  for (const page of definition.pages) {
    if (!structures.has(page.id)) {
      structures.set(page.id, JSON.stringify(toPageCompositionIdentity(page, registry)));
    }
  }
  return structures;
}

/** Each default-language field's value, by path. */
function fieldValues(definition: SiteDefinition, registry: PageComponentRegistry) {
  return new Map(
    listEditableSiteFields(definition, registry).map(({ path, value }) => [path, value]),
  );
}

/** The key of one translation part. It sorts as the editor's recovery key. */
function translationKey(language: string, path: string): string {
  return JSON.stringify([language, path]);
}

/**
 * Each translation of each other language, by language and path, as one
 * comparable value: its text and its `basis` together, an absent basis
 * counted as a value (#391). A field with no translation reads as `null`.
 */
function translationEntries(definition: SiteDefinition, registry: PageComponentRegistry) {
  const { languages } = definition.site;
  // The field list is built once. Each translation is read from the field's
  // owner, so the list is not built again for each path.
  const fields = listTranslatableSiteFields(definition, registry);
  const entries = new Map<string, string | null>();
  for (const language of languages.available.filter((tag) => tag !== languages.default)) {
    for (const field of fields) {
      const entry = translationOfField(definition, field, language);
      entries.set(
        translationKey(language, field.path),
        entry === undefined
          ? null
          : canonicalJson({ value: entry.value, basis: entry.basis ?? null }),
      );
    }
  }
  return entries;
}

/** The structure table, and the Owner's pages whose structure conflicts. */
function structureConflicts(drafts: ContentMergeDrafts) {
  const structure = partTable(drafts, (definition) => pageStructures(definition, drafts.registry));
  const pages = [...new Set(drafts.working.pages.map(({ id }) => id))]
    .filter((pageId) => changedOnBothSides(structure.at(pageId)))
    .map((pageId) => findPageById(drafts.working, pageId)!);
  return { structure, pages };
}

function conflictsOf(
  drafts: ContentMergeDrafts,
  pages: ReadonlyArray<SitePage>,
): ContentMergeConflicts {
  if (pages.length > 0) return { pages, fields: [], translations: [], hasConflict: true };
  const changedOnBoth = (table: ReturnType<typeof partTable>) =>
    table.keys.filter((key) => changedOnBothSides(table.at(key))).sort();
  const fields = changedOnBoth(
    partTable(drafts, (definition) => fieldValues(definition, drafts.registry)),
  );
  const translations = changedOnBoth(
    partTable(drafts, (definition) => translationEntries(definition, drafts.registry)),
  ).map((key) => {
    const [language, path] = JSON.parse(key) as [string, string];
    return { language, path };
  });
  return { pages, fields, translations, hasConflict: fields.length > 0 || translations.length > 0 };
}

/** The conflicts between the Owner's draft and the other tab's save. */
export function contentMergeConflicts(drafts: ContentMergeDrafts): ContentMergeConflicts {
  return conflictsOf(drafts, structureConflicts(drafts).pages);
}

/**
 * The Owner's draft merged onto the other tab's save. Each part the Owner
 * changed is kept, and every other part comes from the other tab's save.
 * The merge runs also when there is a conflict, so the editor can show the
 * Owner's values beside it.
 */
export function mergeContent(drafts: ContentMergeDrafts): ContentMerge {
  const { structure, pages } = structureConflicts(drafts);
  const conflicts = conflictsOf(drafts, pages);
  return { conflicts, ...mergedDraft(drafts, structure, pages.length > 0) };
}

/**
 * One Undo or Redo step merged onto the other tab's save, by the same rule
 * as the Owner's draft. `null` when the step must be dropped: it conflicts
 * with the other tab's save, it would remove a section whose hidden
 * languages the other tab changed, the merge leaves a value out, or the
 * merged step fails the final check (#525).
 */
export function mergeContentStep(drafts: ContentMergeDrafts): SiteDefinition | null {
  const { structure, pages } = structureConflicts(drafts);
  if (
    conflictsOf(drafts, pages).hasConflict ||
    stepRemovesSectionChangedElsewhere(drafts)
  ) {
    return null;
  }
  const merged = mergedDraft(drafts, structure, false);
  return merged.leftOut.length > 0 ||
    breaksFinalCheck(drafts.incoming, merged.definition, [], drafts.registry)
    ? null
    : merged.definition;
}

/**
 * The hidden-language merge alone, onto the incoming draft (#431). Tests use
 * it for drafts that cannot reach the whole merge.
 */
export function mergeHiddenLanguages(drafts: ContentMergeDrafts): SiteDefinition {
  return withLocalSectionLanguages(drafts.incoming, drafts);
}

function mergedDraft(
  drafts: ContentMergeDrafts,
  structure: ReturnType<typeof partTable>,
  structureConflict: boolean,
): Omit<ContentMerge, "conflicts"> {
  const { working, incoming, registry } = drafts;
  const fieldTable = partTable(drafts, (definition) => fieldValues(definition, registry), false);
  const workingFields = listEditableSiteFields(working, registry);
  const locallyDirtyPaths = new Set(
    workingFields.filter(({ path }) => changedHere(fieldTable.at(path))).map(({ path }) => path),
  );
  // An unsaved structural change is kept on whichever page it was made on.
  // Each page's sections are matched within that page alone, so the order the
  // Owner set on one page is never written onto another. A page the Owner did
  // not restructure takes the incoming order.
  const merged = working.pages.reduce((definition, workingPage) => {
    if (!changedHere(structure.at(workingPage.id))) return definition;
    const incomingPage = definition.pages.find(({ id }) => id === workingPage.id);
    if (incomingPage === undefined) return definition;
    const incomingSections = new Map(
      incomingPage.sections.map((section) => [`${section.type}:${section.id}`, section]),
    );
    return replacePage(definition, {
      ...incomingPage,
      sections: workingPage.sections.map(
        (section) => incomingSections.get(`${section.type}:${section.id}`) ?? section,
      ),
    });
  }, incoming);
  const structured = withLocalSectionLanguages(merged, drafts);
  // The local values: each unsaved default-language text, then each unsaved
  // translation, then each translation the Owner took out. Clears come last,
  // as a save takes a translation out after it writes (#299, #326). A
  // translation is written whole, with the English the Owner checked it
  // against, so a "Still correct" never moves onto English it was not
  // checked against (#300).
  const { written, cleared } = localTranslationChanges(drafts);
  const locals: LocalValue[] = [
    ...workingFields
      .filter(({ path }) => locallyDirtyPaths.has(path))
      .map((field): LocalValue => ({ kind: "field", field })),
    ...written.flatMap(({ language, path }): LocalValue[] => {
      const entry = findTranslation(working, language, path, registry);
      return entry === undefined ? [] : [{ kind: "translation", language, path, entry }];
    }),
    ...cleared.map(({ language, path }): LocalValue => ({ kind: "cleared", language, path })),
  ];
  const incomingFields = structureConflict ? [] : listEditableSiteFields(incoming, registry);
  const context: LocalWriteContext = { working, incomingFields, locallyDirtyPaths, registry };
  // Each local value is written by its field's own rules, and the result is
  // judged once, as a save judges a batch (#525).
  let first = structured;
  const refusedFirst: LocalValue[] = [];
  for (const local of locals) {
    const result = writeLocalValue(first, local, "step", context);
    if (result === null) refusedFirst.push(local);
    else first = result;
  }
  if (!breaksFinalCheck(incoming, first, [], registry)) {
    return { definition: first, leftOut: leftOutValues(first, refusedFirst, working, registry) };
  }
  // A local value no longer fits beside the other tab's save. Start again
  // from the other tab's draft and put each local value back with the rule
  // for one edit, in passes, as long as a pass takes at least one more, so
  // the order of the values does not decide the result. The values still
  // refused are left out.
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
  return { definition: current, leftOut: leftOutValues(current, pending, working, registry) };
}

/**
 * The translations the Owner's draft changed against the stored draft, and
 * against the sent draft. Each language and path is listed once.
 */
function localTranslationChanges({ base, sent, working }: ContentMergeDrafts) {
  const changes = [
    translationChanges(base, working),
    ...(sent === undefined ? [] : [translationChanges(sent, working)]),
  ];
  const once = <Change extends Readonly<{ language: string; path: string }>>(
    list: ReadonlyArray<Change>,
  ) => [
    ...new Map(
      list.map((change) => [translationKey(change.language, change.path), change]),
    ).values(),
  ];
  return {
    written: once(changes.flatMap((change) => change.written)),
    cleared: once(changes.flatMap((change) => change.cleared)),
  };
}

/** One unsaved local value that the merge writes onto the other tab's save. */
type LocalValue =
  | Readonly<{ kind: "field"; field: EditableSiteField }>
  | Readonly<{ kind: "translation"; language: string; path: string; entry: Translation }>
  /** A translation the Owner took out, so the field shows its default text. */
  | Readonly<{ kind: "cleared"; language: string; path: string }>;

type LocalWriteContext = Readonly<{
  working: SiteDefinition;
  incomingFields: ReadonlyArray<EditableSiteField>;
  locallyDirtyPaths: ReadonlySet<string>;
  registry: PageComponentRegistry;
}>;

function serializedText(value: string | RichTextDocument): string {
  return typeof value === "string" ? value : serializeRichTextDocument(value);
}

/** A written local value as one field edit. */
function localEdit(local: Exclude<LocalValue, Readonly<{ kind: "cleared" }>>): SiteDefinitionEdit {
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
  registry: PageComponentRegistry,
): ReadonlyArray<ContentMergeLeftOut> {
  const fieldsBefore = listEditableSiteFields(before, registry);
  return refused.map((local) => {
    // A cleared translation shows the default-language text, so its reason
    // is the one that text gets in that language. The Owner sees an empty
    // field.
    const edit =
      local.kind === "cleared"
        ? listEditableSiteFields(definition, registry)
            .filter(({ path }) => path === local.path)
            .map((field) => ({ ...field, language: local.language }))[0]
        : localEdit(local);
    const language = local.kind === "field" ? undefined : local.language;
    const path = local.kind === "field" ? local.field.path : local.path;
    const field = fieldsBefore.find((candidate) => candidate.path === path);
    const pageId = field?.pageId;
    const pageName = before.pages.find(({ id }) => id === pageId)?.title;
    return {
      path,
      ...(language === undefined ? {} : { language }),
      label: field?.label ?? path,
      ...(pageId === undefined ? {} : { pageId }),
      ...(pageName === undefined ? {} : { pageName }),
      text: local.kind === "cleared" ? "" : (edit?.value ?? ""),
      reason:
        (edit === undefined ? null : siteFieldEditRefusal(definition, edit, registry)) ??
        "This text cannot be stored in this field.",
    };
  });
}

/**
 * `definition` with one local value written, or `null` when the field takes
 * it no more. With `"step"`, a default-language text is written by its
 * field's own rules only, and a translation as its entry. With `"single"`,
 * each is judged by the rule for one edit, which runs the final check.
 *
 * When the other tab's save took the field away, its section is put back,
 * so the Owner still sees the text, and the other tab's values are written
 * into it again, only where they differ. The caller reports the field as a
 * conflict.
 */
function writeLocalValue(
  definition: SiteDefinition,
  local: LocalValue,
  rule: "step" | "single",
  { working, incomingFields, locallyDirtyPaths, registry }: LocalWriteContext,
): SiteDefinition | null {
  if (local.kind === "cleared") {
    // A clear is never refused by a field rule. By the rule for one edit,
    // it is taken only when the draft still passes the final check.
    const result = clearTranslation(definition, local.language, local.path);
    return rule === "step" || !breaksFinalCheck(definition, result, [], registry) ? result : null;
  }
  const edit = localEdit(local);
  const write = (target: SiteDefinition): SiteDefinition | null => {
    if (rule === "single") return updateEditableSiteField(target, edit, registry);
    if (local.kind === "field") return applyEditableSiteFieldStep(target, edit, registry);
    try {
      return setTranslationEntry(target, local.language, local.path, local.entry, registry);
    } catch {
      return null;
    }
  };
  const written = write(definition);
  if (written !== null) return written;
  const listFields = (target: SiteDefinition): ReadonlyArray<Readonly<{ path: string }>> =>
    local.kind === "field"
      ? listEditableSiteFields(target, registry)
      : listTranslatableSiteFields(target, registry);
  // The field is there and refuses the value.
  if (listFields(definition).some(({ path }) => path === edit.path)) return null;
  const restored = restoreLocalEditableOwner(definition, working, edit.path, listFields);
  // Neither the field nor its section can come back, and the caller reports
  // the field as a conflict.
  if (restored === null) return definition;
  if (local.kind === "translation") return write(restored) ?? restored;
  const restoredValues = fieldValues(restored, registry);
  const withIncoming = incomingFields.reduce(
    (target, incomingField) =>
      locallyDirtyPaths.has(incomingField.path) ||
      restoredValues.get(incomingField.path) === incomingField.value
        ? target
        : (applyEditableSiteFieldStep(target, incomingField, registry) ?? target),
    restored,
  );
  return write(withIncoming) ?? withIncoming;
}

/** The same definition with every page emptied of its sections. */
function withoutAnySections(definition: SiteDefinition): SiteDefinition {
  return { ...definition, pages: definition.pages.map((page) => ({ ...page, sections: [] })) };
}

/** `items` with `item` in place of the item with its id, or put in at `at`. */
function withPutBack<Item extends Readonly<{ id: string }>>(
  items: ReadonlyArray<Item>,
  item: Item,
  at: number,
): Item[] {
  const next = [...items];
  const index = next.findIndex(({ id }) => id === item.id);
  if (index >= 0) next[index] = item;
  else next.splice(Math.min(at, next.length), 0, item);
  return next;
}

/**
 * The put-back rule: one locally edited section, or navigation item, put
 * back into the incoming draft, on the page it was edited on. Every page is
 * searched, because the Owner may have edited a page they no longer look
 * at. `null` when the incoming draft no longer holds that page, or the path
 * names neither a section field nor a navigation label.
 */
function restoreLocalEditableOwner(
  definition: SiteDefinition,
  working: SiteDefinition,
  path: string,
  listFields: (definition: SiteDefinition) => ReadonlyArray<Readonly<{ path: string }>>,
): SiteDefinition | null {
  const empty = withoutAnySections(working);
  const baseFieldPaths = new Set(listFields(empty).map((field) => field.path));
  for (const workingPage of working.pages) {
    const at = workingPage.sections.findIndex((section) =>
      listFields(replacePage(empty, { ...workingPage, sections: [section] })).some(
        (field) => field.path === path && !baseFieldPaths.has(field.path),
      ),
    );
    if (at < 0) continue;
    const incomingPage = definition.pages.find(({ id }) => id === workingPage.id);
    if (incomingPage === undefined) return null;
    const sections = withPutBack(incomingPage.sections, workingPage.sections[at]!, at);
    return replacePage(definition, { ...incomingPage, sections });
  }
  const at = working.site.navigation.findIndex((item) => `${item.id}.label` === path);
  if (at < 0) return null;
  const navigation = withPutBack(definition.site.navigation, working.site.navigation[at]!, at);
  return { ...definition, site: { ...definition.site, navigation } };
}

/**
 * Where a section is: its page, its id, and how many sections with the same
 * id come before it on that page (#339).
 */
type SectionPlace = Readonly<{ pageId: string; sectionId: string; occurrence: number }>;

/** Each section of a page with its place on that page. */
function sectionPlaces(page: SitePage) {
  const seen = new Map<string, number>();
  return page.sections.map((section) => {
    const occurrence = seen.get(section.id) ?? 0;
    seen.set(section.id, occurrence + 1);
    return { section, place: { pageId: page.id, sectionId: section.id, occurrence } };
  });
}

/** Every section on the site with this id, in page order. */
function sectionsWithId(definition: SiteDefinition, sectionId: string): ReadonlyArray<PageSection> {
  return definition.pages.flatMap(({ sections }) => sections.filter(({ id }) => id === sectionId));
}

/**
 * The section at `place` in `definition`. `from` is the definition the place
 * was read from. A section that is not on that page is found by its id on
 * another page only when `from` and `definition` each hold that id once on
 * the whole site: then it is one section moved across pages (#431).
 */
function sectionAt(
  definition: SiteDefinition | undefined,
  place: SectionPlace,
  from: SiteDefinition,
): PageSection | undefined {
  if (definition === undefined) return undefined;
  const page = definition.pages.find(({ id }) => id === place.pageId);
  const onPage = page?.sections.filter(({ id }) => id === place.sectionId) ?? [];
  if (onPage.length > 0) return onPage[place.occurrence];
  const elsewhere = sectionsWithId(definition, place.sectionId);
  return elsewhere.length === 1 && sectionsWithId(from, place.sectionId).length === 1
    ? elsewhere[0]
    : undefined;
}

function hiddenInLanguage(section: PageSection | undefined, language: string): boolean {
  return section?.hiddenIn?.includes(language) ?? false;
}

/** A section's hidden languages as one comparable string, in any order. */
function hiddenLanguagesKey(section: PageSection | undefined): string {
  return JSON.stringify([...(section?.hiddenIn ?? [])].sort());
}

/**
 * `merged` with each section's hidden languages merged language by language
 * (#431). For each language, the Owner's state is kept when the Owner
 * changed it from the stored or the sent draft. Otherwise the incoming state
 * is kept. A language the incoming draft removed from the site is dropped
 * (#376). A section the Owner's draft does not hold keeps what the merge
 * gave it.
 */
function withLocalSectionLanguages(
  merged: SiteDefinition,
  { base, sent, working: workingDraft, incoming }: ContentMergeDrafts,
): SiteDefinition {
  const available = merged.site.languages.available;
  return merged.pages.reduce((result, page) => {
    let changed = false;
    const sections = sectionPlaces(page).map(({ section, place }) => {
      const working = sectionAt(workingDraft, place, merged);
      if (working === undefined) return section;
      const stored = sectionAt(base, place, merged);
      const sentSection = sectionAt(sent, place, merged);
      const theirs = sectionAt(incoming, place, merged) ?? section;
      const changedHiddenHere = (language: string) =>
        hiddenInLanguage(working, language) !== hiddenInLanguage(stored, language) ||
        (sent !== undefined &&
          hiddenInLanguage(working, language) !== hiddenInLanguage(sentSection, language));
      // The Owner's order first, then the other tab's, so a list neither tab
      // changed keeps its stored order.
      const languages = [...new Set([...(working.hiddenIn ?? []), ...(theirs.hiddenIn ?? [])])];
      const ordered = languages.every((language) => !changedHiddenHere(language))
        ? [...(theirs.hiddenIn ?? [])]
        : languages.filter((language) =>
            changedHiddenHere(language)
              ? hiddenInLanguage(working, language)
              : hiddenInLanguage(theirs, language),
          );
      const { hiddenIn: _merged, ...rest } = section;
      const next = withSiteHiddenLanguages(
        (ordered.length === 0 ? rest : { ...rest, hiddenIn: ordered }) as typeof section,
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
 * `section` with only the hidden languages `available` holds, given as
 * strings. Another tab can remove a language from the site (#376), and a
 * section may not be hidden in a language the site does not have. An empty
 * list is taken out. The merge and the editor's browser recovery both use
 * this one function.
 */
export function withSiteHiddenLanguages<Section extends object>(
  section: Section,
  available: ReadonlyArray<string>,
): Section {
  if (!("hiddenIn" in section)) return section;
  const { hiddenIn: listed, ...rest } = section as Section & { hiddenIn?: unknown };
  const kept = (Array.isArray(listed) ? (listed as unknown[]) : []).filter(
    (language): language is string => typeof language === "string" && available.includes(language),
  );
  return (kept.length === 0 ? rest : { ...rest, hiddenIn: kept }) as Section;
}

/**
 * Whether going back to the step would remove a section whose hidden
 * languages the other tab changed: the stored draft holds the section, the
 * step does not, and the incoming list differs from the stored and the sent
 * list (#431).
 */
function stepRemovesSectionChangedElsewhere({
  base,
  sent,
  working: step,
  incoming,
}: ContentMergeDrafts): boolean {
  return incoming.pages.some((page) =>
    sectionPlaces(page).some(({ section, place }) => {
      const stored = sectionAt(base, place, incoming);
      if (stored === undefined) return false;
      const list = hiddenLanguagesKey(section);
      const changedElsewhere =
        list !== hiddenLanguagesKey(stored) &&
        (sent === undefined || list !== hiddenLanguagesKey(sectionAt(sent, place, incoming)));
      return changedElsewhere && sectionAt(step, place, incoming) === undefined;
    }),
  );
}
