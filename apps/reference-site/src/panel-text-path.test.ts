import { describe, expect, it } from "vitest";

import { panelTextErrorKey, panelTextPath } from "./panel-text-path";

/**
 * Where a side-panel text sits in its section (#506). Puck names a field in
 * a list with brackets, such as `notes[0].body`. The section's check names
 * the same text with dots and the item's index. A registered section keeps
 * its texts under `props`.
 */

describe("panelTextPath (#506)", () => {
  it.each([
    { name: "a text of the section", field: "attribution", expected: "attribution" },
    { name: "a text in a list item", field: "notes[0].body", expected: "notes.0.body" },
    { name: "a text in a list in a list item", field: "items[2].links[10].label", expected: "items.2.links.10.label" },
  ])("gives the props path of $name", ({ field, expected }) => {
    expect(panelTextPath(field)).toBe(expected);
  });
});

describe("panelTextErrorKey (#506)", () => {
  it.each([
    {
      name: "a typed section's text",
      sectionId: "section_proof",
      registered: false,
      path: "attribution",
      expected: "section_proof.attribution",
    },
    {
      name: "a registered section's text",
      sectionId: "section_newsletter",
      registered: true,
      path: "title",
      expected: "section_newsletter.props.title",
    },
    {
      name: "a registered section's text in a list item",
      sectionId: "section_story",
      registered: true,
      path: "notes.0.body",
      expected: "section_story.props.notes.0.body",
    },
  ])("gives the check's key of $name", ({ sectionId, registered, path, expected }) => {
    expect(panelTextErrorKey(sectionId, registered, path)).toBe(expected);
  });
});
