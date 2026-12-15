import { describe, expect, it } from "vitest";

import {
  listEditableSiteFields,
  referenceSiteDefinition,
  updateEditableSiteField,
  type SiteDefinition,
  type SiteDefinitionEdit,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  contentEditorReducer,
  createContentEditorState,
  type ContentEditorState,
} from "./content-editor-history";
import {
  recoveryEditKey,
  translationRecoveryValues,
} from "./content-editor-recovery";

/**
 * #339: a revision saved in another tab that merges without a conflict keeps
 * the undo history. Each step is merged onto the new revision. A step that
 * would write over the other tab's change is dropped, with every step past
 * it, and the owner is told.
 */
const registry = installedPageComponentRegistry;
const title = "section_hero.title";
const quote = "section_proof.quote";

const twoLanguages: SiteDefinition = {
  ...referenceSiteDefinition,
  site: {
    ...referenceSiteDefinition.site,
    languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
  },
};

/** The default-language text at `path`. */
function text(definition: SiteDefinition, path: string): string | undefined {
  return listEditableSiteFields(definition, registry).find(
    (field) => field.path === path,
  )?.value;
}

/** The French text at `path`, or undefined when there is none. */
function french(definition: SiteDefinition, path: string): string | undefined {
  return new Map(translationRecoveryValues(definition)).get(
    recoveryEditKey({ language: "fr", path }),
  );
}

/** `definition` with one field changed, as another tab would save it. */
function savedElsewhere(
  definition: SiteDefinition,
  edit: SiteDefinitionEdit,
): SiteDefinition {
  const changed = updateEditableSiteField(definition, edit, registry);
  if (changed === null) throw new Error(`cannot change ${edit.path}`);
  return changed;
}

function edit(
  state: ContentEditorState,
  change: SiteDefinitionEdit,
): ContentEditorState {
  return contentEditorReducer(state, { type: "edit", ...change });
}

/** Save the working draft, as autosave does. */
function autosave(state: ContentEditorState, revision: number): ContentEditorState {
  const saving = contentEditorReducer(state, { type: "saving" });
  return contentEditorReducer(saving, {
    type: "saved",
    definition: saving.workingDefinition,
    revision,
    sent: saving.workingDefinition,
  });
}

const notice =
  "Another tab saved changes to this draft. Undo cannot go back past them, because an earlier change of yours changed the same part of the page.";

describe("undo after another tab's save merges without a conflict (#339)", () => {
  it("keeps the default-language undo step, and undo and redo work on the merged draft", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const edited = edit(start, { path: title, value: "Local headline" });
    const elsewhere = savedElsewhere(referenceSiteDefinition, {
      path: quote,
      value: "Saved in another tab",
    });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(merged.status).toBe("dirty");
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(text(undone.workingDefinition, title)).toBe(
      text(referenceSiteDefinition, title),
    );
    expect(text(undone.workingDefinition, quote)).toBe("Saved in another tab");
    expect(undone.status).toBe("saved");

    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(text(redone.workingDefinition, title)).toBe("Local headline");
    expect(text(redone.workingDefinition, quote)).toBe("Saved in another tab");
  });

  it("drops an undo step that would write over the other tab's change, and says so", () => {
    // The confirmed title is "a". The owner changes it to "a1" and autosave
    // stores it, so the undo step holds "a". The other tab then saves "a2".
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const saved = autosave(edit(start, { path: title, value: "a1" }), 2);
    expect(saved.past).toHaveLength(1);
    const elsewhere = savedElsewhere(saved.persistedDefinition, {
      path: title,
      value: "a2",
    });

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 3,
    });

    expect(merged.status).toBe("saved");
    expect(text(merged.workingDefinition, title)).toBe("a2");
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(notice);
  });

  it("keeps a nearer undo step when an older one is dropped", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    // Older step: the title "a" before "a1" was saved.
    const saved = autosave(edit(start, { path: title, value: "a1" }), 2);
    // Nearer step: the quote before this unsaved edit.
    const edited = edit(saved, { path: quote, value: "Local quote" });
    const elsewhere = savedElsewhere(saved.persistedDefinition, {
      path: title,
      value: "a2",
    });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 3,
    });
    expect(merged.status).toBe("dirty");
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBe(notice);

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(text(undone.workingDefinition, title)).toBe("a2");
    expect(text(undone.workingDefinition, quote)).toBe(
      text(referenceSiteDefinition, quote),
    );
    expect(undone.status).toBe("saved");
    // The older step is gone, so a second Undo changes nothing.
    expect(contentEditorReducer(undone, { type: "undo" })).toBe(undone);
  });
  it("drops a redo step that would write over the other tab's change, and names Redo", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    // The redo step holds "a1"; the working draft is back at the confirmed
    // title.
    const undone = contentEditorReducer(
      edit(start, { path: title, value: "a1" }),
      { type: "undo" },
    );
    expect(undone.future).toHaveLength(1);
    const elsewhere = savedElsewhere(referenceSiteDefinition, {
      path: title,
      value: "a2",
    });

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });

    expect(merged.status).toBe("saved");
    expect(text(merged.workingDefinition, title)).toBe("a2");
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBe(
      "Another tab saved changes to this draft. Undo and Redo cannot go back past them, because an earlier change of yours changed the same part of the page.",
    );
  });

  it("keeps a French undo step when another tab changes English text", () => {
    const start = createContentEditorState({ definition: twoLanguages, revision: 1 });
    const edited = edit(start, { path: title, value: "Titre local", language: "fr" });
    const elsewhere = savedElsewhere(twoLanguages, {
      path: quote,
      value: "Saved in another tab",
    });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(merged.status).toBe("dirty");
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(french(undone.workingDefinition, title)).toBe(
      french(twoLanguages, title),
    );
    expect(text(undone.workingDefinition, quote)).toBe("Saved in another tab");
    expect(undone.status).toBe("saved");

    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(french(redone.workingDefinition, title)).toBe("Titre local");
    expect(text(redone.workingDefinition, quote)).toBe("Saved in another tab");
  });

  it("drops a French undo step that would write over the other tab's French, and says so", () => {
    const start = createContentEditorState({ definition: twoLanguages, revision: 1 });
    // The undo step holds no French title; the saved French is "Titre 1".
    const saved = autosave(
      edit(start, { path: title, value: "Titre 1", language: "fr" }),
      2,
    );
    const elsewhere = savedElsewhere(saved.persistedDefinition, {
      path: title,
      value: "Titre 2",
      language: "fr",
    });

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 3,
    });

    expect(merged.status).toBe("saved");
    expect(french(merged.workingDefinition, title)).toBe("Titre 2");
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(notice);
  });

  it("still clears the history when the merge itself conflicts", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const edited = edit(
      edit(start, { path: quote, value: "Local quote" }),
      { path: title, value: "Local headline" },
    );
    const elsewhere = savedElsewhere(referenceSiteDefinition, {
      path: title,
      value: "Other headline",
    });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });

    expect(merged.status).toBe("conflict");
    expect(merged.errors[title]).toBe(
      "This field changed elsewhere. Reload latest to reconcile your unsaved value.",
    );
    expect(merged.past).toEqual([]);
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBeUndefined();
  });
});
