import {
  applyPageComposition,
  clearTranslation,
  findTranslation,
  listTranslatableSiteFields,
  parseSerializedRichTextDocument,
  blankTextRefusal,
  serializedRichTextHasNoVisibleText,
  siteFieldEditRefusal,
  translationBasisRefusal,
  translationChanges,
  translationOfField,
  updateEditableSiteField,
  createRichTextDocumentFromPlainText,
  createSerializedRichTextDocument,
  findPageByCompositionSlotId,
  findPageById,
  listEditableSiteFields,
  toPageComposition,
  type EditableSiteField,
  type PageComponentField,
  isPageCompositionSlotId,
  pageCompositionSlotId,
  pageFieldPath,
  projectedItemIdPattern,
  pruneTranslations,
  registeredPropValues,
  serializeRichTextDocument,
  toPageCompositionIdentity,
  withPropValue,
  withSiteHiddenLanguages,
  type PageSection,
  type SerializedRichTextDocument,
  type SiteDefinition,
  type SitePage,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";
import { canonicalJson } from "@humber-foundry/application";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { pageCompositionChanged } from "./page-composition-puck";
import { withNewListItemIds } from "./new-list-item-ids";

const staleEditRecoveryPrefix = "foundry-cms:stale-edit-recovery";
/**
 * The most edits one browser recovery record holds: a "Reload latest"
 * record or a browser outbox record. No write stores more. A stored record
 * with more is kept and is not read, so recovery stops and the edits stay
 * in storage (#343).
 */
export const maximumRecoveryEdits = 500;

type RecoveryStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

/**
 * One unsaved edit kept in browser storage until the server has it.
 *
 * `language` is absent for default-language text, as in every record written
 * before #299, so an old record still reads as default-language edits. A
 * French edit carries `language: "fr"`, and `value` and `baseValue` are the
 * French text after and before. `noTranslation` in either one means "no
 * translation", so a record can also say that a translation was taken out.
 *
 * `part: true` marks a photo, link, choice or list of a registered section
 * (#576). Its `path` is the field path form, `<section>.props.<key>`, and
 * `<list>.<itemId>.<key>` inside a list item. Its `value` is the value, or
 * the JSON of a whole list.
 */
export type StaleRecoveryEdit = SiteDefinitionEdit &
  Readonly<{ baseValue: string; part?: boolean }>;

/**
 * The value that stands for "this field has no translation" in a recovery
 * edit. No text the owner types can hold a NUL character.
 */
export const noTranslation = "\u0000no-translation";

/**
 * The key of a recovery edit: its path, and its language when it is not the
 * default language. An English and a French edit at one path are two edits,
 * so every merge and every conflict check uses this key, never the path
 * alone. An edit with no language is a default-language edit. The editor
 * never puts the default language on an edit, so a record holds one form.
 */
export function recoveryEditKey(
  edit: Readonly<{ path: string; language?: string }>,
): string {
  return edit.language === undefined
    ? edit.path
    : JSON.stringify([edit.language, edit.path]);
}

/** The path and language a `recoveryEditKey` key names. */
export function parseRecoveryEditKey(
  key: string,
): Readonly<{ path: string; language?: string }> {
  // A field path never starts with "[", so only a language key does.
  if (!key.startsWith("[")) return { path: key };
  const [language, path] = JSON.parse(key) as [string, string];
  return { language, path };
}

/**
 * A recovered translation edit with its `basis` checked by the same field
 * checks as the save (`translationBasisRefusal`, #391). A basis the field
 * refuses becomes `null`: the translation text is kept, and it is stored
 * with no basis, so the editor shows it as not checked yet. Any other edit
 * is returned as it is.
 */
export function withFieldCheckedBasis(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): StaleRecoveryEdit {
  if (
    typeof edit.basis !== "string" ||
    edit.language === undefined ||
    edit.language === definition.site.languages.default
  ) {
    return edit;
  }
  let refused: boolean;
  try {
    refused =
      translationBasisRefusal(
        definition,
        edit.language,
        edit.path,
        edit.format === "richText"
          ? parseSerializedRichTextDocument(edit.basis)
          : edit.basis,
        undefined,
        installedPageComponentRegistry,
      ) !== null;
  } catch {
    // A rich-text basis that does not parse is refused too.
    refused = true;
  }
  return refused ? { ...edit, basis: null } : edit;
}

/**
 * The sentence the recovery message adds when recovery took out a basis
 * the field refused (#391). Empty when it took out none.
 */
export function translationsToCheckNote(basisTakenOut: boolean): string {
  return basisTakenOut
    ? " One or more translations need checking: the text they were checked against no longer fits its field."
    : "";
}

/**
 * Put one recovered edit back into a draft, or `null` when it no longer fits.
 * A translation edit writes or takes out a translation and never changes the
 * default-language text. A basis the field refuses is taken out first
 * (`withFieldCheckedBasis`).
 */
export function applyRecoveryEdit(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): SiteDefinition | null {
  if (edit.part === true) return applyRecoveredPart(definition, edit);
  edit = withFieldCheckedBasis(definition, edit);
  if (
    edit.language !== undefined &&
    edit.language !== definition.site.languages.default &&
    edit.value === noTranslation
  ) {
    return clearTranslation(definition, edit.language, edit.path);
  }
  return updateEditableSiteField(
    definition,
    edit,
    installedPageComponentRegistry,
  );
}

/** Whether a recovery edit is a rich text with no visible text (#516). */
export function isBlankRichTextRecoveryEdit(edit: StaleRecoveryEdit): boolean {
  return (
    edit.format === "richText" &&
    edit.value !== noTranslation &&
    serializedRichTextHasNoVisibleText(edit.value)
  );
}

/**
 * Why the draft refuses a recovered rich text with no visible text, when
 * the field rule refuses it as a blank required text (#516), or `null` for
 * every other edit. The page cannot draw such a text. A browser recovery
 * record written before #516 can hold one. Nobody changed that text
 * elsewhere, so the editor does not offer it as a conflict: it leaves the
 * record, and the field says that it was not saved. Every other edit that
 * does not apply stays a conflict.
 */
export function blankRichTextRecoveryRefusal(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): string | null {
  if (!isBlankRichTextRecoveryEdit(edit)) return null;
  const refusal = siteFieldEditRefusal(
    definition,
    edit,
    installedPageComponentRegistry,
  );
  return refusal === blankTextRefusal ? refusal : null;
}

/**
 * Whether a stored save attempt sends a text that the blank rule refuses
 * (#516): the same rule that sets recovered blank texts aside
 * (`blankRichTextRecoveryRefusal`). A browser recovery record written
 * before records kept a list of newer edits can hold an attempt whose own
 * edits differ from the record's edits, so the editor reads the attempt's
 * edits too. Such an attempt is not sent again, because the server would
 * refuse it. The recovered draft is then saved as a new attempt.
 */
export function attemptSendsBlankText(
  definition: SiteDefinition,
  attemptBody: string,
): boolean {
  let body: unknown;
  try {
    body = JSON.parse(attemptBody);
  } catch {
    return false;
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("edits" in body) ||
    !Array.isArray(body.edits)
  ) {
    return false;
  }
  return body.edits.some((edit: unknown) => {
    if (
      typeof edit !== "object" ||
      edit === null ||
      !("path" in edit) ||
      typeof edit.path !== "string" ||
      !("value" in edit) ||
      typeof edit.value !== "string" ||
      !("format" in edit) ||
      edit.format !== "richText"
    ) {
      return false;
    }
    let value: SerializedRichTextDocument;
    try {
      value = createSerializedRichTextDocument(edit.value);
    } catch {
      // A text that does not parse is not a blank text, as in the blank
      // rule.
      return false;
    }
    return (
      blankRichTextRecoveryRefusal(definition, {
        path: edit.path,
        format: "richText",
        value,
        // The attempt keeps no base value. The blank rule does not read it.
        baseValue: "",
        ...("language" in edit && typeof edit.language === "string"
          ? { language: edit.language }
          : {}),
      }) !== null
    );
  });
}

/**
 * A recovered rich text with no visible text that the draft refused, and
 * why (#516). It is not a conflict, and it leaves the browser recovery
 * record.
 */
export type BlankRecoveredText = Readonly<{
  edit: StaleRecoveryEdit;
  reason: string;
}>;

/**
 * What happened to one recovered field edit (not a page composition) when
 * it went into the draft: the draft took it, or it is a blank rich text
 * that the editor sets aside (#516), or a choice that the site no longer
 * offers, which the editor names and sets aside (#576), or it is a conflict.
 */
export type RecoveredFieldEditOutcome =
  | Readonly<{ kind: "applied"; definition: SiteDefinition }>
  | Readonly<{ kind: "blank"; blank: BlankRecoveredText }>
  | Readonly<{ kind: "notOffered"; edit: StaleRecoveryEdit }>
  | Readonly<{ kind: "conflict" }>;

/**
 * Whether a recovered part is a choice that none of the field's options
 * holds: one the site no longer offers (#576). "Use my value" could never put
 * it in, so it is never a row, also when another tab changed the field. The
 * editor names it and sets it aside.
 */
export function choiceNotOffered(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): boolean {
  const field =
    edit.part === true
      ? recoveredPartPlace(definition, edit.path)?.field
      : undefined;
  return (
    field?.control === "select" &&
    !field.options.some(({ value }) => value === edit.value)
  );
}

/**
 * Puts one recovered field edit into the draft. Both recovery paths use
 * it: the browser recovery record of this workspace, and that of a stale
 * workspace.
 */
export function applyRecoveredFieldEdit(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): RecoveredFieldEditOutcome {
  const updated = applyRecoveryEdit(definition, edit);
  if (updated !== null) return { kind: "applied", definition: updated };
  // A choice that none of the field's options holds is one the site no
  // longer offers (#576). Any other refusal is a conflict.
  if (choiceNotOffered(definition, edit)) return { kind: "notOffered", edit };
  const reason = blankRichTextRecoveryRefusal(definition, edit);
  return reason === null
    ? { kind: "conflict" }
    : { kind: "blank", blank: { edit, reason } };
}

function translationText(value: unknown): string {
  return typeof value === "string"
    ? value
    : serializeRichTextDocument(value as Parameters<typeof serializeRichTextDocument>[0]);
}

/**
 * Whether `definition` already holds the `basis` a recovery edit carries:
 * the English the owner checked the French against (#300). An edit with no
 * basis has nothing more to compare. The comparison uses the stored form,
 * serialized rich text, never rendered text.
 */
export function recoveryBasisApplied(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): boolean {
  if (edit.basis === undefined || edit.language === undefined) return true;
  const translation = findTranslation(
    definition,
    edit.language,
    edit.path,
    installedPageComponentRegistry,
  );
  if (translation === undefined) return false;
  // `null`: the translation has no basis (#391).
  return translation.basis === undefined
    ? edit.basis === null
    : translationText(translation.basis) === edit.basis;
}

/**
 * The current value of every translation a recovery edit can name: for each
 * non-default language and each translatable field, the translation's text,
 * or `noTranslation`. A field that no longer exists has no entry, so its
 * edit reads as "missing".
 */
export function translationRecoveryValues(
  definition: SiteDefinition,
): Array<readonly [string, string]> {
  const { languages } = definition.site;
  const fields = listTranslatableSiteFields(
    definition,
    installedPageComponentRegistry,
  );
  return languages.available
    .filter((language) => language !== languages.default)
    .flatMap((language) =>
      fields.map((field) => {
        // The field is already found, so the field list is not built again.
        const translation = translationOfField(definition, field, language);
        return [
          recoveryEditKey({ path: field.path, language }),
          translation === undefined
            ? noTranslation
            : translationText(translation.value),
        ] as const;
      }),
    );
}

/**
 * Every default-language field of a draft, registered-section text included.
 * Each recovery source lists fields with this one function, so none of them
 * misses the text of a registered section (#343).
 */
export function recoveryFields(
  definition: SiteDefinition,
): ReadonlyArray<EditableSiteField> {
  return listEditableSiteFields(definition, installedPageComponentRegistry);
}

/**
 * The current value of every field a recovery edit can name: each
 * default-language field, registered-section text included, and each
 * translation under its language and path. Both recovery sources, the
 * browser outbox and the "Reload latest" record, compare with this one list,
 * so a registered text record is never read as "missing" (#343).
 */
export function recoveryFieldValues(
  definition: SiteDefinition,
): Array<readonly [string, string]> {
  return [
    ...recoveryFields(definition).map(
      (field) => [field.path, field.value] as const,
    ),
    ...translationRecoveryValues(definition),
    ...recoveryPartValues(definition),
  ];
}

/** The id of a list item, or `undefined`. */
const idOf = (item: unknown): unknown =>
  typeof item === "object" && item !== null && "id" in item
    ? item.id
    : undefined;
/** The parts of a draft's registered sections, read once for each draft. */
const propsOf = (definition: SiteDefinition) =>
  registeredPropValues(definition, installedPageComponentRegistry);

/**
 * Each part of a draft as recovery stores it, by its path (#576): a value
 * as it is, and a list as the JSON of its items.
 */
function partTexts(definition: SiteDefinition): Map<string, string> {
  const { values, lists } = propsOf(definition);
  return new Map([
    ...[...values].map(([path, { value }]) => [path, partText(value)] as const),
    ...[...lists].map(([path, { items }]) => [path, partText(items)] as const),
  ]);
}

function partText(value: unknown): string {
  return typeof value === "string" ? value : canonicalJson(value ?? null);
}

/**
 * A part as recovery compares it: a list whose items all have an id is
 * compared by the order of its ids, so another tab's text inside an item is
 * not a conflict. Every other part is compared whole (#576). The ids follow
 * the merge's rule for a list it reads inside: well formed and unique. The
 * merge reads no text inside any other list, so only the whole list can
 * carry a changed text there.
 */
function comparablePart(text: string): string {
  try {
    const items: unknown = JSON.parse(text);
    const ids = Array.isArray(items) ? items.map(idOf) : [];
    if (
      ids.length > 0 &&
      ids.every(
        (id) => typeof id === "string" && projectedItemIdPattern.test(id),
      ) &&
      new Set(ids).size === ids.length
    ) {
      return JSON.stringify(ids);
    }
  } catch {
    // A photo, link or choice is not JSON.
  }
  return text;
}

/** The comparable value of each part of a draft, by its path (#576). */
function recoveryPartValues(definition: SiteDefinition) {
  return [...partTexts(definition)].map(
    ([path, text]) => [path, comparablePart(text)] as const,
  );
}

/**
 * `definition` with a recovered part (#576), or `null` when the section
 * check refuses it. A list keeps the Owner's items in the Owner's order,
 * each as the draft holds it when the draft has that item, so another tab's
 * text inside an item stays.
 */
function applyRecoveredPart(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
): SiteDefinition | null {
  const { values, lists } = propsOf(definition);
  const list = lists.get(edit.path);
  const place = list ?? values.get(edit.path);
  const field = recoveredPartPlace(definition, edit.path)?.field;
  if (place === undefined || field === undefined) return null;
  let value: unknown = edit.value;
  try {
    if (list !== undefined) {
      const held = new Map(list.items.map((item) => [idOf(item), item]));
      const items = (JSON.parse(edit.value) as unknown[]).map(
        (item) =>
          idOf(item) === undefined ? item : (held.get(idOf(item)) ?? item),
      );
      // An item stored with no id gets one, as "Add item" gives it.
      value = withNewListItemIds(place.sectionId, field, items);
    }
  } catch {
    return null;
  }
  // The translations of a list item the part takes out go with it, so the
  // recovered draft is the draft a normal removal stores after its save.
  const next = pruneTranslations(
    withPropValue(definition, place, value),
    installedPageComponentRegistry,
  );
  const section = findPageById(next, place.pageId)?.sections.find(
    ({ id }) => id === place.sectionId,
  );
  return installedPageComponentRegistry.validate(section).ok ? next : null;
}

/**
 * The field at a part path in `definition`, its page, the value the draft
 * holds there, and its name as the side panel names it (#576), such as
 * "Attention notes 1: Note paper". An item is named by its place in the
 * draft's list, and with no number when the list does not hold it.
 */
export function recoveredPartPlace(definition: SiteDefinition, path: string) {
  for (const page of definition.pages) {
    for (const section of page.sections) {
      const prefix = pageFieldPath(page, `${section.id}.props.`);
      if (section.type !== "registered" || !path.startsWith(prefix)) continue;
      const registration =
        installedPageComponentRegistry.components[section.component];
      let fields = registration?.fields ?? {};
      let field: PageComponentField | undefined;
      let value: unknown = section.props;
      const names: string[] = [];
      for (const step of path.slice(prefix.length).split(".")) {
        if (field?.control === "array") {
          const items: unknown[] = Array.isArray(value) ? value : [];
          const index = items.findIndex((item) => idOf(item) === step);
          names.push(index < 0 ? field.label : `${field.label} ${index + 1}`);
          [fields, field, value] = [field.fields, undefined, items[index]];
          continue;
        }
        if (field?.control === "object") {
          names.push(field.label);
          fields = field.fields;
        }
        field = Object.hasOwn(fields, step) ? fields[step] : undefined;
        value = (value as Record<string, unknown> | undefined)?.[step];
        if (field === undefined) return { page, name: noLongerOnSite };
      }
      if (field === undefined) return { page, name: noLongerOnSite };
      return { page, field, value, name: [...names, field.label].join(": ") };
    }
  }
  return undefined;
}

/** The name of a recovered field that the site no longer has (#576). */
export const noLongerOnSite = "A field that is no longer on the site";

/**
 * The translations `working` writes or takes out compared with `persisted`,
 * as recovery edits. The ordinary field edits carry only default-language
 * text, so without these a crash would lose the owner's French text.
 */
export function translationRecoveryEdits(
  persisted: SiteDefinition,
  working: SiteDefinition,
  base: SiteDefinition = persisted,
): StaleRecoveryEdit[] {
  const fields = new Map(
    listTranslatableSiteFields(working, installedPageComponentRegistry).map(
      (field) => [field.path, field],
    ),
  );
  const persistedFields = new Map(
    listTranslatableSiteFields(persisted, installedPageComponentRegistry).map(
      (field) => [field.path, field],
    ),
  );
  const earlier = (language: string, path: string): string => {
    const translation = findTranslation(
      base,
      language,
      path,
      installedPageComponentRegistry,
    );
    return translation === undefined
      ? noTranslation
      : translationText(translation.value);
  };
  const { written, cleared } = translationChanges(persisted, working);
  // The English the owner checked the French against (#300). Every record
  // of a written translation keeps it, because the record may be applied
  // after another tab saved different English. A record without it, written
  // before #300, is read against the English it is applied to.
  const recordedBasis = (
    language: string,
    path: string,
  ): Readonly<{ basis?: string | null }> => {
    const entry = findTranslation(working, language, path, installedPageComponentRegistry);
    if (entry === undefined) return {};
    // A translation with no basis is recorded with `null`, so it stays out
    // of date after recovery (#391).
    return {
      basis: entry.basis === undefined ? null : translationText(entry.basis),
    };
  };
  return [
    ...written.flatMap(({ language, path, value }): StaleRecoveryEdit[] => {
      const field = fields.get(path);
      if (field === undefined) return [];
      return [
        field.format === "richText"
          ? ({
              path,
              language,
              format: "richText",
              value: translationText(value) as never,
              baseValue: earlier(language, path),
              ...recordedBasis(language, path),
            } as StaleRecoveryEdit)
          : {
              path,
              language,
              format: "plainText",
              value: value as string,
              baseValue: earlier(language, path),
              ...recordedBasis(language, path),
            },
      ];
    }),
    ...cleared.map(({ language, path }): StaleRecoveryEdit => ({
      path,
      language,
      format:
        persistedFields.get(path)?.format === "richText"
          ? ("richText" as never)
          : "plainText",
      baseValue: earlier(language, path),
      value: noTranslation,
    }) as StaleRecoveryEdit),
  ];
}

/** The default-language field edits that turn `persisted` into `working`. */
export function changedFieldEdits(
  persisted: ReadonlyArray<EditableSiteField>,
  working: ReadonlyArray<EditableSiteField>,
): SiteDefinitionEdit[] {
  const persistedValues = new Map(
    persisted.map((field) => [field.path, field.value]),
  );
  return working
    .filter(
      (field) =>
        JSON.stringify(persistedValues.get(field.path)) !==
        JSON.stringify(field.value),
    )
    .map((field): SiteDefinitionEdit =>
      field.format === "richText"
        ? { path: field.path, format: "richText", value: field.value }
        : { path: field.path, format: "plainText", value: field.value },
    );
}

/**
 * The recovery edits that hold every unsaved change in `working`: one
 * structural record per changed page, the field edits those records do not
 * already carry, and each translation under its language and path.
 *
 * The field edits include the text of a registered section. A structural
 * record restores the sections a page holds and their order, and keeps the
 * text of a section the page already holds. So without its own field edit, a
 * change to registered text would be lost on recovery (#343).
 *
 * The editor keeps these in the browser, so a crash or "Reload latest" does
 * not lose the owner's work.
 *
 * `base` is the stored draft the owner started from. It is `persisted`
 * except during a conflict: then `persisted` is the draft saved elsewhere,
 * and the base must stay the draft from before it. Recovery offers a choice
 * only when the latest value differs from the base, so a base taken from
 * the draft saved elsewhere would put the owner's value back with no choice.
 */
export function draftRecoveryEdits(
  persisted: SiteDefinition,
  working: SiteDefinition,
  base: SiteDefinition = persisted,
): StaleRecoveryEdit[] {
  const baseFields = new Map(
    recoveryFields(base).map((field) => [field.path, field.value]),
  );
  const fieldEdits = changedFieldEdits(
    recoveryFields(persisted),
    recoveryFields(working),
  ).map(
    (edit): StaleRecoveryEdit => ({
      ...edit,
      baseValue: baseFields.get(edit.path) ?? "",
    }),
  );
  // One structural record per changed page, written under that page's own
  // slot id. A crash recovery reads the slot id back and restores each
  // change to the page it was made on.
  const compositionEdits: StaleRecoveryEdit[] = [];
  let keptFieldEdits = fieldEdits;
  for (const page of working.pages) {
    const persistedPage = findPageById(persisted, page.id);
    if (!pageCompositionChanged(persistedPage, page)) continue;
    const composition = toPageComposition(page);
    const basePage = findPageById(base, page.id);
    compositionEdits.push({
      path: composition.slotId,
      value: JSON.stringify(composition),
      baseValue: JSON.stringify(
        // A page this draft has but the stored one does not started empty,
        // so its whole structure is the change.
        basePage === undefined
          ? { slotId: composition.slotId, components: [] }
          : toPageComposition(basePage),
      ),
    });
    keptFieldEdits = excludeCompositionOwnedEdits(
      keptFieldEdits,
      page,
      composition.components.filter(
        (component) =>
          persistedPage === undefined ||
          !persistedPage.sections.some(({ id }) => id === component.id),
      ),
    );
  }
  return [
    ...compositionEdits,
    ...keptFieldEdits,
    // Each translation is kept under its language and path, so a crash
    // before the save does not lose the owner's French text (#299).
    ...translationRecoveryEdits(persisted, working, base),
  ];
}

export type StaleRecoveryConflict = StaleRecoveryEdit &
  Readonly<{
    currentValue: string | null;
    reason: "changed" | "missing";
  }>;

export type StaleRecoveryPointer = Readonly<{
  id: string;
  sourceWorkspaceId: string;
}>;

function upgradeLegacyStructuralRecoveryEdit(
  edit: StaleRecoveryEdit,
): StaleRecoveryEdit {
  if (
    !isPageCompositionSlotId(edit.path) ||
    edit.format === "richText"
  ) {
    return edit;
  }
  const upgradeComposition = (serialized: string): string => {
    try {
      const composition: unknown = JSON.parse(serialized);
      if (
        typeof composition !== "object" ||
        composition === null ||
        !("components" in composition) ||
        !Array.isArray(composition.components)
      ) {
        return serialized;
      }
      let changed = false;
      const components = composition.components.map((candidate) => {
        if (
          typeof candidate !== "object" ||
          candidate === null ||
          !("type" in candidate) ||
          candidate.type !== "callToAction" ||
          !("body" in candidate) ||
          typeof candidate.body !== "string"
        ) {
          return candidate;
        }
        changed = true;
        return {
          ...candidate,
          body: createRichTextDocumentFromPlainText(candidate.body),
        };
      });
      return changed
        ? JSON.stringify({ ...composition, components })
        : serialized;
    } catch {
      return serialized;
    }
  };
  const value = upgradeComposition(edit.value);
  const baseValue = upgradeComposition(edit.baseValue);
  return value === edit.value && baseValue === edit.baseValue
    ? edit
    : { ...edit, value, baseValue };
}

export function upgradeLegacyRichTextRecoveryEdit(
  edit: StaleRecoveryEdit,
  richTextPaths: ReadonlySet<string>,
): StaleRecoveryEdit {
  const structuralEdit = upgradeLegacyStructuralRecoveryEdit(edit);
  if (structuralEdit !== edit) {
    return structuralEdit;
  }
  // An edit with a language is newer than every legacy record, and its
  // value can be the "no translation" mark, which is not rich text.
  if (
    !richTextPaths.has(edit.path) ||
    edit.format !== undefined ||
    edit.language !== undefined
  ) {
    return edit;
  }
  const normalizeValue = (value: string) => {
    try {
      return createSerializedRichTextDocument(value);
    } catch {
      return serializeRichTextDocument(
        createRichTextDocumentFromPlainText(value),
      );
    }
  };
  return {
    path: edit.path,
    format: "richText",
    value: normalizeValue(edit.value),
    baseValue: normalizeValue(edit.baseValue),
  };
}

/**
 * The languages a section is hidden in, as the structure of a page compares
 * it: `{ hiddenIn }` when the list has a language, else nothing. "Hide in
 * French" changes only this list, so a recovery record must still see it
 * (#300).
 */
function languagesOf(section: object): Readonly<{ hiddenIn?: string[] }> {
  if (!("hiddenIn" in section) || !Array.isArray(section.hiddenIn)) return {};
  const languages = section.hiddenIn.filter(
    (language): language is string => typeof language === "string",
  );
  return languages.length === 0 ? {} : { hiddenIn: languages };
}

/**
 * One page's structure as browser recovery compares it: each section's id,
 * type and hidden languages, in order. `comparableRecoveryValue` gives the
 * same form for a stored structure record.
 */
export function recoveryCompositionIdentity(page: SitePage): string {
  const identity = toPageCompositionIdentity(page, installedPageComponentRegistry);
  return JSON.stringify({
    slotId: identity.slotId,
    components: identity.components.map((component, index) => ({
      ...component,
      ...languagesOf(page.sections[index]!),
    })),
  });
}

export function comparableRecoveryValue(edit: StaleRecoveryEdit): string {
  if (edit.part === true) return comparablePart(edit.value);
  if (!isPageCompositionSlotId(edit.path)) {
    return edit.value;
  }
  try {
    const composition: unknown = JSON.parse(edit.value);
    if (
      typeof composition !== "object" ||
      composition === null ||
      !("slotId" in composition) ||
      typeof composition.slotId !== "string" ||
      !("components" in composition) ||
      !Array.isArray(composition.components)
    ) {
      return edit.value;
    }
    const components = composition.components.map((component) => {
      if (
        typeof component !== "object" ||
        component === null ||
        !("id" in component) ||
        typeof component.id !== "string" ||
        !("type" in component) ||
        typeof component.type !== "string" ||
        (component.type === "registered" &&
          !("component" in component && typeof component.component === "string"))
      ) {
        throw new Error("invalid_component");
      }
      // The type `toPageCompositionIdentity` gives with the registry, so a
      // registered section is named by its component. Without this, a record
      // for a page that holds a registered section never matched the page
      // (#343).
      return {
        id: component.id,
        type: installedPageComponentRegistry.keyFor(component as PageSection),
        ...languagesOf(component),
      };
    });
    return JSON.stringify({
      slotId: composition.slotId,
      components,
    });
  } catch {
    return edit.value;
  }
}

export function comparableRecoveryBaseValue(
  edit: StaleRecoveryEdit,
): string {
  if (edit.part === true) return comparablePart(edit.baseValue);
  return isPageCompositionSlotId(edit.path)
    ? comparableRecoveryValue({
        path: edit.path,
        format: "plainText",
        value: edit.baseValue,
        baseValue: edit.baseValue,
      })
    : edit.baseValue;
}

export function applyStructuralRecovery(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
):
  | Readonly<{ ok: true; definition: SiteDefinition }>
  | Readonly<{ ok: false }> {
  // The record names its page through its own path, which is that page's
  // section slot id. Nothing else is stored, so a record written before a
  // reload, a page switch or a crash goes back to the page it was made on. A
  // record written when the CMS held one page carries `slot_home_sections` and
  // still resolves to the home page. See ADR-0032.
  const page = findPageByCompositionSlotId(definition, edit.path);
  // A record whose page this draft no longer holds is left for the caller to
  // report as a conflict. Restoring it onto some other page would move the
  // owner's sections to a page they never edited.
  if (page === undefined) {
    return { ok: false };
  }
  const recoveredEdit = upgradeLegacyStructuralRecoveryEdit(edit);
  try {
    const composition: unknown = JSON.parse(recoveredEdit.value);
    if (
      typeof composition !== "object" ||
      composition === null ||
      !("components" in composition) ||
      !Array.isArray(composition.components)
    ) {
      return { ok: false };
    }
    let baseComposition: unknown = null;
    let baseIds: ReadonlySet<string> | null = null;
    try {
      baseComposition = JSON.parse(recoveredEdit.baseValue);
    } catch {
      // Identity-only records from older editor sessions remain recoverable.
    }
    const targetIds = new Set(
      composition.components.flatMap((candidate) =>
        typeof candidate === "object" &&
        candidate !== null &&
        "id" in candidate &&
        typeof candidate.id === "string"
          ? [candidate.id]
          : [],
      ),
    );
    if (
      typeof baseComposition === "object" &&
      baseComposition !== null &&
      "components" in baseComposition &&
      Array.isArray(baseComposition.components)
    ) {
      const baseById = new Map(
        baseComposition.components.flatMap((candidate) =>
          typeof candidate === "object" &&
          candidate !== null &&
          "id" in candidate &&
          typeof candidate.id === "string"
            ? [[candidate.id, candidate] as const]
            : [],
        ),
      );
      baseIds = new Set(baseById.keys());
      for (const current of page.sections) {
        const base = baseById.get(current.id);
        if (
          base !== undefined &&
          !targetIds.has(current.id) &&
          canonicalJson(current) !== canonicalJson(base)
        ) {
          return { ok: false };
        }
      }
    } else if (page.sections.some(({ id }) => !targetIds.has(id))) {
      return { ok: false };
    }
    const currentById = new Map(
      page.sections.map((section) => [section.id, section]),
    );
    const mergedComposition = {
      ...composition,
      components: [
        ...composition.components.map((candidate) => {
          if (
            typeof candidate !== "object" ||
            candidate === null ||
            !("id" in candidate) ||
            typeof candidate.id !== "string" ||
            !("type" in candidate)
          ) {
            return candidate;
          }
          const { available } = definition.site.languages;
          const current = currentById.get(candidate.id);
          if (current === undefined || current.type !== candidate.type) {
            return withSiteHiddenLanguages(candidate, available);
          }
          // The current section keeps text saved elsewhere. Its hidden
          // languages are the record's, because the record holds the
          // owner's "Hide in French" (#300), less any language the site no
          // longer has.
          const { hiddenIn: _current, ...rest } = current;
          return withSiteHiddenLanguages(
            { ...rest, ...languagesOf(candidate) },
            available,
          );
        }),
        ...(baseIds === null
          ? []
          : page.sections.filter(
              ({ id }) => !baseIds.has(id) && !targetIds.has(id),
            )),
      ],
    };
    // A section new to the page may be one that a saved deletion removed.
    // Its original is in the stored revisions, which the save reads, so the
    // save judges it (ADR-0075). Every other check runs here.
    const result = applyPageComposition(
      definition,
      page,
      mergedComposition,
      installedPageComponentRegistry,
      { newSectionsJudgedBySave: true },
    );
    return result.ok
      ? { ok: true, definition: result.definition }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

export function resolveStructuralRecovery(
  definition: SiteDefinition,
  edit: StaleRecoveryEdit,
  currentValue: string | null,
):
  | Readonly<{ ok: true; definition: SiteDefinition }>
  | Readonly<{ ok: false; conflict: StaleRecoveryConflict }> {
  const result = applyStructuralRecovery(definition, edit);
  return result.ok
    ? result
    : {
        ok: false,
        conflict: {
          ...edit,
          currentValue,
          reason: "changed",
        },
      };
}

export function planStructuralFirstRecovery(
  definition: SiteDefinition,
  edits: ReadonlyArray<StaleRecoveryEdit>,
): Readonly<{
  orderedEdits: StaleRecoveryEdit[];
  destinationValues: ReadonlyMap<string, string>;
  projected: boolean;
}> {
  // Page records, then parts, a list before the values inside its items,
  // then texts (#576).
  const orderedEdits = [
    ...edits.filter(
      ({ path }) => isPageCompositionSlotId(path),
    ),
    ...edits
      .filter(({ part }) => part === true)
      .sort((first, second) => first.path.length - second.path.length),
    ...edits.filter(
      ({ path, part }) => !isPageCompositionSlotId(path) && part !== true,
    ),
  ];
  let projectedDefinition = definition;
  for (const edit of orderedEdits) {
    // A part whose base still stands is written, so a new list item, with
    // its text, is in the draft before its text is compared (#576).
    if (edit.part === true) {
      // Only this part's place is read, not every part of the site.
      const place = recoveredPartPlace(projectedDefinition, edit.path);
      const current =
        place?.field === undefined
          ? undefined
          : comparablePart(partText(place.value));
      const written =
        current === comparableRecoveryBaseValue(edit)
          ? applyRecoveredPart(projectedDefinition, edit)
          : null;
      projectedDefinition = written ?? projectedDefinition;
      continue;
    }
    const page = findPageByCompositionSlotId(projectedDefinition, edit.path);
    if (page === undefined) {
      continue;
    }
    if (recoveryCompositionIdentity(page) !== comparableRecoveryBaseValue(edit)) {
      continue;
    }
    const projected = applyStructuralRecovery(projectedDefinition, edit);
    if (projected.ok) {
      projectedDefinition = projected.definition;
    }
  }
  return {
    orderedEdits,
    // Every page offers its own structure, so a record made on one page is
    // compared with that page and never with another.
    destinationValues: new Map([
      ...recoveryFieldValues(projectedDefinition),
      // A part is compared with the draft before the projection, as a page
      // is. Only the parts inside a new list item come from the projection.
      ...recoveryPartValues(definition),
      ...definition.pages.map(
        (page) =>
          [pageCompositionSlotId(page), recoveryCompositionIdentity(page)] as const,
      ),
    ]),
    projected: projectedDefinition !== definition,
  };
}

/**
 * Drop the field records a structural record already carries.
 *
 * A section added in this session travels inside its page's structural record,
 * words and all, so keeping a separate record for each of its fields would
 * restore the same text twice. `page` is the page those sections are on, so
 * the field paths compared here carry that page's prefix. See ADR-0017.
 */
export function excludeCompositionOwnedEdits(
  edits: ReadonlyArray<StaleRecoveryEdit>,
  page: SitePage,
  components: ReadonlyArray<PageSection>,
): StaleRecoveryEdit[] {
  const componentIds = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "object" || value === null) {
      return;
    }
    for (const [key, nested] of Object.entries(value)) {
      if (key === "id" && typeof nested === "string") {
        componentIds.add(nested);
      } else {
        visit(nested);
      }
    }
  };
  visit(components);
  return edits.filter(({ path, language }) => {
    // A structural record carries default-language text only. A translation
    // of a new section's text is its own record.
    if (language !== undefined) return true;
    for (const id of componentIds) {
      if (path.startsWith(pageFieldPath(page, `${id}.`))) {
        return false;
      }
    }
    return true;
  });
}

/**
 * The sections of a stored page structure, or `null` when it is not one.
 * Only an object with a string `id` and a string `type` counts as a section.
 */
function storedCompositionSections(
  serialized: string,
): PageSection[] | null {
  try {
    const composition: unknown = JSON.parse(serialized);
    if (
      typeof composition !== "object" ||
      composition === null ||
      !("components" in composition) ||
      !Array.isArray(composition.components) ||
      !composition.components.every(
        (component: unknown) =>
          typeof component === "object" &&
          component !== null &&
          "id" in component &&
          typeof component.id === "string" &&
          "type" in component &&
          typeof component.type === "string",
      )
    ) {
      return null;
    }
    return composition.components as PageSection[];
  } catch {
    return null;
  }
}

/**
 * The recovery edits, with a field record for each text a structure record
 * changes in a registered section the page already holds.
 *
 * A structure record restores the sections of a page and their order, and
 * keeps the text of a section the page already holds. An editor before #343
 * kept the text of a registered section only inside the structure record. So
 * each such text gets its own field record here, and it is compared and
 * applied like any other field. A field record already in `edits` stays as it
 * is. `definition` is the draft the edits are recovered into: it names the
 * page of each structure record, and so the field paths.
 */
export function withFieldRecordsFromStructure(
  definition: SiteDefinition,
  edits: ReadonlyArray<StaleRecoveryEdit>,
): StaleRecoveryEdit[] {
  const keys = new Set(edits.map((edit) => recoveryEditKey(edit)));
  const added: StaleRecoveryEdit[] = [];
  for (const edit of edits) {
    if (!isPageCompositionSlotId(edit.path) || edit.language !== undefined) {
      continue;
    }
    const page = findPageByCompositionSlotId(definition, edit.path);
    if (page === undefined) continue;
    const record = upgradeLegacyStructuralRecoveryEdit(edit);
    const target = storedCompositionSections(record.value);
    const base = storedCompositionSections(record.baseValue);
    if (target === null || base === null) continue;
    const baseById = new Map(base.map((section) => [section.id, section]));
    // `definition` with only `section` on this page.
    const withOnly = (section: PageSection): SiteDefinition => ({
      ...definition,
      pages: definition.pages.map((candidate) =>
        candidate.id === page.id
          ? { ...candidate, sections: [section] }
          : candidate,
      ),
    });
    // The fields of one section, as the page would hold it, or `null` when
    // the field list cannot read the stored section.
    const fieldsOf = (section: PageSection) => {
      try {
        const prefix = pageFieldPath(page, `${section.id}.`);
        return recoveryFields(withOnly(section)).filter(({ path }) =>
          path.startsWith(prefix),
        );
      } catch {
        return null;
      }
    };
    // The parts of one section as recovery stores them, by path (#576).
    const partsOf = (section?: PageSection) =>
      section === undefined
        ? new Map<string, string>()
        : partTexts(withOnly(section));
    const sameAs = (section: PageSection, other: PageSection | undefined) =>
      other !== undefined &&
      installedPageComponentRegistry.keyFor(other) ===
        installedPageComponentRegistry.keyFor(section);
    for (const section of target) {
      if (section.type !== "registered") continue;
      const before = baseById.get(section.id);
      const held = sameAs(
        section,
        page.sections.find(({ id }) => id === section.id),
      );
      // The parts of a section the current page holds, as the same
      // component. A part the base does not hold has no base value (#576).
      if (held) {
        const earlier = partsOf(sameAs(section, before) ? before : undefined);
        for (const [path, value] of partsOf(section)) {
          const baseValue = earlier.get(path) ?? "";
          if (comparablePart(value) === comparablePart(baseValue)) continue;
          if (keys.has(path)) continue;
          keys.add(path);
          added.push({ path, value, baseValue, part: true });
        }
      }
      // Texts of a registered section both sides hold, as the same
      // component, or that the current page holds and the base does not
      // (#576). An editor before #343 kept a field record for the text of a
      // built-in section. A section the record adds travels whole inside
      // the structure record.
      if (before === undefined ? !held : !sameAs(section, before)) continue;
      const earlierFields = before === undefined ? [] : fieldsOf(before);
      const fields = fieldsOf(section);
      // A side the field list cannot read gives this section no records. The
      // structure record still reports it, and other sections go on.
      if (earlierFields === null || fields === null) continue;
      const earlier = new Map(
        earlierFields.map((field) => [field.path, field] as const),
      );
      for (const field of fields) {
        const previous = earlier.get(field.path);
        if (
          (previous !== undefined &&
            (previous.format !== field.format ||
              JSON.stringify(previous.value) ===
                JSON.stringify(field.value))) ||
          keys.has(field.path)
        ) {
          continue;
        }
        keys.add(field.path);
        // A list item the record adds has no earlier text, as in
        // `draftRecoveryEdits`.
        added.push({
          path: field.path,
          format: field.format,
          value: field.value,
          baseValue: previous?.value ?? "",
        } as StaleRecoveryEdit);
      }
    }
  }
  return [...edits, ...added];
}

/**
 * The conflicts, less each value inside a list item that the draft does not
 * hold when that list is itself a conflict. The list's own value carries the
 * item whole, so the value waits with it and is not a row (#576).
 */
export function withoutHeldListValues(
  conflicts: ReadonlyArray<StaleRecoveryConflict>,
): StaleRecoveryConflict[] {
  const lists = conflicts.filter(
    (list) => list.part === true && list.reason === "changed",
  );
  return conflicts.filter(
    ({ path, reason }) =>
      reason !== "missing" ||
      !lists.some((list) => path.startsWith(`${list.path}.`)),
  );
}

export function recoveryToForward(
  destinationIsStale: boolean,
  activeRecovery: StaleRecoveryPointer | undefined,
): StaleRecoveryPointer | undefined {
  return destinationIsStale ? activeRecovery : undefined;
}

function chainRecoveryEdit(
  earlier: StaleRecoveryEdit | undefined,
  current: StaleRecoveryEdit,
): StaleRecoveryEdit {
  const format = current.format ?? earlier?.format;
  return {
    ...current,
    ...(format === undefined ? {} : { format }),
    baseValue: earlier?.baseValue ?? current.baseValue,
  } as StaleRecoveryEdit;
}

export function mergeRecoverySources(
  ...sources: ReadonlyArray<ReadonlyArray<StaleRecoveryEdit>>
): StaleRecoveryEdit[] {
  const merged = new Map<string, StaleRecoveryEdit>();
  for (const source of sources) {
    for (const edit of source) {
      const key = recoveryEditKey(edit);
      const earlier = merged.get(key);
      merged.set(key, chainRecoveryEdit(earlier, edit));
    }
  }
  return [...merged.values()];
}

/**
 * The conflicts the owner must settle, after a recovery source adds its own.
 * The editor reads two sources after a reload, the browser outbox and the
 * "Reload latest" record, so one source must not replace the other's
 * conflicts. A conflict both report is listed once, as the later one says.
 */
export function addRecoveryConflicts(
  current: ReadonlyArray<StaleRecoveryConflict>,
  added: ReadonlyArray<StaleRecoveryConflict>,
): StaleRecoveryConflict[] {
  const addedKeys = new Set(added.map((conflict) => recoveryEditKey(conflict)));
  return [
    ...current.filter((conflict) => !addedKeys.has(recoveryEditKey(conflict))),
    ...added,
  ];
}

/**
 * `unresolvedKeys` holds the `recoveryEditKey` of each edit still in
 * conflict.
 */
export function mergeStaleRecoveryEdits(
  pending: ReadonlyArray<StaleRecoveryEdit>,
  current: ReadonlyArray<StaleRecoveryEdit>,
  unresolvedKeys: ReadonlySet<string>,
): StaleRecoveryEdit[] {
  const currentKeys = new Set(current.map((edit) => recoveryEditKey(edit)));
  const merged = new Map(
    pending
      .filter(
        (edit) =>
          currentKeys.has(recoveryEditKey(edit)) ||
          unresolvedKeys.has(recoveryEditKey(edit)),
      )
      .map((edit) => [recoveryEditKey(edit), edit] as const),
  );
  for (const edit of current) {
    const key = recoveryEditKey(edit);
    const earlier = merged.get(key);
    merged.set(key, chainRecoveryEdit(earlier, edit));
  }
  return [...merged.values()];
}

function recoveryKey(sourceWorkspaceId: string, recoveryId: string): string {
  return `${staleEditRecoveryPrefix}:${sourceWorkspaceId}:${recoveryId}`;
}

function isStaleRecoveryEdit(value: unknown): value is StaleRecoveryEdit {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    typeof value.path === "string" &&
    "value" in value &&
    typeof value.value === "string" &&
    "baseValue" in value &&
    typeof value.baseValue === "string" &&
    (!("language" in value) || typeof value.language === "string") &&
    // The English a French text was checked against (#300). A record
    // written before #300 has none. `null`: the translation has no basis
    // (#391).
    (!("basis" in value) ||
      typeof value.basis === "string" ||
      value.basis === null)
  );
}

