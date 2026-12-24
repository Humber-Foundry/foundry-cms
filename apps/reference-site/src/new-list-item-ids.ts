import {
  projectedItemIdPattern,
  type PageComponentRegistration,
} from "@humber-foundry/site-definition";

/**
 * The id of a list item that the Owner makes in the side panel (#506).
 *
 * In a registered section, each item of a list gets an id that the list does
 * not declare (ADR-0052 section 2). The id names the item's texts and their
 * translations (ADR-0059). So a new item gets its own id once, when the
 * Owner makes it, before the editor holds it. The id is never used again:
 * a deleted item's translations can stay in the draft, and a new item must
 * not take them.
 *
 * The save's `assignRegisteredItemIds` gives the first free number,
 * `<sectionId>_item_<n>`, to an item with no id. This module gives
 * `<sectionId>_item_r` and 16 random lowercase hex characters instead. The
 * letter `r` keeps it apart from every numbered id. `assignRegisteredItemIds`
 * keeps a valid id as it is, so the save stores the id this module gives.
 */

type Field = PageComponentRegistration["fields"][string];
type Fields = PageComponentRegistration["fields"];

/** 16 lowercase hex characters from 8 random bytes. */
export function randomItemIdPart(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A new item id for the section that no id in `taken` is. */
export function newListItemId(
  sectionId: string,
  taken: ReadonlySet<string>,
  randomPart: () => string = randomItemIdPart,
): string {
  for (;;) {
    const id = `${sectionId}_item_r${randomPart()}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * True for a list whose items get the id the list does not declare. A list
 * that declares its own `id` keeps its own rule.
 */
export function hasImplicitItemId(field: Field | undefined): field is Field & Readonly<{ control: "array"; fields: Fields }> {
  return field?.control === "array" && !Object.hasOwn(field.fields, "id");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValidId(item: Record<string, unknown>): item is Record<string, unknown> & { id: string } {
  return typeof item.id === "string" && projectedItemIdPattern.test(item.id);
}

/**
 * The list `value` of the list field `field`, where each item with no valid
 * id, or with an id that an earlier item of the list has, gets a new id.
 * "Duplicate" copies an item with its id, so the later of the two gets the
 * new id. An item that gets a new id also gives new ids to the items of the
 * lists inside it, because a copy carries their ids too.
 *
 * When every id is present and different, it returns `value` itself, so the
 * editor gets the same value and makes no other change.
 */
export function withNewListItemIds(
  sectionId: string,
  field: Field,
  value: unknown,
  randomPart: () => string = randomItemIdPart,
): unknown {
  if (!hasImplicitItemId(field) || !Array.isArray(value)) return value;
  const seen = new Set<string>();
  let changed = false;
  const items = value.map((item: unknown) => {
    if (!isRecord(item)) return item;
    if (hasValidId(item) && !seen.has(item.id)) {
      seen.add(item.id);
      return item;
    }
    changed = true;
    const taken = new Set([...seen, ...idsOf(value)]);
    const id = newListItemId(sectionId, taken, randomPart);
    seen.add(id);
    return { ...renewNestedIds(sectionId, field.fields, item, randomPart), id };
  });
  return changed ? items : value;
}

/** The valid ids of the items of a list. */
function idsOf(items: readonly unknown[]): string[] {
  return items.flatMap((item) => (isRecord(item) && hasValidId(item) ? [item.id] : []));
}

/** `record` with a new id for every item of every implicit-id list inside it. */
function renewNestedIds(
  sectionId: string,
  fields: Fields,
  record: Record<string, unknown>,
  randomPart: () => string,
): Record<string, unknown> {
  const next = { ...record };
  for (const [key, field] of Object.entries(fields)) {
    const value = next[key];
    if (hasImplicitItemId(field) && Array.isArray(value)) {
      const taken = new Set<string>();
      next[key] = value.map((item: unknown) => {
        if (!isRecord(item)) return item;
        const id = newListItemId(sectionId, taken, randomPart);
        taken.add(id);
        return { ...renewNestedIds(sectionId, field.fields, item, randomPart), id };
      });
    } else if (field.control === "object" && isRecord(value)) {
      next[key] = renewNestedIds(sectionId, field.fields, value, randomPart);
    }
  }
  return next;
}

/**
 * The registered field that Puck's field name names, or `undefined`. Puck
 * names a field inside a list with the item's index, such as
 * `rows[0].cells`; the index does not change which field it is.
 */
export function registeredFieldOf(fields: Fields, puckFieldName: string): Field | undefined {
  const keys = puckFieldName.replace(/\[\d+\]/gu, "").split(".");
  let current: Fields | undefined = fields;
  let field: Field | undefined;
  for (const key of keys) {
    field = current !== undefined && Object.hasOwn(current, key) ? current[key] : undefined;
    if (field === undefined) return undefined;
    current = field.control === "array" || field.control === "object" ? field.fields : undefined;
  }
  return field;
}
