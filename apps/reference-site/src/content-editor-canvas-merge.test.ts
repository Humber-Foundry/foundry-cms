import { describe, expect, it } from "vitest";

import {
  referenceSiteDefinition,
  updateEditableSiteField,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  contentEditorReducer,
  createContentEditorState,
} from "./content-editor-history";

/**
 * #427: the canvas redraws the texts that another tab's save changed. The
 * editor state counts each merge that changed the working draft, so the
 * canvas knows when to take the merged text. The canvas is not rebuilt, so
 * the count of rebuilds (`projectionVersion`) does not change.
 */
const registry = installedPageComponentRegistry;

function withTitle(definition: SiteDefinition, value: string): SiteDefinition {
  const changed = updateEditableSiteField(
    definition,
    { path: "section_hero.title", value },
    registry,
  );
  if (changed === null) throw new Error("cannot change the title");
  return changed;
}

describe("the merge count for the canvas (#427)", () => {
  it("starts at zero", () => {
    const state = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    expect(state.mergeVersion).toBe(0);
  });

  it("goes up by one when another tab's save changes the working draft, and the canvas is not rebuilt", () => {
    const state = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: withTitle(referenceSiteDefinition, "Title from another tab"),
      revision: 2,
    });
    expect(merged.mergeVersion).toBe(1);
    expect(merged.projectionVersion).toBe(state.projectionVersion);
  });

  it("does not change when another tab's save leaves the working draft as it was", () => {
    const state = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: referenceSiteDefinition,
      revision: 2,
    });
    expect(merged.mergeVersion).toBe(0);
  });

  it("does not change on the owner's own edit", () => {
    const state = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 1,
    });
    const edited = contentEditorReducer(state, {
      type: "edit",
      path: "section_hero.title",
      value: "The owner's title",
    });
    expect(edited.mergeVersion).toBe(0);
  });
});