function parseRecovery(encoded: string | null) {
  if (encoded === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(encoded);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "edits" in parsed &&
      Array.isArray(parsed.edits) &&
      parsed.edits.length > maximumRecoveryEdits
    ) {
      return "too_large" as const;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("sourceWorkspaceId" in parsed) ||
      typeof parsed.sourceWorkspaceId !== "string" ||
      !("edits" in parsed) ||
      !Array.isArray(parsed.edits) ||
      !parsed.edits.every(isStaleRecoveryEdit) ||
      new Set(
        (parsed.edits as StaleRecoveryEdit[]).map((edit) =>
          recoveryEditKey(edit),
        ),
      ).size !== parsed.edits.length
    ) {
      return null;
    }
    return {
      sourceWorkspaceId: parsed.sourceWorkspaceId,
      edits: parsed.edits as StaleRecoveryEdit[],
    };
  } catch {
    return null;
  }
}

export function preserveStaleEdits(
  storage: RecoveryStorage,
  recoveryId: string,
  sourceWorkspaceId: string,
  edits: ReadonlyArray<StaleRecoveryEdit>,
): boolean {
  // A record with more edits could not be read back, so the write is refused
  // and the record already stored stays.
  if (edits.length > maximumRecoveryEdits) {
    return false;
  }
  try {
    storage.setItem(
      recoveryKey(sourceWorkspaceId, recoveryId),
      JSON.stringify({ sourceWorkspaceId, edits }),
    );
    return true;
  } catch {
    return false;
  }
}

