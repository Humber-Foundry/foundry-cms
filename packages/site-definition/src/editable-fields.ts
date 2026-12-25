import {
  parseSerializedRichTextDocument,
  richTextDocumentHasVisibleText,
  isSiteDefinition,
  serializeRichTextDocument,
  serializeRichTextToMarkdown,
  type BlogPostId,
  type PageSection,
  type RichTextDocument,
  type SeoMetadata,
  type SerializedRichTextDocument,
  type SiteDefinition,
  type SiteHref,
  type Translation,
  type TranslationText,
  type Translations,
} from "./index";
import { isSiteDefinitionWithPageComponents } from "./page-component-registry";
import {
  requireUniqueSectionIds,
  requireUniqueSectionIdsIfReadable,
} from "./section-ids";
import {
  designContract,
  designTokenFieldPath,
  designTokenValue,
  sectionVariantFieldPath,
  setDesignTokenValue,
  type DesignTokenKey,
} from "./design-tokens";
import {
  imageDescriptionHint,
  canonicalOriginMaxLength,
  canonicalOriginPattern,
  isOverMaxLength,
  maxLengthRefusal,
  normalizeCanonicalOrigin,
  seoDescriptionMaxLength,
  seoFieldHints,
  seoFieldRefusals,
  seoKeywordLimit,
  seoKeywordMaxLength,
  seoShareImageAltMaxLength,
  seoShareImageUrlMaxLength,
  seoShareImageUrlPattern,
  seoTitleMaxLength,
} from "./seo";
import {
  findPageById,
  homePageIndex,
  homePageSlug,
  pageFieldPath,
} from "./pages";
import {
  pageSlugSiteRefusal,
  pageSlugValueRefusal,
} from "./page-lifecycle";
import { projectedItemIdPattern } from "./site-definition-projection.mjs";
import type {
  PageComponentField,
  PageComponentRegistration,
  PageComponentRegistry,
} from "./page-component-registry";
import { parseSiteHref, siteHrefMailtoRefusal } from "./site-href";
import {
  isTranslationLanguage,
  setTranslation,
  setTranslationEntry,
} from "./languages";

/**
 * One field edit. `language` names the site language the text is in. Absent,
 * or the default language, means the edit writes the field itself. Another
 * site language means the edit writes the field's translation in that
 * language, with `basis` set to a copy of the current default-language text
 * (spec #291 section 4.6). Only a translatable field takes another language.
 */
export type SiteDefinitionEdit =
  | Readonly<{
      path: string;
      format?: "plainText";
      value: string;
      language?: string;
      /**
       * Only on a translation edit: the default-language text the owner
       * checked the translation against, in the same format as `value`.
       * Absent: the translation's `basis` is the text this save leaves in
       * the field (#300). `null`: the translation is stored with no basis,
       * so it stays out of date (#391). Only `translationSaveChanges` sends
       * `null`. No MCP input takes a basis.
       */
      basis?: string | null;
    }>
  | Readonly<{
      path: string;
      format: "richText";
      value: SerializedRichTextDocument;
      language?: string;
      basis?: SerializedRichTextDocument | null;
    }>;

/** Whether an edit writes a translation instead of the field itself. */
export function isTranslationEdit(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
): edit is SiteDefinitionEdit & Readonly<{ language: string }> {
  return (
    edit.language !== undefined &&
    edit.language !== definition.site.languages.default
  );
}

/** The text of an edit as a translation stores it. */
function translationValue(edit: SiteDefinitionEdit): string | RichTextDocument {
  return edit.format === "richText"
    ? parseSerializedRichTextDocument(edit.value)
    : edit.value;
}

