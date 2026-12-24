/**
 * Where a side-panel text sits in its section (#506).
 *
 * Puck names a field in a list with brackets and the item's index, such as
 * `notes[0].body`. The canvas and the section's check name the same text
 * with dots: `notes.0.body`.
 */
export function panelTextPath(puckFieldName: string): string {
  return puckFieldName.replace(/\[(\d+)\]/gu, ".$1");
}

/**
 * The key that the section's check (`validate`) gives for a side-panel
 * text, such as `section_proof.attribution`. A registered section keeps its
 * texts under `props`: `section_story.props.notes.0.body`. A list item is
 * named by its index, as the check names it.
 */
export function panelTextErrorKey(
  sectionId: string,
  registered: boolean,
  path: string,
): string {
  return registered ? `${sectionId}.props.${path}` : `${sectionId}.${path}`;
}
