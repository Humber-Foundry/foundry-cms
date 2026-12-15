import { describe, expect, it } from "vitest";

import {
  findTranslation,
  listEditableSiteFields,
  homePage,
  referenceSiteDefinition,
  setSectionHiddenIn,
  setTranslationEntry,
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

// The three notices for #339.
const undoNotice =
  "Another tab saved changes to your draft. Undo cannot go back past them, because an earlier change of yours changed the same part of the page.";
const redoNotice =
  "Another tab saved changes to your draft. Some changes you undid cannot be redone, because the other tab changed the same part of the page.";
const bothNotice =
  "Another tab saved changes to your draft. Undo cannot go back past them, and some changes you undid cannot be redone, because the other tab changed the same part of the page.";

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

  it("keeps the undo step when another tab's save arrives while this tab's save runs", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const saving = contentEditorReducer(
      edit(start, { path: title, value: "Local headline" }),
      { type: "saving" },
    );
    const footer = `${referenceSiteDefinition.site.id}.footer`;

    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: savedElsewhere(referenceSiteDefinition, {
        path: footer,
        value: "Footer from another tab",
      }),
      revision: 2,
      sent: saving.workingDefinition,
    });
    expect(merged.status).toBe("saving");
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(text(undone.workingDefinition, title)).toBe(
      text(referenceSiteDefinition, title),
    );
    expect(text(undone.workingDefinition, footer)).toBe("Footer from another tab");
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
    expect(merged.historyNotice).toBe(undoNotice);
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
    expect(merged.historyNotice).toBe(undoNotice);

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(text(undone.workingDefinition, title)).toBe("a2");
    expect(text(undone.workingDefinition, quote)).toBe(
      text(referenceSiteDefinition, quote),
    );
    expect(undone.status).toBe("saved");
    // The older step is gone, so a second Undo changes nothing.
    expect(contentEditorReducer(undone, { type: "undo" })).toBe(undone);
  });

  it("drops a redo step that would write over the other tab's change, and says some changes cannot be redone", () => {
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
    expect(merged.historyNotice).toBe(redoNotice);
  });

  it("keeps a nearer redo step when a farther one is dropped, and says so", () => {
    // Two edits, both undone. The nearer redo step brings back the title;
    // the farther one also brings back the quote, which the other tab
    // then changes.
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    let state = edit(start, { path: title, value: "Local headline" });
    state = edit(state, { path: quote, value: "Local quote" });
    state = contentEditorReducer(state, { type: "undo" });
    state = contentEditorReducer(state, { type: "undo" });
    expect(state.future).toHaveLength(2);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: savedElsewhere(referenceSiteDefinition, {
        path: quote,
        value: "Quote from another tab",
      }),
      revision: 2,
    });
    expect(merged.future).toHaveLength(1);
    expect(merged.historyNotice).toBe(redoNotice);

    const redone = contentEditorReducer(merged, { type: "redo" });
    expect(text(redone.workingDefinition, title)).toBe("Local headline");
    expect(text(redone.workingDefinition, quote)).toBe("Quote from another tab");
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
    expect(merged.historyNotice).toBe(undoNotice);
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
  it("drops an undo step that the other tab's save makes the same as the draft, without a notice", () => {
    // The owner changes the title to "Same", and the other tab saves "Same"
    // too. Going back to the step before the edit would now change nothing.
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const edited = edit(start, { path: title, value: "Same" });
    const elsewhere = savedElsewhere(referenceSiteDefinition, {
      path: title,
      value: "Same",
    });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });

    expect(text(merged.workingDefinition, title)).toBe("Same");
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBeUndefined();
  });
  it("drops undo and redo steps together, and names both", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    // Undo step: the title "a" before "a1" was saved. Redo step: "a2",
    // which the owner undid.
    const saved = autosave(edit(start, { path: title, value: "a1" }), 2);
    const undone = contentEditorReducer(
      edit(saved, { path: title, value: "a2" }),
      { type: "undo" },
    );
    expect(text(undone.workingDefinition, title)).toBe("a1");
    const elsewhere = savedElsewhere(saved.persistedDefinition, {
      path: title,
      value: "a3",
    });

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 3,
    });

    expect(text(merged.workingDefinition, title)).toBe("a3");
    expect(merged.past).toEqual([]);
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBe(bothNotice);
  });
});