/** The form of a post web address: lowercase words joined by single hyphens. */
export const postSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Why a post web address is refused: a bad form, or more than 120
 * characters. The blog form says it too (#521).
 */
export const postSlugRefusal =
  "Use at most 120 lowercase letters, numbers, and single hyphens.";

/**
 * Why the text an edit carries is refused by the checks one field makes on
 * its own text, or `null` when they accept it: the format, a text that may
 * not be blank, a post's web address, visible rich text, a list of allowed
 * values, and the field's own rule on plain text. The final schema check of
 * the whole definition comes after these. A translation's `basis` goes
 * through the same checks (#300).
 */
function textRefusal(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  binding: EditableFieldBinding,
): string | null {
  const { field } = binding;
  if ((edit.format ?? "plainText") !== field.format) {
    return "The field value format does not match its schema.";
  }
  if (field.format === "plainText" && !field.optional && edit.value.trim() === "") {
    return "Enter at least one visible character.";
  }
  if (
    definition.blog.posts.some(({ id }) => edit.path === `${id}.slug`) &&
    (!postSlugPattern.test(edit.value) || edit.value.length > 120)
  ) {
    return postSlugRefusal;
  }
  if (field.format === "richText") {
    try {
      if (!richTextDocumentHasVisibleText(parseSerializedRichTextDocument(edit.value))) {
        return "Enter at least one visible character.";
      }
    } catch {
      return "Rich text is invalid or contains unsupported or unsafe content.";
    }
  }
  if (field.values !== undefined && !field.values.includes(edit.value)) {
    return `Choose a value registered by Site Definition ${definition.definitionVersion}.`;
  }
  return edit.format === "richText" ? null : (binding.validate?.(edit.value) ?? null);
}

/**
 * Why the `basis` an edit carries is refused, or `null` when it is accepted
 * or absent. A basis is accepted only on a translation edit. It is checked
 * as the field's own text is checked (`textRefusal`), and the final schema
 * check reads it in the place of the text (`withBasesAsTexts`). The final
 * check does not read the basis of a web address (`isWebAddressPath`).
 */
function basisRefusal(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  binding: EditableFieldBinding,
): string | null {
  if (edit.basis === undefined) return null;
  if (!isTranslationEdit(definition, edit)) {
    return "Only a translation keeps the text it was checked against.";
  }
  // `null` stores the translation with no basis (#391). There is no text to
  // check.
  if (edit.basis === null) return null;
  if (typeof edit.basis !== "string") {
    return "The checked text does not match the field's format.";
  }
  // `basis` has the type of `value` in both formats, so the copy is an edit
  // of the same format. TypeScript cannot follow that through the union.
  return textRefusal(
    definition,
    { ...edit, value: edit.basis } as SiteDefinitionEdit,
    binding,
  );
}

/**
 * Whether `path` is the web address of a page or a blog post (#557). A basis
 * of a web address is never served as an address, so the rules that compare
 * an address with the rest of the site do not apply to it: another page or
 * post at the same address, the blog's word and a language tag. Such a
 * basis meets the field's own rules only (`basisRefusal`). These are every
 * limit the schema puts on the address: its length, its form and the
 * reserved words (`pageSlugValueRefusal`, and `postSlugPattern` in
 * `textRefusal`). A page address is trimmed before both checks, so the
 * field's own rules read the same text that the schema reads.
 */
function isWebAddressPath(definition: SiteDefinition, path: string): boolean {
  return (
    definition.pages.some(({ id }) => path === `${id}.slug`) ||
    definition.blog.posts.some(({ id }) => path === `${id}.slug`)
  );
}

/**
 * `definition` with the basis of each translation edit in `edits` written
 * as that translation's text. The final schema check reads this copy too,
 * so a basis meets every limit the field's text meets (#300). The basis of
 * a web address is not written (`isWebAddressPath`, #557).
 */
function withBasesAsTexts(
  definition: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  return edits.reduce((checked, edit) => {
    if (
      !isTranslationEdit(definition, edit) ||
      !carriesBasis(edit) ||
      edit.basis === null ||
      isWebAddressPath(definition, edit.path)
    ) {
      return checked;
    }
    // The edit carries a text, so the entry has a basis.
    const basis = translationEntryOf(edit).basis!;
    return setTranslationEntry(
      checked,
      edit.language,
      edit.path,
      { value: basis, basis },
      pageComponents,
    );
  }, definition);
}

/**
 * A translation edit as the translation stores it: its text and basis. An
 * edit with `basis: null` gives a translation with no basis (#391).
 */
function translationEntryOf(
  edit: SiteDefinitionEdit & Readonly<{ basis: string | null }>,
): Translation {
  if (edit.basis === null) return { value: translationValue(edit) };
  return {
    value: translationValue(edit),
    basis:
      edit.format === "richText"
        ? parseSerializedRichTextDocument(edit.basis)
        : edit.basis,
  };
}

/**
 * Whether an edit says which basis to store: the text the owner checked, or
 * `null` for none (#391).
 */
function carriesBasis(
  edit: SiteDefinitionEdit,
): edit is SiteDefinitionEdit & Readonly<{ basis: string | null }> {
  return typeof edit.basis === "string" || edit.basis === null;
}

/**
 * Why a stored `basis` is refused, or `null` when the field accepts it. This
 * is the one check a basis meets, whether a save carries it or load,
 * upgrade, restore or recovery reads it (#300, #391). The basis must pass
 * the checks the field makes on its own text (`basisRefusal`), and the
 * definition must still pass `isDefinition` with the basis written as the
 * translation's text, so every limit of the schema applies too. The basis
 * of a web address meets the field's own rules only (`isWebAddressPath`,
 * #557).
 */
export function translationBasisRefusal(
  definition: SiteDefinition,
  language: string,
  path: string,
  basis: TranslationText,
  isDefinition?: (value: unknown) => value is SiteDefinition,
  pageComponents?: PageComponentRegistry,
): string | null {
  const binding = editableFieldBindings(definition, pageComponents).find(
    ({ field }) => field.path === path,
  );
  if (binding === undefined) {
    return `This field is not in Site Definition ${definition.definitionVersion}.`;
  }
  const serialized =
    typeof basis === "string" ? basis : serializeRichTextDocument(basis);
  const edit = {
    path,
    format: binding.field.format,
    value: serialized,
    language,
    basis: serialized,
  } as SiteDefinitionEdit;
  const refusal = basisRefusal(definition, edit, binding);
  if (refusal !== null) return refusal;
  if (isWebAddressPath(definition, path)) return null;
  const check = isDefinition ?? definitionCheck(pageComponents);
  return check(withBasesAsTexts(definition, [edit], pageComponents))
    ? null
    : "The checked text does not meet the field's limits.";
}

/** The final schema check for a site with these page components. */
function definitionCheck(
  pageComponents: PageComponentRegistry | undefined,
): (value: unknown) => value is SiteDefinition {
  return (value): value is SiteDefinition =>
    isSiteDefinitionWithPageComponents(value, pageComponents);
}

/**
 * The save's final check of a whole draft (#525): the draft itself, and the
 * copy with each translation basis that `edits` carry written as the
 * translation's text (`withBasesAsTexts`). The copy is the draft itself
 * when no edit carries a basis other than that of a web address, and is
 * then not checked twice.
 * `applySiteDefinitionEdits` and the field check both call it, so they
 * judge a draft by the same rules.
 */
function passesFinalCheck(
  draft: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
  isDefinition: (value: unknown) => value is SiteDefinition,
  pageComponents?: PageComponentRegistry,
): boolean {
  if (!isDefinition(draft)) return false;
  const withBases = withBasesAsTexts(draft, edits, pageComponents);
  return withBases === draft || isDefinition(withBases);
}

/** The key for "no page components" in `finalCheckResults`. */
const noPageComponents = {};

/**
 * The final check's result for each definition object, by page components
 * (#525). A definition is never changed in place: each edit makes a new
 * object. So while the owner types, the field check reads the result for
 * the definition before the edit from here, and does not check it again.
 */
const finalCheckResults = new WeakMap<
  object,
  WeakMap<SiteDefinition, boolean>
>();

function finalCheckResultsFor(
  pageComponents: PageComponentRegistry | undefined,
): WeakMap<SiteDefinition, boolean> {
  const key = pageComponents ?? noPageComponents;
  let results = finalCheckResults.get(key);
  if (results === undefined) {
    results = new WeakMap();
    finalCheckResults.set(key, results);
  }
  return results;
}

/** Whether `definition` passes the final check, read from the cache. */
function passesFinalCheckOnce(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry | undefined,
): boolean {
  const results = finalCheckResultsFor(pageComponents);
  const known = results.get(definition);
  if (known !== undefined) return known;
  const passed = passesFinalCheck(
    definition,
    [],
    definitionCheck(pageComponents),
    pageComponents,
  );
  results.set(definition, passed);
  return passed;
}

/**
 * `definition` with each stored `basis` that the field would refuse taken
 * out (#391). The translation text is never changed or taken out. A
 * translation with no basis is out of date, so the editor and the Publish
 * panel ask the owner to check it. Load, upgrade and publication restore
 * call this, so a stored site always loads. Each basis is checked by
 * `translationBasisRefusal`.
 *
 * When no basis is refused, the result is `definition` itself, so a stored
 * definition keeps the same canonical JSON and the same fingerprint. A
 * definition that `isDefinition` already refuses is returned as it is: its
 * own check names the fault.
 */
export function withoutRefusedTranslationBases(
  definition: SiteDefinition,
  isDefinition?: (value: unknown) => value is SiteDefinition,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const check = isDefinition ?? definitionCheck(pageComponents);
  const stored = storedTranslationBases(definition);
  if (stored.length === 0) return definition;
  // One check of a copy with every basis written as its text. It passes for
  // a site with no refused basis, which is the usual case. The basis of a
  // web address meets the field's own rules only (#557), so it is not
  // written.
  let allBases = definition;
  try {
    for (const { language, path, translation } of stored) {
      if (isWebAddressPath(definition, path)) continue;
      allBases = setTranslationEntry(
        allBases,
        language,
        path,
        { value: translation.basis, basis: translation.basis },
        pageComponents,
      );
    }
    if (
      check(allBases) &&
      stored.every(
        ({ language, path, translation }) =>
          translationBasisTextRefusal(
            definition,
            language,
            path,
            translation.basis,
            pageComponents,
          ) === null,
      )
    ) {
      return definition;
    }
  } catch {
    // A translation the field list does not hold. Each one is checked below.
  }
  if (!check(definition)) return definition;
  let repaired = definition;
  for (const { language, path, translation } of stored) {
    let refused: boolean;
    try {
      refused =
        translationBasisRefusal(
          definition,
          language,
          path,
          translation.basis,
          check,
          pageComponents,
        ) !== null;
    } catch {
      refused = false;
    }
    if (!refused) continue;
    try {
      repaired = setTranslationEntry(
        repaired,
        language,
        path,
        { value: translation.value },
        pageComponents,
      );
    } catch {
      // A translation of a field the site does not show now, such as the
      // description of a main image that is gone. The editor has no field
      // for it, so it stays as it is stored.
    }
  }
  return repaired;
}

/** Why a basis fails the field's checks on its own text, or `null`. */
function translationBasisTextRefusal(
  definition: SiteDefinition,
  language: string,
  path: string,
  basis: TranslationText,
  pageComponents?: PageComponentRegistry,
): string | null {
  const binding = editableFieldBindings(definition, pageComponents).find(
    ({ field }) => field.path === path,
  );
  if (binding === undefined) return null;
  const serialized =
    typeof basis === "string" ? basis : serializeRichTextDocument(basis);
  return basisRefusal(
    definition,
    {
      path,
      format: binding.field.format,
      value: serialized,
      language,
      basis: serialized,
    } as SiteDefinitionEdit,
    binding,
  );
}

/** Every stored translation that has a basis, with its language and path. */
function storedTranslationBases(
  definition: SiteDefinition,
): ReadonlyArray<
  Readonly<{
    language: string;
    path: string;
    translation: Translation & Readonly<{ basis: TranslationText }>;
  }>
> {
  const owners: ReadonlyArray<Readonly<{ translations?: Translations }>> = [
    definition.site,
    ...definition.pages,
    ...definition.blog.posts,
  ];
  return owners.flatMap((owner) =>
    Object.entries(owner.translations ?? {}).flatMap(([language, entries]) =>
      Object.entries(entries).flatMap(([path, translation]) =>
        translation.basis === undefined
          ? []
          : [
              {
                language,
                path,
                translation: translation as Translation &
                  Readonly<{ basis: TranslationText }>,
              },
            ],
      ),
    ),
  );
}

type EditableSiteFieldBase = Readonly<{
  path: string;
  label: string;
  group: "Page" | "Navigation" | "Footer" | "SEO" | "Design" | "Blog";
  /**
   * A finer heading inside a group, so the editor can split one long group
   * into short cards the owner reads by area. The "Page" group uses this to
   * separate "Site settings" from each content section (Hero, Services, …).
   * Absent when the group is already short enough to show as one card.
   */
  section?: string;
  multiline: boolean;
  /**
   * The id of the page this field belongs to, absent when the field belongs
   * to the whole site or to a blog post. The editor reads it to show one
   * page's fields, and a caller reads it to tell two pages' fields apart.
   */
  pageId?: string;
  values?: ReadonlyArray<string>;
  /**
   * `true` when the owner may leave this field blank. A blank optional field
   * is not an error; it asks the renderer for its fallback.
   */
  optional: boolean;
  /** One short line telling the owner what happens when they leave it blank. */
  hint?: string;
  /**
   * Present only on a field that stores a `SiteHref`. Lists every page the
   * owner may point this link at, and the anchorable sections on each one, so
   * the editor can offer a page picker instead of a free-text box. Absent on
   * every other field.
   */
  siteHrefTargets?: ReadonlyArray<
    Readonly<{
      id: string;
      title: string;
      sections: ReadonlyArray<Readonly<{ id: string; label: string }>>;
    }>
  >;
}>;

export type EditableSiteField =
  | (EditableSiteFieldBase &
      Readonly<{ format: "plainText"; value: string }>)
  | (EditableSiteFieldBase &
      Readonly<{
        format: "richText";
        value: SerializedRichTextDocument;
      }>);

export type SiteDefinitionEditResult =
  | Readonly<{ ok: true; definition: SiteDefinition }>
  | Readonly<{
      ok: false;
      errors: Readonly<Record<string, string>>;
    }>;

type DeepMutable<Value> = Value extends string | number | boolean | bigint | symbol
  ? Value
  : Value extends ReadonlyArray<infer Item>
  ? DeepMutable<Item>[]
  : Value extends object
    ? { -readonly [Key in keyof Value]: DeepMutable<Value[Key]> }
    : Value;

type MutableSiteDefinition = DeepMutable<SiteDefinition>;

type EditableFieldBinding = Readonly<{
  field: EditableSiteField;
  blogPostId?: BlogPostId;
  /**
   * A rule this one field enforces beyond its schema, returning the sentence
   * to show the owner or `null` when the value is good. It exists so a field
   * with a real limit can say what the limit is, instead of falling through to
   * the generic schema-mismatch message.
   */
  validate?(value: string): string | null;
  /**
   * A rule that compares the value with the rest of the site. It is judged
   * on a draft that holds every edit of the batch, so two edits that fit
   * only together are both accepted (#525). `language` is the language of
   * the edit, absent for the default language.
   */
  siteRule?(draft: SiteDefinition, value: string, language?: string): string | null;
  /**
   * The sentence to show when the field's write step stores an empty text
   * for a typed text that holds a letter or a number (#485). Without it,
   * the owner reads the generic sentence.
   */
  emptiedReason?: string;
  write(definition: MutableSiteDefinition, value: string): void;
}>;

export class DuplicateEditableSiteFieldPathError extends Error {
  readonly path: string;

  constructor(path: string) {
    super("duplicate_editable_site_field_path");
    this.name = "DuplicateEditableSiteFieldPathError";
    this.path = path;
  }
}

type EditableFieldBindingInput = Readonly<{
  path: string;
  label: string;
  group: EditableSiteField["group"];
  section?: string;
  multiline?: boolean;
  pageId?: string;
  values?: ReadonlyArray<string>;
  optional?: boolean;
  hint?: string;
  siteHrefTargets?: EditableSiteFieldBase["siteHrefTargets"];
  blogPostId?: BlogPostId;
  validate?(value: string): string | null;
  siteRule?(draft: SiteDefinition, value: string, language?: string): string | null;
  emptiedReason?: string;
  write(definition: MutableSiteDefinition, value: string): void;
}>;

function fieldBinding(
  input: EditableFieldBindingInput &
    Readonly<{ format?: "plainText"; value: string }>,
): EditableFieldBinding;
function fieldBinding(
  input: EditableFieldBindingInput &
    Readonly<{ format: "richText"; value: SerializedRichTextDocument }>,
): EditableFieldBinding;
function fieldBinding({
  path,
  label,
  group,
  section,
  value,
  multiline = false,
  format = "plainText",
  pageId,
  values,
  optional = false,
  hint,
  siteHrefTargets,
  blogPostId,
  validate,
  siteRule,
  emptiedReason,
  write,
}: EditableFieldBindingInput &
  Readonly<{
    format?: EditableSiteField["format"];
    value: string | SerializedRichTextDocument;
  }>): EditableFieldBinding {
  return {
    field: {
      path,
      label,
      group,
      ...(section === undefined ? {} : { section }),
      value,
      multiline,
      format,
      optional,
      ...(pageId === undefined ? {} : { pageId }),
      ...(values === undefined ? {} : { values }),
      ...(hint === undefined ? {} : { hint }),
      ...(siteHrefTargets === undefined ? {} : { siteHrefTargets }),
    } as EditableSiteField,
    ...(blogPostId === undefined ? {} : { blogPostId }),
    ...(validate === undefined ? {} : { validate }),
    ...(siteRule === undefined ? {} : { siteRule }),
    ...(emptiedReason === undefined ? {} : { emptiedReason }),
    write,
  };
}

/**
 * One section of one page inside a mutable draft, ready to write to.
 *
 * A write reaches the section by position, because the draft is a copy of the
 * definition the field list was read from and holds the same pages in the same
 * order.
 */
function draftPageSection(
  draft: MutableSiteDefinition,
  pageIndex: number,
  sectionIndex: number,
): Record<string, any> {
  return draft.pages[pageIndex]!.sections[sectionIndex] as unknown as Record<
    string,
    any
  >;
}

/**
 * The field path of a post's main image description (#374). The field exists
 * only while the post has a main image.
 */
export function postMainImageAltPath(postId: BlogPostId): string {
  return `${postId}.mainImage.alt`;
}

/**
 * The sentence for a write to the main image description of a post that has
 * no main image, or `null` when `path` is not such a field. The field is gone
 * only while the picture is, so "no such field" would mislead the writer.
 */
export function postWithoutMainImageRefusal(
  definition: SiteDefinition,
  path: string,
): string | null {
  return definition.blog.posts.some(
    ({ id, mainImage }) => mainImage === null && path === postMainImageAltPath(id),
  )
    ? "This post has no main image, so it has no main image description. Add the main image first."
    : null;
}

/**
 * Drop any share image left without an address.
 *
 * The two share-image fields are written one at a time, so a draft can hold an
 * alt text that has no address yet. Run this once every edit in a batch has
 * been written: an image with no address is no image.
 */
function normalizeSeoShareImages(draft: MutableSiteDefinition): void {
  const seoBlocks = [
    ...draft.pages.map(({ seo }) => seo),
    ...draft.blog.posts.map(({ seo }) => seo),
  ];
  for (const seo of seoBlocks) {
    if (seo.shareImage !== null && seo.shareImage.url.trim() === "") {
      seo.shareImage = null;
    }
  }
}

/**
 * Read a comma-separated keyword list the way an owner types it.
 * Blank entries and repeats are dropped, so "boats, , boats" becomes
 * one keyword.
 */
export function parseSeoKeywords(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((keyword) => keyword.trim())
        .filter((keyword) => keyword !== ""),
    ),
  ];
}