export function recoverStaleEdits(
  storage: RecoveryStorage,
  recoveryId: string,
  sourceWorkspaceId: string,
  destinationValues: ReadonlyMap<string, string>,
  richTextPaths: ReadonlySet<string> = new Set(),
  // The draft the edits are recovered into. With it, a structure record
  // written before #343 gives a field record for each text it changes, and
  // a check is "already applied" only when the draft holds its basis
  // (#300). The editor checks each edit again when it applies it, on the
  // draft the earlier edits made.
  destination?: SiteDefinition,
): Readonly<{
  available: boolean;
  recovered: StaleRecoveryEdit[];
  conflicts: StaleRecoveryConflict[];
}> {
  try {
    const key = recoveryKey(sourceWorkspaceId, recoveryId);
    const recovery = parseRecovery(storage.getItem(key));
    // A record with too many edits is kept, and recovery stops, so its edits
    // are not deleted.
    if (recovery === "too_large") {
      return { available: false, recovered: [], conflicts: [] };
    }
    if (
      recovery === null ||
      recovery.sourceWorkspaceId !== sourceWorkspaceId
    ) {
      storage.removeItem(key);
      return { available: true, recovered: [], conflicts: [] };
    }
    const recovered: StaleRecoveryEdit[] = [];
    const conflicts: StaleRecoveryConflict[] = [];
    const upgraded = recovery.edits.map((edit) =>
      upgradeLegacyRichTextRecoveryEdit(edit, richTextPaths),
    );
    for (const edit of destination === undefined
      ? upgraded
      : withFieldRecordsFromStructure(destination, upgraded)) {
      const currentValue = destinationValues.get(recoveryEditKey(edit));
      if (currentValue === undefined) {
        conflicts.push({ ...edit, currentValue: null, reason: "missing" });
      } else if (
        currentValue === comparableRecoveryValue(edit) &&
        (destination === undefined || recoveryBasisApplied(destination, edit))
      ) {
        continue;
      } else if (
        currentValue === comparableRecoveryBaseValue(edit) ||
        (destination !== undefined && choiceNotOffered(destination, edit))
      ) {
        // A choice the site no longer offers goes on, so the editor sets it
        // aside with its sentence (#576).
        recovered.push(edit);
      } else {
        conflicts.push({ ...edit, currentValue, reason: "changed" });
      }
    }
    return {
      available: true,
      recovered,
      conflicts: withoutHeldListValues(conflicts),
    };
  } catch {
    return { available: false, recovered: [], conflicts: [] };
  }
}