describe("how long the notice about dropped steps stays (#339)", () => {
  /**
   * A merge that dropped the older undo step and kept the nearer one. The
   * owner had saved the title "a1"; the other tab saved "a2".
   */
  function withNotice(): ContentEditorState {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const saved = autosave(edit(start, { path: title, value: "a1" }), 2);
    const edited = edit(saved, { path: quote, value: "Local quote" });
    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: savedElsewhere(saved.persistedDefinition, { path: title, value: "a2" }),
      revision: 3,
    });
    expect(merged.historyNotice).toBe(undoNotice);
    return merged;
  }

  it("ends at the owner's next edit", () => {
    const edited = edit(withNotice(), { path: quote, value: "Another quote" });
    expect(edited.historyNotice).toBeUndefined();
  });

  it("ends at the owner's next Undo", () => {
    const undone = contentEditorReducer(withNotice(), { type: "undo" });
    expect(undone.past).toEqual([]);
    expect(undone.historyNotice).toBeUndefined();
  });

  it("ends at the owner's next Redo", () => {
    // The redo step holds the local quote, which merges without a conflict.
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    const saved = autosave(edit(start, { path: title, value: "a1" }), 2);
    const undone = contentEditorReducer(
      edit(saved, { path: quote, value: "Local quote" }),
      { type: "undo" },
    );
    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: savedElsewhere(saved.persistedDefinition, { path: title, value: "a2" }),
      revision: 3,
    });
    expect(merged.historyNotice).toBe(undoNotice);
    expect(merged.future).toHaveLength(1);

    const redone = contentEditorReducer(merged, { type: "redo" });
    expect(text(redone.workingDefinition, quote)).toBe("Local quote");
    expect(text(redone.workingDefinition, title)).toBe("a2");
    expect(redone.historyNotice).toBeUndefined();
  });

  it("ends at the next merge from another tab that drops nothing", () => {
    const state = withNotice();
    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: savedElsewhere(state.persistedDefinition, {
        path: `${referenceSiteDefinition.site.id}.footer`,
        value: "Footer from another tab",
      }),
      revision: 4,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();
  });

  it("is replaced by the next merge that drops steps again", () => {
    const start = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    // Undo step: the quote before "q1" was saved. Redo step: the title "a1",
    // which the owner undid.
    const saved = autosave(edit(start, { path: quote, value: "q1" }), 2);
    const undone = contentEditorReducer(
      edit(saved, { path: title, value: "a1" }),
      { type: "undo" },
    );
    // The other tab changes the title: the redo step is dropped.
    const first = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: savedElsewhere(saved.persistedDefinition, { path: title, value: "a2" }),
      revision: 3,
    });
    expect(first.past).toHaveLength(1);
    expect(first.historyNotice).toBe(redoNotice);

    // The other tab then changes the quote: the undo step is dropped too.
    const second = contentEditorReducer(first, {
      type: "externalRevision",
      definition: savedElsewhere(first.persistedDefinition, { path: quote, value: "q2" }),
      revision: 4,
    });
    expect(text(second.workingDefinition, quote)).toBe("q2");
    expect(second.past).toEqual([]);
    expect(second.historyNotice).toBe(undoNotice);
  });
});

describe("the size of the undo history (#339)", () => {
  it("keeps at most 100 undo steps and drops the oldest one", () => {
    let state = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    for (let index = 1; index <= 101; index += 1) {
      state = edit(state, { path: title, value: `Headline ${index}` });
    }
    expect(state.past).toHaveLength(100);
    // The oldest step held the title before the first edit. It is gone, so
    // the oldest step left holds "Headline 1".
    expect(text(state.past[0]!, title)).toBe("Headline 1");
    expect(text(state.past.at(-1)!, title)).toBe("Headline 100");
  });

  it("keeps at most 100 redo steps", () => {
    let state = createContentEditorState({ definition: referenceSiteDefinition, revision: 1 });
    for (let index = 1; index <= 101; index += 1) {
      state = edit(state, { path: title, value: `Headline ${index}` });
    }
    for (let index = 1; index <= 101; index += 1) {
      state = contentEditorReducer(state, { type: "undo" });
    }
    expect(state.past).toEqual([]);
    expect(state.future).toHaveLength(100);
    expect(text(state.workingDefinition, title)).toBe("Headline 1");
  });
});