/** Show a keyword list back to the owner in the form they typed it. */
export function formatSeoKeywords(
  keywords: ReadonlyArray<string>,
): string {
  return keywords.join(", ");
}

/**
 * The card heading each content section's fields sit under in the editor. The
 * key is the section's type; the value is the plain name the owner reads.
 */
const contentSectionLabels: Record<string, string> = {
  hero: "Hero",
  services: "Services",
  proof: "Proof",
  callToAction: "Call to action",
};

/**
 * What the page picker calls one section, so an owner linking to "a section
 * on a page" reads a name instead of the section's internal id.
 */
function anchorSectionLabel(section: PageSection): string {
  const kind =
    section.type === "registered"
      ? section.component
      : contentSectionLabels[section.type] ?? section.type;
  const detail =
    "title" in section && section.title.trim() !== ""
      ? section.title.trim()
      : "eyebrow" in section && section.eyebrow.trim() !== ""
        ? section.eyebrow.trim()
        : "";
  return detail === "" ? kind : `${kind} — ${detail}`;
}

/**
 * The pages a link may point at, with their anchorable sections, for the
 * navigation page picker. Every page in field order, home page first, so the
 * picker lists pages the same way the Pages destination does.
 */
function siteHrefPageTargets(
  pages: ReadonlyArray<{ page: SiteDefinition["pages"][number] }>,
): EditableSiteFieldBase["siteHrefTargets"] {
  return pages.map(({ page }) => ({
    id: page.id,
    title: page.title,
    sections: page.sections.map((section) => ({
      id: section.id,
      label: anchorSectionLabel(section),
    })),
  }));
}

/**
 * The plain name the owner reads for one section, in the editor and in a
 * review summary. An installation-defined section reads as the label its
 * registration gives it. With no registry, or with a component the registry
 * does not hold, it reads as "Section".
 */