export function clearStaleEdits(
  storage: RecoveryStorage,
  recoveryId: string,
  sourceWorkspaceId: string,
): boolean {
  try {
    storage.removeItem(recoveryKey(sourceWorkspaceId, recoveryId));
    return true;
  } catch {
    return false;
  }
}

export function synchronizeStaleEdits(
  storage: RecoveryStorage,
  recoveryId: string,
  sourceWorkspaceId: string,
  edits: ReadonlyArray<StaleRecoveryEdit>,
): boolean {
  return edits.length === 0
    ? clearStaleEdits(storage, recoveryId, sourceWorkspaceId)
    : preserveStaleEdits(storage, recoveryId, sourceWorkspaceId, edits);
}

/**
 * Takes recovered edits out of a stale workspace's browser recovery record
 * at once, such as a rich text with no visible text (#516). The record's
 * other edits stay. An empty record is removed. The editor's own record sync does not
 * run again when nothing else changes, so without this the edits would
 * come back on every load. Returns the edits left, or `null` when the
 * storage could not be written.
 */
export function removeStaleRecoveryEdits(
  storage: RecoveryStorage,
  recoveryId: string,
  sourceWorkspaceId: string,
  pending: ReadonlyArray<StaleRecoveryEdit>,
  removed: ReadonlyArray<StaleRecoveryEdit>,
): StaleRecoveryEdit[] | null {
  const keys = new Set(removed.map((edit) => recoveryEditKey(edit)));
  const left = pending.filter((edit) => !keys.has(recoveryEditKey(edit)));
  return synchronizeStaleEdits(storage, recoveryId, sourceWorkspaceId, left)
    ? left
    : null;
}
