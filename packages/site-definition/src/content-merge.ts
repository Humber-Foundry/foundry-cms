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
  pruneTranslations,
  setTranslationEntry,
  translationChanges,
  translationOfField,
} from "./languages";
import type { PageComponentField, PageComponentRegistry } from "./page-component-registry";
import { findPageById, pageFieldPath, replacePage } from "./pages";
import { serializeRichTextDocument, type RichTextDocument } from "./rich-text";
import { projectedItemIdPattern } from "./site-definition-projection.mjs";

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
  /**
   * The values that earlier merges left out (#547). The working draft holds
   * the other tab's value there, not the Owner's, so the sent draft does not
   * make it a local change: it is compared with the stored draft only.
   */
  leftOut?: ReadonlyArray<Readonly<{ path: string; language?: string }>>;
}>;

/**
 * The parts both sides changed in different ways. Page structure comes
 * first: text and translations are judged only when the structure agrees.
 * A part of a section that takes this tab's own copy is named also beside
 * a structure conflict (#547).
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
  drafts: ContentMergeDrafts,
  read: (definition: SiteDefinition) => ReadonlyMap<string, unknown>,
  withIncoming = true,
) {
  const { base, sent, working, incoming } = drafts;
  const [stored, ours] = [read(base), read(working)];
  const sentParts = sent === undefined ? stored : read(sent);
  const theirs = withIncoming ? read(incoming) : new Map<string, unknown>();
  // A value an earlier merge left out is compared with the stored draft only (#547).
  const leftOut = leftOutKeys(drafts);
  return {
    keys: [...new Set([...stored.keys(), ...ours.keys(), ...theirs.keys()])],
    at: (key: string): Sides => ({
      base: stored.get(key),
      sent: (leftOut.has(key) ? stored : sentParts).get(key),
      working: ours.get(key),
      incoming: theirs.get(key),
    }),
  };
}

/** The keys of the values that earlier merges left out, as the part tables key them. */
function leftOutKeys({ leftOut = [] }: ContentMergeDrafts): ReadonlySet<string> {
  return new Set(
    leftOut.map(({ path, language }) =>
      language === undefined ? path : translationKey(language, path),
    ),
  );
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

/** Where a value of a registered section is: its page, its section, and the steps in `props`. */
type PropPlace = Readonly<{ pageId: string; sectionId: string; steps: ReadonlyArray<string> }>;
/** One photo, url, choice or link of a registered section (#547). */
type PropValue = PropPlace & Readonly<{ value: unknown }>;
/**
 * One list prop: its items, and their ids, or `null` when an id is missing or
 * repeated, or does not have the item id form.
 */
type PropList = PropPlace & Readonly<{ items: ReadonlyArray<unknown>; ids: string[] | null }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The values of each registered section that are not text, by the path the
 * text rule gives (editable-fields.ts): `<sectionId>.props.<key>`, a key
 * inside an object, and `<list>.<itemId>.<key>` in a list item (#547). A prop
 * with `editable: false` is never read, so it is never a local change. Each
 * list is listed too, with its item ids.
 */
function registeredSectionValues(definition: SiteDefinition, registry: PageComponentRegistry) {
  const values = new Map<string, PropValue>();
  const lists = new Map<string, PropList>();
  type At = PropPlace & Readonly<{ path: string }>;
  const walk = (
    fields: Readonly<Record<string, PageComponentField>>,
    props: unknown,
    at: At,
  ): void => {
    for (const [key, field] of Object.entries(fields)) {
      if (field.editable === false || ["text", "textarea", "richText"].includes(field.control)) {
        continue;
      }
      const value = isRecord(props) ? props[key] : undefined;
      const next = { ...at, path: `${at.path}.${key}`, steps: [...at.steps, key] };
      if (field.control === "object") walk(field.fields, value, next);
      else if (field.control !== "array") values.set(next.path, { ...next, value });
      else {
        const items = Array.isArray(value) ? value : [];
        const ids = items.map((item) =>
          isRecord(item) && typeof item.id === "string" ? item.id : "",
        );
        const usable =
          ids.every((id) => projectedItemIdPattern.test(id)) && new Set(ids).size === ids.length;
        lists.set(next.path, { ...next, items, ids: usable ? ids : null });
        if (!usable) continue;
        items.forEach((item, index) => {
          const id = ids[index]!;
          walk(field.fields, item, {
            ...next,
            path: `${next.path}.${id}`,
            steps: [...next.steps, id],
          });
        });
      }
    }
  };
  for (const page of definition.pages) {
    for (const section of page.sections) {
      if (section.type !== "registered") continue;
      const registration = registry.components[section.component];
      if (registration === undefined) continue;
      walk(registration.fields, section.props, {
        pageId: page.id,
        sectionId: section.id,
        steps: [],
        path: pageFieldPath(page, `${section.id}.props`),
      });
    }
  }
  return { values, lists };
}

type SectionValues = ReturnType<typeof registeredSectionValues>;
// Each merge and each Undo step reads the same drafts again. The reader's
// result is kept for each registry and draft, as editableFieldBindings keeps
// its lists. A draft is never changed in place.
const valueReads = new WeakMap<PageComponentRegistry, WeakMap<SiteDefinition, SectionValues>>();

function sectionValuesOf(definition: SiteDefinition, registry: PageComponentRegistry) {
  const reads = valueReads.get(registry) ?? new WeakMap<SiteDefinition, SectionValues>();
  valueReads.set(registry, reads);
  const read = reads.get(definition) ?? registeredSectionValues(definition, registry);
  reads.set(definition, read);
  return read;
}

/**
 * The values of the registered sections in each draft, as parts (#547).
 * Each value is one part. Each list is an item set and an order, by item id:
 * each item is one part, and the order of the items every draft holds is one
 * part at the list's path. When any draft has an item with no usable id, or
 * a repeated id, the list is one part at its path, compared whole.
 */
function propTable(drafts: ContentMergeDrafts) {
  const definitions = [drafts.base, drafts.sent ?? drafts.base, drafts.working, drafts.incoming];
  const found = definitions.map((definition) => sectionValuesOf(definition, drafts.registry));
  const parts = found.map(
    ({ values }) =>
      new Map(
        [...values].map(([path, { value }]) => [
          path,
          typeof value === "object" ? canonicalJson(value) : value,
        ]),
      ),
  );
  const whole = new Set<string>();
  for (const path of new Set(found.flatMap(({ lists }) => [...lists.keys()]))) {
    const lists = found.map(({ lists }) => lists.get(path));
    if (lists.some((list) => list?.ids === null)) {
      whole.add(path);
      parts.forEach((part, side) => {
        for (const key of part.keys()) if (key.startsWith(`${path}.`)) part.delete(key);
        const list = lists[side];
        part.set(path, list === undefined ? undefined : canonicalJson(list.items));
      });
      continue;
    }
    const held = lists.flatMap((list) => (list === undefined ? [] : [list.ids!]));
    const inBase = new Set(lists[0]?.ids ?? []);
    parts.forEach((part, side) => {
      const ids = lists[side]?.ids;
      const common = ids?.filter((id) => held.every((other) => other.includes(id)));
      part.set(path, common && JSON.stringify(common));
      // An item is `true` where it is. Where its list is gone, an item the
      // stored draft did not hold is `false`, so an item added on one side
      // and the list removed on the other are a conflict (#547).
      for (const id of new Set(held.flat())) {
        const gone = ids === undefined && !inBase.has(id) ? false : undefined;
        part.set(`${path}.${id}`, ids?.includes(id) || gone);
      }
    });
  }
  // A draft read twice, such as the stored draft when no save runs, gives the same parts.
  const byDraft = new Map(definitions.map((definition, side) => [definition, parts[side]!]));
  return {
    ...partTable(drafts, (definition) => byDraft.get(definition)!),
    working: found[2]!,
    incoming: found[3]!,
    whole,
  };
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
  // A photo, url, choice, link or list of a registered section is a field
  // too, at its path (#547).
  const fields = [
    ...changedOnBoth(partTable(drafts, (definition) => fieldValues(definition, drafts.registry))),
    ...changedOnBoth(propTable(drafts)),
  ].sort();
  const translations = changedOnBoth(
    partTable(drafts, (definition) => translationEntries(definition, drafts.registry)),
  ).map((key) => {
    const [language, path] = JSON.parse(key) as [string, string];
    return { language, path };
  });
  return { pages, fields, translations, hasConflict: fields.length > 0 || translations.length > 0 };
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
  const { owned, failed, ...merged } = mergedDraft(drafts, structure, pages.length > 0);
  const fields = [...new Set([...conflicts.fields, ...owned])].sort();
  const hasConflict = conflicts.hasConflict || failed;
  // A merged draft that fails the final check, with no conflict named, names
  // each page whose sections this tab changed, so the Owner knows which page
  // it is about (#543). With two such pages, one of them may not be the cause.
  const unnamed = failed && pages.length + fields.length + conflicts.translations.length === 0;
  const named = unnamed
    ? drafts.working.pages.filter(({ id }) => changedHere(structure.at(id)))
    : conflicts.pages;
  return { conflicts: { ...conflicts, pages: named, fields, hasConflict }, ...merged };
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
  return merged.failed ||
    merged.leftOut.length > 0 ||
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
): Omit<ContentMerge, "conflicts"> &
  Readonly<{ owned: ReadonlyArray<string>; failed: boolean }> {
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
  const owned = new Set<string>();
  const structured = withLocalProps(withLocalSectionLanguages(merged, drafts), drafts, owned);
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
    const leftOut = leftOutValues(first, refusedFirst, working, registry);
    // A section this tab owns is a conflict, even when no field is named.
    const failed = owned.size > 0;
    return { definition: first, leftOut, owned: ownedParts(drafts, owned), failed };
  }
  // The merged values that are not text must pass the final check too
  // (#547). A translation whose text the merge took away is taken out: it
  // is already a conflict. Each section the registry then refuses takes
  // this tab's own section.
  let repaired = structured;
  if (breaksFinalCheck(incoming, structured, [], registry)) {
    repaired = pruneTranslations(structured, registry);
    for (const section of repaired.pages.flatMap(({ sections }) => sections)) {
      if (section.type === "registered" && !registry.validate(section).ok) {
        repaired = withOwnSection(repaired, drafts, section.id, owned);
      }
    }
  }
  // A local value no longer fits beside the other tab's save. Start again
  // from the other tab's draft and put each local value back with the rule
  // for one edit, in passes, as long as a pass takes at least one more, so
  // the order of the values does not decide the result. The values still
  // refused are left out.
  let current = repaired;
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
  const leftOut = leftOutValues(current, pending, working, registry);
  // A section this tab owns, or a merged draft that still fails the final
  // check, is a conflict even when no field can be named for it.
  const failed = owned.size > 0 || breaksFinalCheck(incoming, current, [], registry);
  return { definition: current, leftOut, owned: ownedParts(drafts, owned), failed };
}

/**
 * `definition` with this tab's own copy of a section, on the page that
 * holds it now (#547). It replaces what the other tab saved there, so the
 * section is recorded in `owned`, and its changed parts are conflicts.
 */
function withOwnSection(
  definition: SiteDefinition,
  drafts: ContentMergeDrafts,
  sectionId: string,
  owned: Set<string>,
): SiteDefinition {
  owned.add(sectionId);
  const own = drafts.working.pages
    .flatMap(({ sections }) => sections)
    .find(({ id }) => id === sectionId);
  return {
    ...definition,
    pages: definition.pages.map((page) => ({
      ...page,
      sections: page.sections.map((section) =>
        section.id === sectionId && own !== undefined ? own : section,
      ),
    })),
  };
}

/**
 * The conflicts for the sections given this tab's own copy (#547): each
 * list of these sections that either side changed. Only when none of these
 * sections has such a list, each changed value instead. So a section with
 * only a changed value is not named beside another section's list; the
 * conflict is there all the same. The result is never empty when `owned`
 * is not: a section the registry refuses differs from both valid sides, so
 * a value or list in it changed, and a moved section is given this tab's
 * copy only for a value this tab changed.
 */
function ownedParts(drafts: ContentMergeDrafts, owned: ReadonlySet<string>): string[] {
  if (owned.size === 0) return [];
  const table = propTable(drafts);
  // A part is read where the stored draft holds it. A change of the other
  // tab counts only where the other tab's draft holds that list or value, so
  // a moved section is named by what this tab changed, on its old path.
  const changed = ([path, place]: readonly [string, PropPlace]) => {
    const whole = table.at(path);
    if (!owned.has(place.sectionId) || whole.base === undefined) return false;
    return table.keys.some((key) => {
      const sides = table.at(key);
      const under = key === path || key.startsWith(`${path}.`);
      const theirs = whole.incoming !== undefined && sides.incoming !== sides.base;
      return under && (changedHere(sides) || theirs);
    });
  };
  const sides = [table.working, table.incoming];
  const lists = sides.flatMap(({ lists }) => [...lists].filter(changed));
  const parts =
    lists.length > 0 ? lists : sides.flatMap(({ values }) => [...values].filter(changed));
  return [...new Set(parts.map(([path]) => path))];
}

/**
 * `definition` with each photo, url, choice, link and list of a registered
 * section that the Owner changed (#547). A section the other tab removed, on
 * a page that stays, is put back first (the put-back rule). A changed list
 * holds the items each side kept, in the order of the side that changed the
 * order. Each item only one side holds goes after the item before it on that
 * side, the other tab's first.
 */
function withLocalProps(
  definition: SiteDefinition,
  drafts: ContentMergeDrafts,
  owned: Set<string>,
): SiteDefinition {
  const table = propTable(drafts);
  const changed = table.keys.filter((key) => changedHere(table.at(key)));
  const { values, lists } = table.working;
  let result = definition;
  for (const key of changed) {
    const place =
      values.get(key) ?? lists.get(key) ?? lists.get(key.slice(0, key.lastIndexOf(".")));
    const page = place && findPageById(result, place.pageId);
    if (page === undefined || page.sections.some(({ id }) => id === place!.sectionId)) continue;
    // The other tab moved the section to another page: this tab's own
    // section takes its place there, so a section id stays unique (#547).
    // This holds also when this tab only took a value or an item out.
    if (result.pages.some(({ sections }) => sections.some(({ id }) => id === place!.sectionId))) {
      result = withOwnSection(result, drafts, place!.sectionId, owned);
      continue;
    }
    // Only a value the Owner set brings its section back, not one the Owner took out.
    if (table.at(key).working === undefined) continue;
    const sections = findPageById(drafts.working, place!.pageId)!.sections;
    const at = sections.findIndex(({ id }) => id === place!.sectionId);
    result = replacePage(result, {
      ...page,
      sections: withPutBack(page.sections, sections[at]!, at),
    });
  }
  for (const [path, list] of lists) {
    const theirs = table.incoming.lists.get(path);
    const listChanged = changed.some((key) => key === path || key.startsWith(`${path}.`));
    if (theirs === undefined || !listChanged) continue;
    const items = table.whole.has(path) ? list.items : mergedItems(path, list, theirs, table);
    result = withPropValue(result, list, items);
  }
  for (const key of changed) {
    const local = values.get(key);
    if (local !== undefined && local.value !== undefined) {
      result = withPropValue(result, local, local.value);
    }
  }
  return result;
}

/**
 * The items of a changed list, in order. Each item is the one the other
 * tab's draft holds, or the Owner's when only the Owner's draft holds it.
 */
function mergedItems(
  path: string,
  mine: PropList,
  theirs: PropList,
  table: ReturnType<typeof propTable>,
) {
  const kept = (id: string) => {
    const sides = table.at(`${path}.${id}`);
    return (changedHere(sides) ? sides.working : sides.incoming) === true;
  };
  const [own, other] = [mine.ids!, theirs.ids!];
  const ids = (changedHere(table.at(path)) ? own : other).filter(kept);
  for (const [source, owners] of [[other, false], [own, true]] as const) {
    source.forEach((id, index) => {
      if (ids.includes(id) || !kept(id)) return;
      const before = source
        .slice(0, index)
        .reverse()
        .find((candidate) => ids.includes(candidate));
      let at = before === undefined ? 0 : ids.indexOf(before) + 1;
      // The Owner's new item goes after the other tab's new items there.
      while (owners && at < ids.length && !own.includes(ids[at]!)) at += 1;
      ids.splice(at, 0, id);
    });
  }
  return ids.map((id) => theirs.items[other.indexOf(id)] ?? mine.items[own.indexOf(id)]);
}

/** `definition` with `value` at `place`. A step into a list names an item by its id. */
function withPropValue(
  definition: SiteDefinition,
  { pageId, sectionId, steps }: PropPlace,
  value: unknown,
) {
  const set = (target: unknown, [step, ...rest]: ReadonlyArray<string>): unknown => {
    if (step === undefined) return value;
    if (Array.isArray(target)) {
      return target.map((item) => (isRecord(item) && item.id === step ? set(item, rest) : item));
    }
    const record = isRecord(target) ? target : {};
    return { ...record, [step]: set(record[step], rest) };
  };
  const page = findPageById(definition, pageId);
  if (page === undefined) return definition;
  const sections = page.sections.map((section) =>
    section.id === sectionId && section.type === "registered"
      ? { ...section, props: set(section.props, steps) as typeof section.props }
      : section,
  );
  return replacePage(definition, { ...page, sections });
}

/**
 * The translations the Owner's draft changed against the stored draft, and
 * against the sent draft. Each language and path is listed once.
 */
function localTranslationChanges(drafts: ContentMergeDrafts) {
  const { base, sent, working } = drafts;
  // A value an earlier merge left out is compared with the stored draft only (#547).
  const leftOut = leftOutKeys(drafts);
  const kept = ({ language, path }: Readonly<{ language: string; path: string }>) =>
    !leftOut.has(translationKey(language, path));
  const sinceSent = ({ written, cleared }: TranslationChanges) => ({
    written: written.filter(kept),
    cleared: cleared.filter(kept),
  });
  const changes = [
    translationChanges(base, working),
    ...(sent === undefined ? [] : [sinceSent(translationChanges(sent, working))]),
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

type TranslationChanges = ReturnType<typeof translationChanges>;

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