export function pageSectionLabel(
  section: PageSection,
  pageComponents?: PageComponentRegistry,
): string {
  return section.type === "registered"
    ? pageComponents?.components[section.component]?.label ?? "Section"
    : contentSectionLabels[section.type] ?? section.type;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type TextPageComponentField = Extract<
  PageComponentField,
  Readonly<{ control: "text" | "textarea" | "richText" }>
>;

function isTextPageComponentField(
  field: PageComponentField,
): field is TextPageComponentField {
  return (
    field.control === "text" ||
    field.control === "textarea" ||
    field.control === "richText"
  );
}

/** One text field found inside the props of a registered section. */
type RegisteredTextField = Readonly<{
  field: TextPageComponentField;
  /** The keys from `props`, as in `cards.title`. No item id. */
  names: ReadonlyArray<string>;
  /** The path segments after `props`, with an item id for each list item. */
  segments: ReadonlyArray<string>;
  /** The keys and list positions that reach the value inside `props`. */
  steps: ReadonlyArray<string | number>;
  label: string;
  /** The stored value. `undefined` when the walk reads no values. */
  value: unknown;
}>;

/**
 * Every text field inside the props of a registered section: every `text`,
 * `textarea` and `richText` prop that is not protected (spec #291 section
 * 1.1). The field list and `sectionTypeTextFields` both read this, so one
 * rule gives registered text its paths.
 *
 * - A prop is at `<key>`. An object prop adds its key: `<key>.<field>`.
 * - A list item adds its stable item id: `<key>.<itemId>.<field>`. The item id
 *   does not change when the list is reordered, so the text keeps its path
 *   (ADR-0056 section 2). The item's own `id` is not text.
 * - A photo, a link, a choice and a protected prop are shared structure, so
 *   they are not text fields.
 *
 * With `values`, each list item gives its own fields, named by its id, and
 * the label holds its position ("Cards 2: Body"). Without `values`, a list
 * gives one set of fields with the segment `<itemId>`, for a path template.
 */
function registeredTextFields(
  fields: Readonly<Record<string, PageComponentField>>,
  values?: Readonly<Record<string, unknown>>,
): ReadonlyArray<RegisteredTextField> {
  const found: RegisteredTextField[] = [];
  const walk = (
    fields: Readonly<Record<string, PageComponentField>>,
    values: Readonly<Record<string, unknown>> | undefined,
    names: ReadonlyArray<string>,
    segments: ReadonlyArray<string>,
    steps: ReadonlyArray<string | number>,
    labelPrefix: string,
  ) => {
    for (const [key, field] of Object.entries(fields)) {
      if (field.editable === false) continue;
      const value = values?.[key];
      const at = {
        names: [...names, key],
        segments: [...segments, key],
        steps: [...steps, key],
      };
      if (isTextPageComponentField(field)) {
        found.push({ field, ...at, label: `${labelPrefix}${field.label}`, value });
      } else if (field.control === "object") {
        if (values !== undefined && !isPlainRecord(value)) continue;
        walk(
          field.fields,
          values === undefined ? undefined : (value as Record<string, unknown>),
          at.names,
          at.segments,
          at.steps,
          `${labelPrefix}${field.label}: `,
        );
      } else if (field.control === "array") {
        const { id: _itemId, ...itemFields } = field.fields;
        if (values === undefined) {
          walk(
            itemFields,
            undefined,
            at.names,
            [...at.segments, "<itemId>"],
            at.steps,
            `${labelPrefix}${field.label}: `,
          );
          continue;
        }
        if (!Array.isArray(value)) continue;
        value.forEach((item: unknown, index) => {
          // The item id is one path segment. An id with a "." in it could
          // name a field inside another item, so that item gets no path.
          if (
            !isPlainRecord(item) ||
            typeof item.id !== "string" ||
            !projectedItemIdPattern.test(item.id)
          ) {
            return;
          }
          walk(
            itemFields,
            item,
            at.names,
            [...at.segments, item.id],
            [...at.steps, index],
            `${labelPrefix}${field.label} ${index + 1}: `,
          );
        });
      }
    }
  };
  walk(fields, values, [], [], [], "");
  return found;
}

/**
 * The editable fields of one installation-registered section, from
 * `registeredTextFields`. The path is `<sectionId>.props.` and the segments,
 * with the page id in front on a page below the home page (ADR-0017).
 *
 * A write reaches the prop by position, as a built-in section's write does,
 * because the draft is a copy of the definition this list was read from.
 */
function registeredSectionBindings(
  page: SiteDefinition["pages"][number],
  pageIndex: number,
  section: Extract<PageSection, { type: "registered" }>,
  sectionIndex: number,
  pageComponents: PageComponentRegistry,
): EditableFieldBinding[] {
  const registration = pageComponents.components[section.component];
  if (registration === undefined) return [];
  const writeProp = (
    draft: MutableSiteDefinition,
    steps: ReadonlyArray<string | number>,
    value: unknown,
  ) => {
    let target = draftPageSection(draft, pageIndex, sectionIndex).props;
    for (const step of steps.slice(0, -1)) target = target[step];
    target[steps[steps.length - 1]!] = value;
  };
  return registeredTextFields(registration.fields, section.props).flatMap(
    ({ field, segments, steps, label, value }) => {
      const common = {
        path: pageFieldPath(
          page,
          [section.id, "props", ...segments].join("."),
        ),
        label,
        group: "Page" as const,
        pageId: page.id,
        section: registration.label,
      };
      if (field.control === "richText") {
        if (!isPlainRecord(value)) return [];
        return [
          fieldBinding({
            ...common,
            value: serializeRichTextDocument(value as RichTextDocument),
            multiline: true,
            format: "richText",
            write: (draft, next) =>
              writeProp(draft, steps, parseSerializedRichTextDocument(next)),
          }),
        ];
      }
      if (typeof value !== "string") return [];
      return [
        fieldBinding({
          ...common,
          value,
          multiline: field.control === "textarea",
          write: (draft, next) => writeProp(draft, steps, next),
        }),
      ];
    },
  );
}

/**
 * Whether a section type stores its fields in the `registered` envelope
 * (`props`), as an installation's sections and the contact form block do.
 * The registration does not say it, so this reads the section it scaffolds.
 */
function isRegisteredComponent(registration: PageComponentRegistration) {
  return registration.createDefault("section_probe").type === "registered";
}

/**
 * One text field a section type offers, with the path `content.patch`
 * accepts for it. `path` is a template: put the section id in place of
 * `<sectionId>`, and the item's id in place of `<itemId>`. On a page below the
 * home page, put the page id and a dot in front (ADR-0017).
 */
export type SectionTypeTextField = Readonly<{
  name: string;
  label: string;
  format: EditableSiteField["format"];
  path: string;
}>;

/**
 * The text fields of one section type, by the same rule that gives a
 * section's fields their paths.
 *
 * A built-in section keeps its text at `<sectionId>.<name>`. Its nested items
 * have paths of their own (`<itemId>.<field>`) and are not listed. An
 * installation-registered section keeps its text at `<sectionId>.props.<key>`,
 * and the text of a list item at `<sectionId>.props.<key>.<itemId>.<field>`
 * (`registeredTextFields`). A photo, a link, a choice and a protected field
 * are not text, so they are not listed. `foundry.section.list` uses this, so
 * it lists only paths that `content.patch` accepts.
 */
export function sectionTypeTextFields(
  registration: PageComponentRegistration,
): ReadonlyArray<SectionTypeTextField> {
  const registered = isRegisteredComponent(registration);
  return registeredTextFields(registration.fields)
    .filter(({ names }) => registered || names.length === 1)
    .map(({ field, names, segments, label }) => ({
      name: names.join("."),
      label,
      format: field.control === "richText" ? "richText" : "plainText",
      path: ["<sectionId>", ...(registered ? ["props"] : []), ...segments].join(
        ".",
      ),
    }));
}

/**
 * Each definition's field list, by page components (#525). The list is
 * built once for each definition object and read from here after that, so
 * the field check, `setTranslation` and `findTranslation` do not build it
 * again for the same definition.
 *
 * This is right because a definition is never changed in place after its
 * fields are listed: an edit, a merge and a save each make a new object.
 * Code that changes a draft in place (a field's `write`) does so on a
 * fresh copy, before any list of that copy is made. The list is frozen,
 * so no caller can change it.
 */
const editableFieldBindingLists = new WeakMap<
  object,
  WeakMap<SiteDefinition, ReadonlyArray<EditableFieldBinding>>
>();

function editableFieldBindings(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<EditableFieldBinding> {
  const key = pageComponents ?? noPageComponents;
  let lists = editableFieldBindingLists.get(key);
  if (lists === undefined) {
    lists = new WeakMap();
    editableFieldBindingLists.set(key, lists);
  }
  const known = lists.get(definition);
  if (known !== undefined) return known;
  const built = Object.freeze(buildEditableFieldBindings(definition, pageComponents));
  lists.set(definition, built);
  return built;
}

function buildEditableFieldBindings(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): EditableFieldBinding[] {
  /**
   * The one SEO and sharing field set, bound for whichever surface asks.
   * Every page and every blog post gets identical fields, so an owner
   * learns the panel once and a drafting agent has one target.
   */
  const seoFieldBindings = ({
    pathPrefix,
    labelPrefix,
    group,
    seo,
    titleHint,
    descriptionHint,
    blogPostId,
    pageId,
    select,
  }: {
    pathPrefix: string;
    labelPrefix: string;
    group: EditableSiteField["group"];
    seo: SeoMetadata;
    titleHint: string;
    descriptionHint: string;
    blogPostId?: BlogPostId;
    pageId?: string;
    select(draft: MutableSiteDefinition): DeepMutable<SeoMetadata>;
  }): EditableFieldBinding[] => {
    const shared = {
      group,
      ...(blogPostId === undefined ? {} : { blogPostId }),
      ...(pageId === undefined ? {} : { pageId }),
    };
    /**
     * A share image is one thing to an owner and two fields on screen. Each
     * field writes its own part and leaves the other alone, so the pair
     * survives whichever order the two edits arrive in. An address-less pair
     * is dropped afterwards by `normalizeSeoShareImages`, not here, because
     * dropping it here would discard alt text that a later edit is about to
     * pair with an address.
     */
    const writeShareImage = (
      draft: MutableSiteDefinition,
      part: "url" | "alt",
      value: string,
    ) => {
      const target = select(draft);
      target.shareImage = {
        ...(target.shareImage ?? { url: "", alt: "" }),
        [part]: value.trim(),
      };
    };
    return [
      fieldBinding({
        ...shared,
        path: `${pathPrefix}.seo.title`,
        label: `${labelPrefix} SEO title`,
        value: seo.title,
        multiline: false,
        optional: true,
        hint: titleHint,
        validate: (value) =>
          isOverMaxLength(value, seoTitleMaxLength)
            ? maxLengthRefusal(seoTitleMaxLength)
            : null,
        write: (draft, value) => {
          select(draft).title = value;
        },
      }),
      fieldBinding({
        ...shared,
        path: `${pathPrefix}.seo.description`,
        label: `${labelPrefix} SEO description`,
        value: seo.description,
        multiline: true,
        optional: true,
        hint: descriptionHint,
        validate: (value) =>
          isOverMaxLength(value, seoDescriptionMaxLength)
            ? maxLengthRefusal(seoDescriptionMaxLength)
            : null,
        write: (draft, value) => {
          select(draft).description = value;
        },
      }),
      fieldBinding({
        ...shared,
        path: `${pathPrefix}.seo.keywords`,
        label: `${labelPrefix} keywords`,
        value: formatSeoKeywords(seo.keywords),
        multiline: false,
        optional: true,
        hint: seoFieldHints.keywords,
        // The schema caps the list too, but a schema failure reads as "the
        // field value format does not match its schema". An owner who typed
        // one keyword too many deserves to be told that.
        validate: (value) => {
          const keywords = parseSeoKeywords(value);
          if (keywords.length > seoKeywordLimit) {
            return seoFieldHints.tooManyKeywords;
          }
          return keywords.some((keyword) =>
            isOverMaxLength(keyword, seoKeywordMaxLength),
          )
            ? seoFieldRefusals.keywordTooLong
            : null;
        },
        write: (draft, value) => {
          select(draft).keywords = parseSeoKeywords(value);
        },
      }),
      fieldBinding({
        ...shared,
        path: `${pathPrefix}.seo.shareImage.url`,
        label: `${labelPrefix} share image address`,
        value: seo.shareImage?.url ?? "",
        multiline: false,
        optional: true,
        hint: seoFieldHints.shareImageUrl,
        // The write step trims the address, so the rules read it trimmed.
        // A blank address is no share image, which is allowed (#525).
        validate: (value) => {
          const address = value.trim();
          if (address === "") return null;
          if (!new RegExp(seoShareImageUrlPattern, "u").test(address)) {
            return seoFieldRefusals.shareImageUrl;
          }
          return isOverMaxLength(address, seoShareImageUrlMaxLength)
            ? maxLengthRefusal(seoShareImageUrlMaxLength)
            : null;
        },
        write: (draft, value) => {
          writeShareImage(draft, "url", value);
        },
      }),
      fieldBinding({
        ...shared,
        path: `${pathPrefix}.seo.shareImage.alt`,
        label: `${labelPrefix} share image description`,
        value: seo.shareImage?.alt ?? "",
        multiline: false,
        optional: true,
        hint: seoFieldHints.shareImageAlt,
        // With no share image address, the pair is stored as no share
        // image, so a typed description is stored as an empty text.
        emptiedReason: "Add the share image address first.",
        // The write step trims the description, so the limit reads it
        // trimmed (#525).
        validate: (value) =>
          isOverMaxLength(value.trim(), seoShareImageAltMaxLength)
            ? maxLengthRefusal(seoShareImageAltMaxLength)
            : null,
        write: (draft, value) => {
          writeShareImage(draft, "alt", value);
        },
      }),
    ];
  };
  // One binding per registered design token. Driving these from the contract
  // means a new token is editable as soon as it is registered, and a removed
  // one disappears from the editor in the same change.
  const designTokenBindings = (
    Object.keys(designContract.tokens) as DesignTokenKey[]
  ).map((key) =>
    fieldBinding({
      path: designTokenFieldPath(key),
      label: designContract.tokens[key].label,
      group: "Design",
      value: designTokenValue(definition.design, key),
      multiline: false,
      values: designContract.tokens[key].values,
      write: (draft, value) => {
        setDesignTokenValue(draft.design, key, value);
      },
    }),
  );
  /**
   * Every page, with its position in `pages`, home page first.
   *
   * A write needs the position, because it writes into a mutable copy of the
   * same definition. The home page comes first so that a single-page site
   * yields exactly the field list, in exactly the order, it yielded before a
   * site could hold more than one page.
   */
  const homeIndex = homePageIndex(definition);
  const pagesInFieldOrder = [
    { page: definition.pages[homeIndex]!, pageIndex: homeIndex },
    ...definition.pages.flatMap((page, pageIndex) =>
      pageIndex === homeIndex ? [] : [{ page, pageIndex }],
    ),
  ];
  const fields: EditableFieldBinding[] = [
    ...designTokenBindings,
    // A page's own name and web address are fields like any other, so renaming
    // a page is an edit the draft records, the review summary reports and the
    // editor can show. The refusal rules live in `pageSlugValueRefusal` and
    // `pageSlugSiteRefusal`, the two parts of `pageSlugRefusal`, so an owner
    // reads the same sentence whether they retype the address here or use
    // Rename on the Pages list. See ADR-0033.
    ...pagesInFieldOrder.flatMap(({ page, pageIndex }) => [
      fieldBinding({
        path: `${page.id}.title`,
        label: "Page name",
        group: "Page",
        pageId: page.id,
        value: page.title,
        multiline: false,
        write: (draft, value) => {
          draft.pages[pageIndex]!.title = value.trim();
        },
      }),
      fieldBinding({
        path: `${page.id}.slug`,
        label: "Web address",
        group: "Page",
        pageId: page.id,
        value: page.slug,
        multiline: false,
        // The home page's address is the empty root slug, so a blank value is
        // a real value here and not a missing one. `validate` below is what
        // decides whether a blank is allowed on this page.
        optional: true,
        // The warning sits on the field itself, not only in the Rename
        // control, because this is the other place a web address can be
        // changed and the field list cannot see what is published. Saying
        // "if" is honest on a page that was never published and still warns
        // the owner of the page that was. See ADR-0033.
        hint:
          page.slug === homePageSlug
            ? "The home page always sits at the top of the site."
            : "Visitors reach this page at this address. If the page is already on your site, changing this stops the old address working.",
        // The rules for the value alone run on each edit. The rules that
        // compare it with the other pages run on the draft with every edit
        // of the batch, so two pages can swap addresses in one save (#525).
        validate: (value) =>
          pageSlugValueRefusal(definition, value.trim(), page.id),
        siteRule: (draft, value, language) =>
          pageSlugSiteRefusal(draft, value.trim(), page.id, language),
        write: (draft, value) => {
          draft.pages[pageIndex]!.slug = value.trim();
        },
      }),
    ]),
    fieldBinding({
      path: `${definition.site.id}.name`,
      label: "Site name",
      group: "Page",
      section: "Site settings",
      value: definition.site.name,
      multiline: false,
      write: (draft, value) => {
        draft.site.name = value;
      },
    }),
    fieldBinding({
      path: `${definition.site.id}.description`,
      label: "Site description",
      group: "Page",
      section: "Site settings",
      value: definition.site.description,
      multiline: true,
      write: (draft, value) => {
        draft.site.description = value;
      },
    }),
    fieldBinding({
      path: `${definition.site.id}.canonicalOrigin`,
      label: "Site address",
      group: "SEO",
      value: definition.site.canonicalOrigin,
      multiline: false,
      optional: true,
      hint: seoFieldHints.siteAddress,
      // The rules read the address as it is stored (#525).
      validate: (value) => {
        const origin = normalizeCanonicalOrigin(value);
        if (!new RegExp(canonicalOriginPattern, "u").test(origin)) {
          return seoFieldRefusals.siteAddress;
        }
        return isOverMaxLength(origin, canonicalOriginMaxLength)
          ? maxLengthRefusal(canonicalOriginMaxLength)
          : null;
      },
      write: (draft, value) => {
        draft.site.canonicalOrigin = normalizeCanonicalOrigin(value);
      },
    }),
    fieldBinding({
      path: `${definition.site.id}.footer`,
      label: "Footer",
      group: "Footer",
      value: definition.site.footer,
      multiline: true,
      write: (draft, value) => {
        draft.site.footer = value;
      },
    }),
    // A page's SEO paths already start with its page id, on the home page as
    // well as on every other page, so one rule covers them all.
    ...pagesInFieldOrder.flatMap(({ page, pageIndex }) =>
      seoFieldBindings({
        pathPrefix: page.id,
        labelPrefix: "Page",
        group: "SEO",
        pageId: page.id,
        seo: page.seo,
        titleHint: seoFieldHints.page.title,
        descriptionHint: seoFieldHints.page.description,
        select: (draft) => draft.pages[pageIndex]!.seo,
      }),
    ),
  ];

  const navigationHrefTargets = siteHrefPageTargets(pagesInFieldOrder);

  definition.site.navigation.forEach((item, index) => {
    fields.push(
      fieldBinding({
        path: `${item.id}.label`,
        label: `Navigation: ${item.label}`,
        group: "Navigation",
        value: item.label,
        multiline: false,
        write: (draft, value) => {
          draft.site.navigation[index]!.label = value;
        },
      }),
      fieldBinding({
        path: `${item.id}.href`,
        label: `Navigation: ${item.label} — link`,
        group: "Navigation",
        value: item.href,
        multiline: false,
        siteHrefTargets: navigationHrefTargets,
        // A page that no longer exists is refused, and so is an email
        // link whose address is not complete. While the owner types, a
        // refused text stays in the field with its message, and only a
        // complete address is stored (#485, #525).
        validate: (value) => {
          const parsed = parseSiteHref(value);
          if (
            parsed.kind === "page" &&
            findPageById(definition, parsed.pageId) === undefined
          ) {
            return "Choose a page that still exists.";
          }
          return siteHrefMailtoRefusal(value);
        },
        write: (draft, value) => {
          draft.site.navigation[index]!.href = value as SiteHref;
        },
      }),
    );
  });

  /**
   * Every content section of every page, home page first, each one carrying
   * the page it belongs to and that page's position in `pages`.
   */
  const pageSections = pagesInFieldOrder.flatMap(({ page, pageIndex }) =>
    page.sections.map((section, sectionIndex) => ({
      page,
      pageIndex,
      section,
      sectionIndex,
    })),
  );

  pageSections.forEach(({ page, pageIndex, section, sectionIndex }) => {
    if (section.type === "registered") {
      // The prop types of a registered section are in the installation's
      // component registry, not in the definition. With no registry, the
      // section has no fields.
      if (pageComponents !== undefined) {
        fields.push(
          ...registeredSectionBindings(
            page,
            pageIndex,
            section,
            sectionIndex,
            pageComponents,
          ),
        );
      }
      return;
    }
    const variant = designContract.variants[section.type];
    // The card heading the editor shows for every field in this section, so
    // the owner reads "Hero" or "Services" instead of one long "Page" list.
    const sectionLabel = contentSectionLabels[section.type] ?? section.type;
    fields.push(
      fieldBinding({
        path: pageFieldPath(page, sectionVariantFieldPath(section.id)),
        label: variant.label,
        group: "Design",
        pageId: page.id,
        value: section.variant,
        multiline: false,
        values: variant.values,
        write: (draft, value) => {
          draftPageSection(draft, pageIndex, sectionIndex).variant = value;
        },
      }),
    );
    const bindSectionField = (
      property: string,
      label: string,
      value: string,
      multiline = false,
    ) => {
      fields.push(
        fieldBinding({
          path: pageFieldPath(page, `${section.id}.${property}`),
          label,
          group: "Page",
          pageId: page.id,
          section: sectionLabel,
          value,
          multiline,
          write: (draft, nextValue) => {
            draftPageSection(draft, pageIndex, sectionIndex)[property] =
              nextValue;
          },
        }),
      );
    };
    const bindNestedLabel = (
      itemId: string,
      label: string,
      value: string,
      write: (draftSection: Record<string, any>, value: string) => void,
    ) => {
      fields.push(
        fieldBinding({
          path: pageFieldPath(page, `${itemId}.label`),
          label,
          group: "Page",
          pageId: page.id,
          section: sectionLabel,
          value,
          multiline: false,
          write: (draft, nextValue) => {
            write(draftPageSection(draft, pageIndex, sectionIndex), nextValue);
          },
        }),
      );
    };

    switch (section.type) {
      case "hero":
        bindSectionField("eyebrow", "Hero eyebrow", section.eyebrow);
        bindSectionField("title", "Hero title", section.title);
        bindSectionField("summary", "Hero summary", section.summary, true);
        bindNestedLabel(
          section.primaryAction.id,
          "Hero primary action",
          section.primaryAction.label,
          (draftSection, value) => {
            draftSection.primaryAction.label = value;
          },
        );
        bindNestedLabel(
          section.secondaryAction.id,
          "Hero secondary action",
          section.secondaryAction.label,
          (draftSection, value) => {
            draftSection.secondaryAction.label = value;
          },
        );
        break;
      case "services":
        bindSectionField("eyebrow", "Services eyebrow", section.eyebrow);
        bindSectionField("title", "Services title", section.title);
        bindSectionField(
          "introduction",
          "Services introduction",
          section.introduction,
          true,
        );
        section.items.forEach((item, itemIndex) => {
          for (const [property, label, multiline] of [
            ["number", "Service number", false],
            ["title", "Service title", false],
            ["description", "Service description", true],
          ] as const) {
            fields.push(
              fieldBinding({
                path: pageFieldPath(page, `${item.id}.${property}`),
                label,
                group: "Page",
                pageId: page.id,
                section: sectionLabel,
                value: item[property],
                multiline,
                write: (draft, nextValue) => {
                  const items = draftPageSection(
                    draft,
                    pageIndex,
                    sectionIndex,
                  ).items as Record<string, string>[];
                  items[itemIndex]![property] = nextValue;
                },
              }),
            );
          }
        });
        break;
      case "proof":
        bindSectionField("quote", "Proof quote", section.quote, true);
        bindSectionField(
          "attribution",
          "Proof attribution",
          section.attribution,
        );
        section.metrics.forEach((metric, metricIndex) => {
          for (const [property, label] of [
            ["value", "Metric value"],
            ["label", "Metric label"],
          ] as const) {
            fields.push(
              fieldBinding({
                path: pageFieldPath(page, `${metric.id}.${property}`),
                label,
                group: "Page",
                pageId: page.id,
                section: sectionLabel,
                value: metric[property],
                multiline: false,
                write: (draft, nextValue) => {
                  const metrics = draftPageSection(
                    draft,
                    pageIndex,
                    sectionIndex,
                  ).metrics as Record<string, string>[];
                  metrics[metricIndex]![property] = nextValue;
                },
              }),
            );
          }
        });
        break;
      case "callToAction":
        bindSectionField("eyebrow", "Call to action eyebrow", section.eyebrow);
        bindSectionField("title", "Call to action title", section.title);
        fields.push(
          fieldBinding({
            path: pageFieldPath(page, `${section.id}.body`),
            label: "Call to action body",
            group: "Page",
            pageId: page.id,
            section: sectionLabel,
            value: serializeRichTextDocument(section.body),
            multiline: true,
            format: "richText",
            write: (draft, value) => {
              draftPageSection(draft, pageIndex, sectionIndex).body =
                parseSerializedRichTextDocument(value);
            },
          }),
        );
        bindNestedLabel(
          section.action.id,
          "Call to action label",
          section.action.label,
          (draftSection, value) => {
            draftSection.action.label = value;
          },
        );
        break;
    }
  });

  definition.blog.posts.forEach((post, postIndex) => {
    const bindPostField = (
      property: "slug" | "title" | "excerpt",
      label: string,
      multiline = false,
    ) => {
      fields.push(
        fieldBinding({
          path: `${post.id}.${property}`,
          blogPostId: post.id,
          label,
          group: "Blog",
          value: post[property],
          multiline,
          write: (draft, value) => {
            draft.blog.posts[postIndex]![property] = value;
          },
        }),
      );
    };
    bindPostField("slug", "Post slug");
    bindPostField("title", "Post title");
    // "Summary" is the word the blog composer puts on this field, and the one
    // the SEO description hint names. One field, one word, on both surfaces.
    bindPostField("excerpt", "Post summary", true);
    // The main image description is text, so it is a field and it is
    // translatable (spec #291 section 6, issue #374). The main image address
    // is shared by every language and is not a field. A post with no main
    // image has no description field, so a save of the post that removes the
    // picture takes its translations with it (`prunePostTranslations`).
    const { mainImage } = post;
    if (mainImage !== null) {
      fields.push(
        fieldBinding({
          path: postMainImageAltPath(post.id),
          blogPostId: post.id,
          label: "Post main image description",
          group: "Blog",
          value: mainImage.alt,
          multiline: false,
          optional: true,
          hint: imageDescriptionHint,
          write: (draft, value) => {
            draft.blog.posts[postIndex]!.mainImage!.alt = value.trim();
          },
        }),
      );
    }
    fields.push(
      ...seoFieldBindings({
        pathPrefix: post.id,
        labelPrefix: "Post",
        group: "Blog",
        seo: post.seo,
        blogPostId: post.id,
        titleHint: seoFieldHints.post.title,
        descriptionHint: seoFieldHints.post.description,
        select: (draft) => draft.blog.posts[postIndex]!.seo,
      }),
    );
    fields.push(
      fieldBinding({
        path: `${post.id}.body`,
        blogPostId: post.id,
        label: "Post body",
        group: "Blog",
        value: serializeRichTextDocument(post.body),
        multiline: true,
        format: "richText",
        write: (draft, value) => {
          (
            draft.blog.posts[postIndex] as unknown as Record<string, unknown>
          ).body = parseSerializedRichTextDocument(value);
        },
      }),
    );
  });

  const paths = new Set<string>();
  for (const binding of fields) {
    if (paths.has(binding.field.path)) {
      throw new DuplicateEditableSiteFieldPathError(binding.field.path);
    }
    paths.add(binding.field.path);
  }
  return fields;
}

/**
 * Every editable field of a definition, in field-list order.
 *
 * Give `pageComponents`, the installation's component registry, to include
 * the text of installation-registered sections. Without it, a registered
 * section has no fields, because only the registry knows which of its props
 * are text.
 */
export function listEditableSiteFields(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<EditableSiteField> {
  return editableFieldBindings(definition, pageComponents).map(
    ({ field }) => field,
  );
}

/**
 * Who holds the translations of a field: the site, one page or one post.
 * Each translation is stored on its owner (ADR-0052 section 3).
 */
export type TranslatableFieldOwner =
  | Readonly<{ kind: "site" }>
  | Readonly<{ kind: "page"; pageId: string }>
  | Readonly<{ kind: "post"; postId: BlogPostId }>;

/**
 * An editable field that holds human-readable text, so it has a value per
 * site language. Spec #291 section 2.2 lists them.
 *
 * `value` is the default-language value: a string, or a rich-text document for
 * a rich-text field. `role` names the two kinds of field the language view
 * treats apart: a web address (`slug`), whose missing translation is not
 * missing text (decision 4), and an SEO title or description (`seo`), whose
 * missing translation is blank (decision 16).
 */
export type TranslatableSiteField = Readonly<{
  path: string;
  format: EditableSiteField["format"];
  owner: TranslatableFieldOwner;
  value: string | RichTextDocument;
  role: "text" | "slug" | "seo";
}>;

/**
 * Whether one editable field holds human-readable text.
 *
 * Shared by every language: design tokens and section styles, every link, the
 * site address, a share image address, and the home page's web address, which
 * is always the root of the site.
 */
function isTranslatableBinding(
  definition: SiteDefinition,
  { field }: EditableFieldBinding,
): boolean {
  if (field.group === "Design") return false;
  if (field.path.endsWith(".href")) return false;
  if (field.path === `${definition.site.id}.canonicalOrigin`) return false;
  if (field.path.endsWith(".seo.shareImage.url")) return false;
  const homePageId = definition.pages[homePageIndex(definition)]!.id;
  return field.path !== `${homePageId}.slug`;
}

function translatableBindings(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): Array<Readonly<{ binding: EditableFieldBinding; field: TranslatableSiteField }>> {
  // With the registry, the text props of registered sections are here too
  // (ADR-0059). Each one is text: a registered prop is never a link, a web
  // address or an SEO field, whatever its key is called.
  const builtInPaths =
    pageComponents === undefined
      ? null
      : new Set(editableFieldBindings(definition).map(({ field }) => field.path));
  const isRegistered = (path: string) =>
    builtInPaths !== null && !builtInPaths.has(path);
  return editableFieldBindings(definition, pageComponents)
    .filter(
      (binding) =>
        isRegistered(binding.field.path) ||
        isTranslatableBinding(definition, binding),
    )
    .map((binding) => {
      const { field } = binding;
      const owner: TranslatableFieldOwner =
        binding.blogPostId !== undefined
          ? { kind: "post", postId: binding.blogPostId }
          : field.pageId !== undefined
            ? { kind: "page", pageId: field.pageId }
            : { kind: "site" };
      const role = isRegistered(field.path)
        ? "text"
        : field.path.endsWith(".slug")
          ? "slug"
          : field.path.endsWith(".seo.title") ||
              field.path.endsWith(".seo.description")
            ? "seo"
            : "text";
      return {
        binding,
        field: {
          path: field.path,
          format: field.format,
          owner,
          value:
            field.format === "richText"
              ? parseSerializedRichTextDocument(field.value)
              : field.value,
          role,
        },
      };
    });
}

/**
 * Every translatable field of a definition, in field-list order.
 *
 * The path is the full editable field path, exactly as
 * `listEditableSiteFields` builds it, and it is the key of the field's
 * translation on its owner.
 *
 * The text props of an installation-registered section are here only when
 * the caller gives the component registry, because only the registry says
 * which props are text (ADR-0059). The public renderer, the editor and the
 * validator give it, so a registered translation is written, checked and
 * shown on the site (ADR-0061).
 */
export function listTranslatableSiteFields(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<TranslatableSiteField> {
  return translatableBindings(definition, pageComponents).map(({ field }) => field);
}

/**
 * Throws `RepeatedSectionIdError` when a section id is used more than once,
 * and `DuplicateEditableSiteFieldPathError`, which names the path, when
 * two parts of the site give one field path. No language view of such a
 * site can be made, and the validator refuses it (ADR-0056 section 9). The
 * validator only answers yes or no, so a save, a page operation and a
 * publish call this first, to tell the owner which path to fix. Any other
 * fault is a shape fault. This function does not throw for it, and the
 * validator reports it. With the installation's component registry, the
 * check includes the text of registered sections (ADR-0059).
 */
export function requireUniqueSiteFieldPaths(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): void {
  // A repeated section id is the usual cause of a repeated field path. It is
  // refused first, so the Owner reads which id and which pages to fix
  // (ADR-0072).
  // Any other fault is a shape fault, for example a draft in the pre-1.7.0
  // `home` shape, which has no `pages` list. The validator reports it, so the
  // result is not used here (#459).
  requireUniqueSectionIdsIfReadable(definition);
  try {
    editableFieldBindings(definition, pageComponents);
  } catch (error) {
    if (error instanceof DuplicateEditableSiteFieldPathError) throw error;
    // Any other fault is a shape fault. The validator reports it.
  }
}

/**
 * The definition with some translatable fields set to other text.
 *
 * Each value is written by the same code that writes a default-language edit,
 * so a web address is trimmed and a keyword list is parsed the same way. The
 * language view uses this to put a language's translations into the fields.
 * A path that is not a translatable field is ignored, so a caller checks the
 * paths first. With the component registry, registered text is written too.
 */
export function withTranslatableFieldValues(
  definition: SiteDefinition,
  values: ReadonlyMap<string, string | RichTextDocument>,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const draft = structuredClone(definition) as MutableSiteDefinition;
  for (const { binding, field } of translatableBindings(definition, pageComponents)) {
    const value = values.get(field.path);
    if (value === undefined) continue;
    binding.write(
      draft,
      typeof value === "string" ? value : serializeRichTextDocument(value),
    );
  }
  normalizeSeoShareImages(draft);
  return draft as SiteDefinition;
}

export type PublishedRichTextArtifact = Readonly<{
  fieldPath: string;
  filePath: `content/rich-text/${string}.md`;
  markdown: string;
}>;

/**
 * One Markdown file for each rich-text field, named after its field path.
 * Give `pageComponents` to publish the rich-text props of
 * installation-registered sections too (ADR-0059).
 */
export function serializeSiteDefinitionRichTextForPublication(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<PublishedRichTextArtifact> {
  const publicPostIds = new Set(
    definition.blog.posts
      .filter(({ targetVisibility }) => targetVisibility === "public")
      .map(({ id }) => id),
  );
  return editableFieldBindings(definition, pageComponents)
    .filter(
      (
        binding,
      ): binding is EditableFieldBinding & {
        field: Extract<EditableSiteField, { format: "richText" }>;
      } =>
        binding.field.format === "richText" &&
        (binding.field.group !== "Blog" ||
          (binding.blogPostId !== undefined &&
            publicPostIds.has(binding.blogPostId))),
    )
    .map(({ field }) => ({
      fieldPath: field.path,
      filePath: `content/rich-text/${field.path.replaceAll(".", "/")}.md`,
      markdown: serializeRichTextToMarkdown(
        parseSerializedRichTextDocument(field.value),
      ),
    }));
}

/**
 * The paths of every field that belongs to a blog post, text or not (for
 * example the post's share image address too). A page's translation count
 * leaves them out (`editorPageFieldPaths`, issue #300).
 */
export function blogPostFieldPaths(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): ReadonlySet<string> {
  return new Set(
    editableFieldBindings(definition, pageComponents)
      .filter(({ blogPostId }) => blogPostId !== undefined)
      .map(({ field }) => field.path),
  );
}

export function blogPostIdsForSiteDefinitionEdits(
  definition: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
): ReadonlyArray<BlogPostId> {
  const bindings = new Map(
    editableFieldBindings(definition).map((binding) => [
      binding.field.path,
      binding,
    ]),
  );
  return [
    ...new Set(
      edits.flatMap(({ path }) => {
        const postId = bindings.get(path)?.blogPostId;
        return postId === undefined ? [] : [postId];
      }),
    ),
  ];
}

/** The sentence for a field edit that no other sentence fits (#485). */
const cannotStoreText = "This text cannot be stored in this field.";

/** A letter or a number, in any script (#485). */
const letterOrNumber = /[\p{L}\p{N}]/u;

type FieldEditOutcome =
  | Readonly<{ definition: SiteDefinition; refusal: null }>
  | Readonly<{ definition: null; refusal: string }>;

/**
 * Whether the field's write step stores an empty text for a typed text
 * that holds a letter or a number. A typed text of only separators,
 * spaces or punctuation that tidies to empty is a normal tidy: for
 * example "," in the keywords, or "/" in the site address (#485).
 *
 * The text is written into a copy of the definition, as the language view
 * writes a translation, so a translation is checked as the field list
 * shows it.
 */
function emptiedByWriteStep(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  binding: EditableFieldBinding,
  pageComponents?: PageComponentRegistry,
): boolean {
  if (edit.format === "richText" || !letterOrNumber.test(edit.value)) {
    return false;
  }
  const draft = structuredClone(definition) as unknown as MutableSiteDefinition;
  try {
    binding.write(draft, edit.value);
  } catch {
    return false;
  }
  normalizeSeoShareImages(draft);
  const stored = editableFieldBindings(
    draft as unknown as SiteDefinition,
    pageComponents,
  ).find(
    ({ field }) => field.path === edit.path,
  )?.field.value;
  return stored === "";
}

/**
 * Why a required text that is blank is refused: plain text that is empty
 * or only spaces (#487), and rich text with no visible text (#516).
 */
export const blankTextRefusal = "Enter at least one visible character.";

/**
 * Whether a serialized rich text parses and has no visible text (#516).
 * This is the one rule for a blank rich text: the field check and the
 * page editor's recovery both use it. A text that does not parse is not
 * called blank here: the field's write step refuses it with its own
 * sentence.
 */
export function serializedRichTextHasNoVisibleText(value: string): boolean {
  try {
    return !richTextDocumentHasVisibleText(
      parseSerializedRichTextDocument(value),
    );
  } catch {
    return false;
  }
}

/**
 * One field edit by the field's own rules only: the format, the list of
 * values, the field's `validate`, the basis, a blank text, a text the
 * write step empties, and the write. No rule for the whole site runs here
 * (#525).
 */
function fieldEditStepOutcome(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): FieldEditOutcome {
  const refuse = (refusal: string): FieldEditOutcome => ({ definition: null, refusal });
  const binding = editableFieldBindings(definition, pageComponents).find(
    ({ field }) => field.path === edit.path,
  );
  if (binding === undefined) {
    return refuse(cannotStoreText);
  }
  if ((edit.format ?? "plainText") !== binding.field.format) {
    return refuse("The field value format does not match its schema.");
  }
  if (
    binding.field.values !== undefined &&
    !binding.field.values.includes(edit.value)
  ) {
    return refuse(
      `Choose a value registered by Site Definition ${definition.definitionVersion}.`,
    );
  }
  if (edit.format !== "richText") {
    const fieldRule = binding.validate?.(edit.value) ?? null;
    if (fieldRule !== null) return refuse(fieldRule);
  }
  const basis = basisRefusal(definition, edit, binding);
  if (basis !== null) {
    return refuse(basis);
  }
  // A basis meets every limit the field's text meets, through the one
  // shared check (#391).
  if (isTranslationEdit(definition, edit) && typeof edit.basis === "string") {
    const translationBasis = translationBasisRefusal(
      definition,
      edit.language,
      edit.path,
      edit.format === "richText"
        ? parseSerializedRichTextDocument(edit.basis)
        : edit.basis,
      undefined,
      pageComponents,
    );
    if (translationBasis !== null) return refuse(translationBasis);
  }
  // A required text may not be blank, in any language. The save refuses a
  // blank required text (`textRefusal`), so a draft that took one would
  // have every save refused (#487).
  if (
    edit.format !== "richText" &&
    !binding.field.optional &&
    edit.value.trim() === ""
  ) {
    return refuse(blankTextRefusal);
  }
  // A required rich text needs a visible character too, in any language.
  // The save refuses a rich text with none (`textRefusal`), and the page
  // cannot draw a section whose required rich text has none (#516).
  if (
    edit.format === "richText" &&
    !binding.field.optional &&
    serializedRichTextHasNoVisibleText(edit.value)
  ) {
    return refuse(blankTextRefusal);
  }
  if (emptiedByWriteStep(definition, edit, binding, pageComponents)) {
    return refuse(binding.emptiedReason ?? cannotStoreText);
  }
  if (isTranslationEdit(definition, edit)) {
    // The language and the field are checked by `setTranslation` or
    // `setTranslationEntry`, which refuse a shared field. A recovered check
    // keeps the English the owner checked (`basis`, #300).
    try {
      return {
        definition: carriesBasis(edit)
          ? setTranslationEntry(
              definition,
              edit.language,
              edit.path,
              translationEntryOf(edit),
              pageComponents,
            )
          : setTranslation(
              definition,
              edit.language,
              edit.path,
              translationValue(edit),
              pageComponents,
            ),
        refusal: null,
      };
    } catch {
      return refuse(cannotStoreText);
    }
  }
  const draft = structuredClone(
    definition,
  ) as unknown as MutableSiteDefinition;
  try {
    binding.write(draft, edit.value);
  } catch {
    return refuse(cannotStoreText);
  }
  normalizeSeoShareImages(draft);
  return { definition: draft as unknown as SiteDefinition, refusal: null };
}

/**
 * One field edit: the new definition, or the sentence that says why the
 * edit is refused. `updateEditableSiteField` and `siteFieldEditRefusal`
 * both read this, so they refuse the same edits.
 *
 * After the field's own rules, the shared rule runs (#525): an edit is
 * refused when the definition passed the save's final check before the
 * edit and fails it after. So the field takes no text that the save would
 * refuse. A definition that already failed before the edit keeps the
 * field's own rules only, so the owner can still change the other fields.
 */
function fieldEditOutcome(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): FieldEditOutcome {
  // The page editor checks each keystroke twice with the same arguments:
  // once when the owner types, and once in its reducer. The second check
  // reads the first one's outcome (#525).
  const key = fieldEditKey(edit);
  const registry = pageComponents ?? noPageComponents;
  if (
    lastFieldEdit !== null &&
    lastFieldEdit.definition === definition &&
    lastFieldEdit.registry === registry &&
    lastFieldEdit.key === key
  ) {
    return lastFieldEdit.outcome;
  }
  const outcome = checkedFieldEditOutcome(definition, edit, pageComponents);
  lastFieldEdit = { definition, registry, key, outcome };
  return outcome;
}

/**
 * The last field edit's outcome (#525). Only one is kept, so nothing
 * builds up. The outcome is the same for the same definition object and
 * the same edit, because a definition is never changed in place.
 */
let lastFieldEdit: Readonly<{
  definition: SiteDefinition;
  registry: object;
  key: string;
  outcome: FieldEditOutcome;
}> | null = null;

/** Every part of an edit that can change its outcome, as one string. */
function fieldEditKey(edit: SiteDefinitionEdit): string {
  return JSON.stringify([
    edit.path,
    edit.format ?? "plainText",
    edit.value,
    edit.language ?? null,
    edit.basis === undefined ? "no basis" : edit.basis,
  ]);
}

/** `fieldEditOutcome` with no memo. */
function checkedFieldEditOutcome(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): FieldEditOutcome {
  const outcome = fieldEditStepOutcome(definition, edit, pageComponents);
  if (outcome.definition === null) return outcome;
  const siteRule = editableFieldBindings(definition, pageComponents).find(
    ({ field }) => field.path === edit.path,
  )?.siteRule;
  const siteRefusal =
    siteRule?.(outcome.definition, edit.value, edit.language) ?? null;
  if (siteRefusal !== null) return { definition: null, refusal: siteRefusal };
  if (!passesFinalCheckOnce(definition, pageComponents)) return outcome;
  if (
    !passesFinalCheck(
      outcome.definition,
      [edit],
      definitionCheck(pageComponents),
      pageComponents,
    )
  ) {
    return { definition: null, refusal: cannotStoreText };
  }
  finalCheckResultsFor(pageComponents).set(outcome.definition, true);
  return outcome;
}

/**
 * One field edit by the field's own rules only, with no rule for the whole
 * site: the new definition, or `null` when a rule of the field refuses it
 * (#525). A batch (a patch, a design preset, a merge of another tab's save)
 * folds its edits with this, and then judges its result once, as the save
 * does. A single edit that the owner types goes through
 * `updateEditableSiteField`.
 */
export function applyEditableSiteFieldStep(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): SiteDefinition | null {
  return fieldEditStepOutcome(definition, edit, pageComponents).definition;
}

/**
 * Whether a batch of edits breaks the save's final check: `before` passed
 * it and `after`, the batch's result, fails it (#525). A batch folded with
 * `applyEditableSiteFieldStep` is judged by this once, at the end, the way
 * the shared rule judges one edit. A `before` that already failed keeps
 * the field rules only.
 */
export function breaksFinalCheck(
  before: SiteDefinition,
  after: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
  pageComponents?: PageComponentRegistry,
): boolean {
  if (!passesFinalCheckOnce(before, pageComponents)) return false;
  const passed = passesFinalCheck(
    after,
    edits,
    definitionCheck(pageComponents),
    pageComponents,
  );
  if (passed) finalCheckResultsFor(pageComponents).set(after, true);
  return !passed;
}

export function updateEditableSiteField(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): SiteDefinition | null {
  return fieldEditOutcome(definition, edit, pageComponents).definition;
}

/**
 * Why one field edit is refused, as a sentence the owner reads, or `null`
 * when `updateEditableSiteField` accepts it (#485). The editor's field list
 * shows the sentence at the field while the owner types.
 *
 * A required plain text that is blank, or only spaces, is refused in every
 * language, as the save refuses it (#487). A required rich text with no
 * visible text (empty, only spaces, or only pictures) is refused in every
 * language too (#516).
 *
 * A text that the field's write step stores as an empty text is refused
 * when the typed text holds a letter or a number, so no typed word goes
 * away without a message. This check is for one field edit.
 * `applySiteDefinitionEdits` does not make it, so a batch can still send a
 * share image's address and description in either order.
 */
export function siteFieldEditRefusal(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
  pageComponents?: PageComponentRegistry,
): string | null {
  return fieldEditOutcome(definition, edit, pageComponents).refusal;
}

/**
 * The save's sentence for a batch whose result fails the final check when
 * not every edit is a blog post edit (#525). It names no field.
 */
export const draftRefusal = "One of these changes does not fit the site's rules.";

/**
 * Apply a batch of field edits, or refuse the whole batch with one message
 * per refused path. Give `pageComponents` to accept the text of
 * installation-registered sections (`listEditableSiteFields`).
 */
export function applySiteDefinitionEdits(
  definition: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
  isDefinition: (value: unknown) => value is SiteDefinition = isSiteDefinition,
  pageComponents?: PageComponentRegistry,
): SiteDefinitionEditResult {
  // A repeated section id is refused first, with a sentence that names the id
  // and its pages (ADR-0072). An edit cannot change a section id, so the
  // definition the edits start from is the one to check.
  requireUniqueSectionIds(definition);
  const bindings = new Map(
    editableFieldBindings(definition, pageComponents).map((binding) => [
      binding.field.path,
      binding,
    ]),
  );
  const errors = Object.create(null) as Record<string, string>;
  const { languages } = definition.site;
  const translatablePaths = new Set(
    edits.some((edit) => isTranslationEdit(definition, edit))
      ? listTranslatableSiteFields(definition, pageComponents).map(
          ({ path }) => path,
        )
      : [],
  );
  for (const edit of edits) {
    // The first error at a path is the one shown. A later edit at the same
    // path does not replace it.
    if (errors[edit.path] !== undefined) continue;
    const noMainImage = postWithoutMainImageRefusal(definition, edit.path);
    if (noMainImage !== null) {
      errors[edit.path] = noMainImage;
    } else if (
      isTranslationEdit(definition, edit) &&
      !isTranslationLanguage(languages, edit.language)
    ) {
      errors[edit.path] = `This site has no other language ${edit.language}.`;
    } else if (
      isTranslationEdit(definition, edit) &&
      !translatablePaths.has(edit.path)
    ) {
      errors[edit.path] = "This field is the same in every language.";
    } else if (!bindings.has(edit.path)) {
      errors[edit.path] =
        `This field is not in Site Definition ${definition.definitionVersion}.`;
    } else {
      const binding = bindings.get(edit.path)!;
      const failure =
        textRefusal(definition, edit, binding) ??
        basisRefusal(definition, edit, binding);
      if (failure !== null) {
        errors[edit.path] = failure;
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  let draft = structuredClone(
    definition,
  ) as unknown as MutableSiteDefinition;
  const editedPostIds = new Set<string>();
  for (const edit of edits) {
    const binding = bindings.get(edit.path)!;
    if (binding.blogPostId !== undefined) {
      editedPostIds.add(binding.blogPostId);
    }
    if (isTranslationEdit(definition, edit)) continue;
    binding.write(draft, edit.value);
  }
  normalizeSeoShareImages(draft);
  // Translations are written after the default-language text, so each
  // `basis` is a copy of the text this same save leaves in the field.
  let translated = draft as unknown as SiteDefinition;
  for (const edit of edits) {
    if (!isTranslationEdit(definition, edit)) continue;
    translated = carriesBasis(edit)
      ? setTranslationEntry(
          translated,
          edit.language,
          edit.path,
          translationEntryOf(edit),
          pageComponents,
        )
      : setTranslation(
          translated,
          edit.language,
          edit.path,
          translationValue(edit),
          pageComponents,
        );
  }
  // A new object, not a change in place: `setTranslation` has listed the
  // fields of `draft`, and that list is kept for the `draft` object
  // (`editableFieldBindings`).
  if (translated !== (draft as unknown as SiteDefinition)) {
    draft = structuredClone(translated) as unknown as MutableSiteDefinition;
  }
  for (const postId of editedPostIds) {
    const post = draft.blog.posts.find(({ id }) => id === postId);
    if (post !== undefined) {
      post.revision += 1;
    }
  }
  const postsBySlug = new Map<string, string[]>();
  for (const post of draft.blog.posts) {
    const postIds = postsBySlug.get(post.slug) ?? [];
    postIds.push(post.id);
    postsBySlug.set(post.slug, postIds);
  }
  const duplicateSlugErrors = Object.create(null) as Record<string, string>;
  for (const postIds of postsBySlug.values()) {
    if (postIds.length < 2) {
      continue;
    }
    for (const postId of postIds) {
      duplicateSlugErrors[`${postId}.slug`] =
        "Choose a URL slug that is unique within this site.";
    }
  }
  if (Object.keys(duplicateSlugErrors).length > 0) {
    return { ok: false, errors: duplicateSlugErrors };
  }
  // The rules that compare a value with the rest of the site are judged on
  // the draft with every edit of the batch (#525). Only the last edit of a
  // field in a language is in the draft, so only that edit is judged.
  const siteErrors = Object.create(null) as Record<string, string>;
  const judged = new Set<string>();
  for (const edit of [...edits].reverse()) {
    const language = isTranslationEdit(definition, edit)
      ? edit.language
      : undefined;
    const key = JSON.stringify([edit.path, language ?? null]);
    if (judged.has(key)) continue;
    judged.add(key);
    if (siteErrors[edit.path] !== undefined) continue;
    const siteRefusal =
      bindings
        .get(edit.path)
        ?.siteRule?.(draft as unknown as SiteDefinition, edit.value, language) ??
      null;
    if (siteRefusal !== null) siteErrors[edit.path] = siteRefusal;
  }
  if (Object.keys(siteErrors).length > 0) {
    return { ok: false, errors: siteErrors };
  }
  requireUniqueSiteFieldPaths(
    draft as unknown as SiteDefinition,
    pageComponents,
  );
  if (
    !passesFinalCheck(
      draft as unknown as SiteDefinition,
      edits,
      isDefinition,
      pageComponents,
    )
  ) {
    // A batch of blog post edits only keeps the blog sentence, which the
    // blog's refusal record reads. Any other batch names no field (#525).
    const onlyBlogPosts =
      edits.length > 0 &&
      edits.every((edit) => bindings.get(edit.path)?.blogPostId !== undefined);
    return {
      ok: false,
      errors: onlyBlogPosts
        ? { blog: "The blog post does not match the current schema." }
        : { draft: draftRefusal },
    };
  }
  return {
    ok: true,
    definition: draft as unknown as SiteDefinition,
  };
}
