import {
  assignRegisteredItemIds,
  mergePageComponentFieldEdit,
  type PageComponentRegistration,
  type PageSection,
} from "@humber-foundry/site-definition";

/**
 * A section from Puck's props, built the way `accept` builds it before the
 * check (`puckDataToDefinition` in `page-composition-puck.ts`), so the
 * side-panel check sees what the save would see (#506):
 *
 * - each editable field goes through `mergePageComponentFieldEdit`, which
 *   keeps only the fields a list item declares, and the item's id;
 * - a registered section's new list item gets its id from
 *   `assignRegisteredItemIds`.
 *
 * It works on a copy. `assignRegisteredItemIds` changes the object it is
 * given, and Puck's own props must not change.
 */
export function sectionAsSaveBuildsIt(
  registration: Pick<PageComponentRegistration, "fields" | "editableFields">,
  section: PageSection,
): PageSection {
  const built = structuredClone(section) as unknown as Record<string, unknown>;
  const target =
    section.type === "registered"
      ? (built.props as Record<string, unknown>)
      : built;
  for (const property of registration.editableFields) {
    const field = registration.fields[property];
    if (field === undefined || target[property] === undefined) continue;
    target[property] = mergePageComponentFieldEdit(
      field,
      target[property],
      target[property],
    );
  }
  if (section.type === "registered") assignRegisteredItemIds(built);
  return built as unknown as PageSection;
}