describe("a step that differs from the confirmed French only in its basis (#339, Codex round 1)", () => {
  // The confirmed French title is "Titre" checked against the English
  // title. The step holds the same French text checked against older
  // English. The other tab saves new French text, "Titre nouveau".
  const english = text(twoLanguages, title)!;
  const french = (value: string, basis: string) =>
    setTranslationEntry(twoLanguages, "fr", title, { value, basis }, registry);
  const confirmed = french("Titre", english);
  const step = french("Titre", "Older English title");
  const elsewhere = french("Titre nouveau", english);

  function frenchEntry(definition: SiteDefinition) {
    return findTranslation(definition, "fr", title, registry);
  }

  it("drops the undo step, because Undo would write over the other tab's French", () => {
    let state = createContentEditorState({ definition: confirmed, revision: 1 });
    state = contentEditorReducer(state, { type: "compose", definition: step });
    state = contentEditorReducer(state, { type: "compose", definition: confirmed });
    expect(state.past.at(-1)).toEqual(step);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(frenchEntry(merged.workingDefinition)?.value).toBe("Titre nouveau");
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(undoNotice);
  });

  it("drops the redo step, because Redo would write over the other tab's French", () => {
    let state = createContentEditorState({ definition: confirmed, revision: 1 });
    state = contentEditorReducer(state, { type: "compose", definition: step });
    state = contentEditorReducer(state, { type: "undo" });
    expect(state.future).toEqual([step]);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 2,
    });
    expect(frenchEntry(merged.workingDefinition)?.value).toBe("Titre nouveau");
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBe(redoNotice);
  });
});

describe("a step that changed a section's languages (#339, Codex round 2)", () => {
  const threeLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: {
        default: "en",
        available: ["en", "fr", "es"],
        addressMode: "single",
      },
    },
  };
  const homeId = homePage(threeLanguages).id;
  const hide = (
    definition: SiteDefinition,
    sectionId: string,
    language: string,
  ) => setSectionHiddenIn(definition, homeId, sectionId, language, true);
  const hiddenIn = (definition: SiteDefinition, sectionId: string) =>
    homePage(definition).sections.find(({ id }) => id === sectionId)?.hiddenIn ?? [];

  it("drops the undo step, because Undo would also show the section in Spanish again", () => {
    // This tab saves "Hide in French", so the undo step shows the hero in
    // every language. The other tab then also hides the hero in Spanish.
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hidden = hide(threeLanguages, "section_hero", "fr");
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: hidden }),
      2,
    );
    expect(saved.past).toHaveLength(1);

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hidden, "section_hero", "es"),
      revision: 3,
    });

    expect(hiddenIn(merged.workingDefinition, "section_hero")).toEqual(["fr", "es"]);
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(undoNotice);
  });

  it("drops the redo step, because Redo would also show the section in Spanish again", () => {
    // The redo step hides the hero in French. The owner undid it, and the
    // other tab then hides the hero in Spanish.
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const undone = contentEditorReducer(
      contentEditorReducer(start, {
        type: "compose",
        definition: hide(threeLanguages, "section_hero", "fr"),
      }),
      { type: "undo" },
    );
    expect(undone.future).toHaveLength(1);

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_hero", "es"),
      revision: 2,
    });

    expect(hiddenIn(merged.workingDefinition, "section_hero")).toEqual(["es"]);
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBe(redoNotice);
  });

  it("keeps the undo step when the other tab changes another section's languages", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hidden = hide(threeLanguages, "section_hero", "fr");
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: hidden }),
      2,
    );

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hidden, "section_proof", "es"),
      revision: 3,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(hiddenIn(undone.workingDefinition, "section_hero")).toEqual([]);
    expect(hiddenIn(undone.workingDefinition, "section_proof")).toEqual(["es"]);
  });
});
