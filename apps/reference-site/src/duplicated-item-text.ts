import {
  listTranslatableSiteFields,
  type PageComponentRegistry,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

/**
 * The texts of a list item that the Owner duplicates while the editor shows
 * a language that is not the site's default language (#506).
 *
 * Puck copies the item as the view shows it, so each text of the copy is the
 * text of the language shown. The copy has a new id, so its texts are new
 * fields, and the editor stores the text of a new field as default-language
 * text. Without this step, the translated text would become the copy's
 * default-language text.
 *
 * So each translatable text of the copy takes the default-language text of
 * the original from the working draft, which holds the Owner's unsaved
 * edits too. "Translatable" is the rule of `listTranslatableSiteFields`.
 * Every other value, such as a choice, a photo or a link, stays as Puck
 * copied it, because all languages share it. The copy then has no
 * translation, so the editor marks its texts as missing in the language
 * shown.
 */

export type DuplicatedItemPlace = Readonly<{
  /** The working draft: the stored draft with the Owner's unsaved edits. */
  definition: SiteDefinition;
  pageId: string;
  sectionId: string;
  pageComponents: PageComponentRegistry;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value`, or a value inside it, is a list item with the id `id`. */
function holdsItem(value: unknown, id: string): boolean {
  if (Array.isArray(value)) return value.some((item) => holdsItem(item, id));
  if (!isRecord(value)) return false;
  if (value.id === id) return true;
  return Object.values(value).some((child) => holdsItem(child, id));
}

/**
 * `record` with `value` at `segments`. A segment that names a list names an
 * item of the list by its id. When a segment names nothing, `record` comes
 * back unchanged.
 */
function withValueAt(
  record: Record<string, unknown>,
  segments: ReadonlyArray<string>,
  value: unknown,
): Record<string, unknown> {
  const [key, ...rest] = segments;
  if (key === undefined) return record;
  if (rest.length === 0) return { ...record, [key]: value };
  const child = record[key];
  if (Array.isArray(child)) {
    const [itemId, ...inItem] = rest;
    const index = child.findIndex((item) => isRecord(item) && item.id === itemId);
    if (index === -1) return record;
    const items = [...child];
    items[index] = withValueAt(items[index] as Record<string, unknown>, inItem, value);
    return { ...record, [key]: items };
  }
  if (isRecord(child)) return { ...record, [key]: withValueAt(child, rest, value) };
  return record;
}

/**
 * `copy` with each translatable text set to the default-language text of the
 * item `originalId` in the working draft.
 *
 * `renamed` maps each id of the original to the id of the copy: the item's
 * own id, and the ids of the items of the lists inside it. When the original
 * is not in the working draft, `copy` comes back unchanged and the console
 * gets an error, because the editor must always hold the item it copied.
 */
export function withOriginalDefaultText(
  copy: Record<string, unknown>,
  originalId: string,
  renamed: ReadonlyMap<string, string>,
  { definition, pageId, sectionId, pageComponents }: DuplicatedItemPlace,
): Record<string, unknown> {
  const section = definition.pages
    .find(({ id }) => id === pageId)
    ?.sections.find(({ id }) => id === sectionId);
  if (section === undefined || !("props" in section) || !holdsItem(section.props, originalId)) {
    console.error(
      `The list item ${originalId} is not in the working draft of the section ${sectionId}. ` +
        "Its copy keeps the text it was copied with.",
    );
    return copy;
  }
  const inSection = `${sectionId}.props.`;
  let next = copy;
  for (const field of listTranslatableSiteFields(definition, pageComponents)) {
    if (field.owner.kind !== "page" || field.owner.pageId !== pageId) continue;
    const start = field.path.startsWith(inSection)
      ? 0
      : field.path.startsWith(`${pageId}.${inSection}`)
        ? pageId.length + 1
        : -1;
    if (start === -1) continue;
    const segments = field.path.slice(start + inSection.length).split(".");
    const at = segments.indexOf(originalId);
    if (at === -1) continue;
    const inCopy = segments.slice(at + 1).map((segment) => renamed.get(segment) ?? segment);
    next = withValueAt(next, inCopy, structuredClone(field.value));
  }
  return next;
}
