import { describe, expect, it } from "vitest";

import {
  DuplicateEditableSiteFieldPathError,
  findTranslation,
  listEditableSiteFields,
  findPageById,
  homePage,
  referenceSiteDefinition,
  replacePage,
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
  mergeSectionLanguagesForTest,
  type ContentEditorState,
} from "./content-editor-history";
import { withSecondPage, secondPageId } from "./test-support/two-page-site-definition";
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

describe("another tab's save that changes a section's languages (#339, Codex round 2; #431)", () => {
  // #339 cleared the whole history when another tab changed any section's
  // hidden languages. #431 replaces that with a merge language by language,
  // so each step is kept and merged. Each test presses Undo and Redo after
  // the merge and reads the draft.
  const languages = {
    default: "en",
    available: ["en", "fr", "es"],
    addressMode: "single",
  } as const;
  const threeLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, languages },
  };
  const twoPages: SiteDefinition = {
    ...withSecondPage(),
    site: { ...withSecondPage().site, languages },
  };
  const homeId = homePage(threeLanguages).id;
  function hide(
    definition: SiteDefinition,
    sectionId: string,
    language: string,
    pageId = homeId,
  ): SiteDefinition {
    return setSectionHiddenIn(definition, pageId, sectionId, language, true);
  }

  /** The languages a section is hidden in, on whichever page holds it. */
  function hiddenIn(
    definition: SiteDefinition,
    sectionId: string,
  ): ReadonlyArray<string> | "absent" {
    for (const page of definition.pages) {
      const section = page.sections.find(({ id }) => id === sectionId);
      if (section !== undefined) return section.hiddenIn ?? [];
    }
    return "absent";
  }

  /** The id of the page that holds a section. */
  function pageOf(definition: SiteDefinition, sectionId: string): string | undefined {
    return definition.pages.find((page) =>
      page.sections.some(({ id }) => id === sectionId),
    )?.id;
  }

  /** Undo, then Redo, after the merge. */
  function undoThenRedo(state: ContentEditorState) {
    const undone = contentEditorReducer(state, { type: "undo" });
    const redone = contentEditorReducer(undone, { type: "redo" });
    return { undone, redone };
  }

  it("keeps the undo step when this tab saved a hide and the other tab hides the section in Spanish", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hidden = hide(threeLanguages, "section_hero", "fr");
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: hidden }),
      2,
    );

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hidden, "section_hero", "es"),
      revision: 3,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    // Undo takes back this tab's French hide only.
    const { undone, redone } = undoThenRedo(merged);
    expect(hiddenIn(undone.workingDefinition, "section_hero")).toEqual(["es"]);
    expect(hiddenIn(redone.workingDefinition, "section_hero")).toEqual(["fr", "es"]);
  });

  it("keeps a redo step that hides the section in French when the other tab hides it in Spanish", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const undone = contentEditorReducer(
      contentEditorReducer(start, {
        type: "compose",
        definition: hide(threeLanguages, "section_hero", "fr"),
      }),
      { type: "undo" },
    );

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_hero", "es"),
      revision: 2,
    });
    expect(merged.future).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    // Redo puts back this tab's French hide, and the Spanish hide stays.
    const after = undoThenRedo(merged);
    expect(hiddenIn(after.undone.workingDefinition, "section_hero")).toEqual(["es"]);
    expect(hiddenIn(after.redone.workingDefinition, "section_hero")).toEqual(["fr", "es"]);
  });

  it("does not let Undo remove a saved new section that the other tab hid in Spanish", () => {
    // Codex finding 1 on #339: the undo step comes from before the section
    // was added. Going back to it would remove the section and the other
    // tab's change with it, so the step is dropped, as a step that would
    // write over the other tab's change is (#431).
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const home = homePage(threeLanguages);
    const proof = home.sections.find(({ id }) => id === "section_proof")!;
    const added = replacePage(threeLanguages, {
      ...home,
      // A copy of the proof section with a new id and no items, so no
      // field path repeats.
      sections: [
        ...home.sections,
        { ...proof, id: "section_added", ...(proof.type === "proof" ? { metrics: [] } : {}) },
      ],
    });
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: added }),
      2,
    );
    expect(hiddenIn(saved.past[0]!, "section_added")).toBe("absent");

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(added, "section_added", "es"),
      revision: 3,
    });
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(undoNotice);

    const { undone, redone } = undoThenRedo(merged);
    expect(hiddenIn(undone.workingDefinition, "section_added")).toEqual(["es"]);
    expect(hiddenIn(redone.workingDefinition, "section_added")).toEqual(["es"]);
  });

  it("drops the undo step without changing the draft or the Owner's unsent typing, and shows the notice", () => {
    // The orchestrator's conditions on #431: the notice shows only when a
    // step was dropped, and a dropped step never changes the Owner's
    // current draft or unsent typing.
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const home = homePage(threeLanguages);
    const proof = home.sections.find(({ id }) => id === "section_proof")!;
    const added = replacePage(threeLanguages, {
      ...home,
      sections: [
        ...home.sections,
        { ...proof, id: "section_added", ...(proof.type === "proof" ? { metrics: [] } : {}) },
      ],
    });
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: added }),
      2,
    );
    // Unsent typing after the save.
    const typing = edit(saved, { path: title, value: "Unsent headline" });
    expect(typing.past).toHaveLength(2);

    const merged = contentEditorReducer(typing, {
      type: "externalRevision",
      definition: hide(added, "section_added", "es"),
      revision: 3,
    });
    // The nearer step (before the typing) is kept; the step from before the
    // section existed is dropped, so Undo stops after one step.
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBe(undoNotice);
    // The draft is this tab's draft with only the other tab's change added.
    expect(merged.workingDefinition).toEqual(
      hide(typing.workingDefinition, "section_added", "es"),
    );
    expect(text(merged.workingDefinition, title)).toBe("Unsent headline");

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(text(undone.workingDefinition, title)).toBe(text(threeLanguages, title));
    expect(hiddenIn(undone.workingDefinition, "section_added")).toEqual(["es"]);
    const stillThere = contentEditorReducer(undone, { type: "undo" });
    expect(stillThere.workingDefinition).toEqual(undone.workingDefinition);
  });

  it("shows no notice and keeps the whole history when the other tab changes a section's languages and no step is dropped", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    let state = edit(start, { path: title, value: "Headline 1" });
    state = edit(state, { path: title, value: "Headline 2" });
    state = edit(state, { path: quote, value: "Local quote" });
    state = contentEditorReducer(state, { type: "undo" });
    expect(state.past).toHaveLength(2);
    expect(state.future).toHaveLength(1);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_hero", "es"),
      revision: 2,
    });
    expect(merged.past).toHaveLength(2);
    expect(merged.future).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();
    expect(hiddenIn(merged.workingDefinition, "section_hero")).toEqual(["es"]);

    // Every step is still there, and each one keeps the Spanish hide.
    let back = contentEditorReducer(merged, { type: "undo" });
    expect(text(back.workingDefinition, title)).toBe("Headline 1");
    expect(hiddenIn(back.workingDefinition, "section_hero")).toEqual(["es"]);
    back = contentEditorReducer(back, { type: "undo" });
    expect(text(back.workingDefinition, title)).toBe(text(threeLanguages, title));
    expect(hiddenIn(back.workingDefinition, "section_hero")).toEqual(["es"]);
    const forward = contentEditorReducer(merged, { type: "redo" });
    expect(text(forward.workingDefinition, quote)).toBe("Local quote");
    expect(hiddenIn(forward.workingDefinition, "section_hero")).toEqual(["es"]);
  });

  it("lets Redo move a section to another page with the other tab's Spanish hide", () => {
    // Codex finding 2 on #339: the redo step moves the proof section from
    // the home page to the second page. The other tab hides it in Spanish
    // on the home page. The section is found by its id on the other page,
    // so the Spanish hide moves with it (#431).
    const start = createContentEditorState({ definition: twoPages, revision: 1 });
    const home = homePage(twoPages);
    const second = findPageById(twoPages, secondPageId)!;
    const proof = home.sections.find(({ id }) => id === "section_proof")!;
    const moved = replacePage(
      replacePage(twoPages, {
        ...home,
        sections: home.sections.filter(({ id }) => id !== "section_proof"),
      }),
      { ...second, sections: [...second.sections, proof] },
    );
    const undone = contentEditorReducer(
      contentEditorReducer(start, { type: "compose", definition: moved }),
      { type: "undo" },
    );
    expect(pageOf(undone.future[0]!, "section_proof")).toBe(secondPageId);

    const merged = contentEditorReducer(undone, {
      type: "externalRevision",
      definition: hide(twoPages, "section_proof", "es"),
      revision: 2,
    });
    expect(merged.future).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();
    expect(pageOf(merged.workingDefinition, "section_proof")).toBe(homeId);
    expect(hiddenIn(merged.workingDefinition, "section_proof")).toEqual(["es"]);

    const after = undoThenRedo(merged);
    expect(pageOf(after.undone.workingDefinition, "section_proof")).toBe(homeId);
    expect(hiddenIn(after.undone.workingDefinition, "section_proof")).toEqual(["es"]);
    expect(pageOf(after.redone.workingDefinition, "section_proof")).toBe(secondPageId);
    expect(hiddenIn(after.redone.workingDefinition, "section_proof")).toEqual(["es"]);
  });

  it("keeps the history when the other tab's save holds the hide this tab is saving", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const saving = contentEditorReducer(
      contentEditorReducer(start, {
        type: "compose",
        definition: hide(threeLanguages, "section_hero", "fr"),
      }),
      { type: "saving" },
    );
    const sent = saving.workingDefinition;

    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: sent,
      revision: 2,
      sent,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const { undone, redone } = undoThenRedo(merged);
    expect(hiddenIn(undone.workingDefinition, "section_hero")).toEqual([]);
    expect(hiddenIn(redone.workingDefinition, "section_hero")).toEqual(["fr"]);
  });

  it("keeps the history when a save is running and the other tab hides the section in Spanish", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const saving = contentEditorReducer(
      contentEditorReducer(start, {
        type: "compose",
        definition: hide(threeLanguages, "section_hero", "fr"),
      }),
      { type: "saving" },
    );

    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_hero", "es"),
      revision: 2,
      sent: saving.workingDefinition,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();
    expect(hiddenIn(merged.workingDefinition, "section_hero")).toEqual(["fr", "es"]);

    const { undone, redone } = undoThenRedo(merged);
    expect(hiddenIn(undone.workingDefinition, "section_hero")).toEqual(["es"]);
    expect(hiddenIn(redone.workingDefinition, "section_hero")).toEqual(["fr", "es"]);
  });

  it("keeps the history when neither tab changed a section's languages", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const edited = edit(start, { path: title, value: "Local headline" });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: savedElsewhere(threeLanguages, { path: quote, value: "Saved in another tab" }),
      revision: 2,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const { undone, redone } = undoThenRedo(merged);
    expect(text(undone.workingDefinition, title)).toBe(text(threeLanguages, title));
    expect(text(undone.workingDefinition, quote)).toBe("Saved in another tab");
    expect(text(redone.workingDefinition, title)).toBe("Local headline");
    expect(text(redone.workingDefinition, quote)).toBe("Saved in another tab");
  });

  it("keeps the history when the other tab changes the languages of a section this tab did not touch", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const edited = edit(start, { path: title, value: "Local headline" });

    const merged = contentEditorReducer(edited, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_proof", "es"),
      revision: 2,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const { undone, redone } = undoThenRedo(merged);
    expect(text(undone.workingDefinition, title)).toBe(text(threeLanguages, title));
    expect(hiddenIn(undone.workingDefinition, "section_proof")).toEqual(["es"]);
    expect(text(redone.workingDefinition, title)).toBe("Local headline");
    expect(hiddenIn(redone.workingDefinition, "section_proof")).toEqual(["es"]);
  });

  it("keeps undo and redo steps together when the other tab hides a section in Spanish", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    let state = edit(start, { path: title, value: "Local headline" });
    state = edit(state, { path: quote, value: "Local quote" });
    state = contentEditorReducer(state, { type: "undo" });
    expect(state.past).toHaveLength(1);
    expect(state.future).toHaveLength(1);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_proof", "es"),
      revision: 2,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.future).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const { undone, redone } = undoThenRedo(merged);
    expect(text(undone.workingDefinition, title)).toBe(text(threeLanguages, title));
    expect(hiddenIn(undone.workingDefinition, "section_proof")).toEqual(["es"]);
    expect(text(redone.workingDefinition, title)).toBe("Local headline");
    expect(text(redone.workingDefinition, quote)).toBe(text(threeLanguages, quote));
    expect(hiddenIn(redone.workingDefinition, "section_proof")).toEqual(["es"]);
    const redoneAgain = contentEditorReducer(redone, { type: "redo" });
    expect(text(redoneAgain.workingDefinition, quote)).toBe("Local quote");
    expect(hiddenIn(redoneAgain.workingDefinition, "section_proof")).toEqual(["es"]);
  });

  it("shows no notice when there were no steps", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });

    const merged = contentEditorReducer(start, {
      type: "externalRevision",
      definition: hide(threeLanguages, "section_proof", "es"),
      revision: 2,
    });
    expect(merged.past).toEqual([]);
    expect(merged.future).toEqual([]);
    expect(merged.historyNotice).toBeUndefined();
    expect(hiddenIn(merged.workingDefinition, "section_proof")).toEqual(["es"]);
  });

  it("keeps the Spanish hide on the home page's copy and leaves the second page's copy when a section id repeats across pages", () => {
    // Codex finding on 4c94e1ec: the home page and the second page both
    // hold "section_hero". This tab saved "Hide in French" on the home
    // page's copy; the second page's copy is shown in every language. The
    // other tab hides the home page's copy in Spanish.
    const hero = homePage(twoPages).sections.find(({ id }) => id === "section_hero")!;
    const second = findPageById(twoPages, secondPageId)!;
    const repeated = replacePage(twoPages, {
      ...second,
      sections: [...second.sections, hero],
    });
    const hiddenFrench = hide(repeated, "section_hero", "fr");
    const start = createContentEditorState({ definition: repeated, revision: 1 });
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: hiddenFrench }),
      2,
    );

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hiddenFrench, "section_hero", "es"),
      revision: 3,
    });
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const homeHero = (draft: SiteDefinition) =>
      homePage(draft).sections.find(({ id }) => id === "section_hero")?.hiddenIn ?? [];
    const secondHero = (draft: SiteDefinition) =>
      findPageById(draft, secondPageId)!.sections.find(({ id }) => id === "section_hero")
        ?.hiddenIn ?? [];
    const { undone, redone } = undoThenRedo(merged);
    expect(homeHero(undone.workingDefinition)).toEqual(["es"]);
    expect(secondHero(undone.workingDefinition)).toEqual([]);
    expect(homeHero(redone.workingDefinition)).toEqual(["fr", "es"]);
    expect(secondHero(redone.workingDefinition)).toEqual([]);
  });

  it("keeps the Spanish hide on the second page's copy when the other tab hides that copy", () => {
    // The same repeated id; the other tab hides the second page's copy in
    // Spanish. Undo and Redo must not change the home page's copy.
    const hero = homePage(twoPages).sections.find(({ id }) => id === "section_hero")!;
    const second = findPageById(twoPages, secondPageId)!;
    const repeated = replacePage(twoPages, {
      ...second,
      sections: [...second.sections, hero],
    });
    const hiddenFrench = hide(repeated, "section_hero", "fr");
    const start = createContentEditorState({ definition: repeated, revision: 1 });
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: hiddenFrench }),
      2,
    );

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hiddenFrench, "section_hero", "es", secondPageId),
      revision: 3,
    });
    const homeHero = (draft: SiteDefinition) =>
      homePage(draft).sections.find(({ id }) => id === "section_hero")?.hiddenIn ?? [];
    const secondHero = (draft: SiteDefinition) =>
      findPageById(draft, secondPageId)!.sections.find(({ id }) => id === "section_hero")
        ?.hiddenIn ?? [];
    const { undone, redone } = undoThenRedo(merged);
    expect(homeHero(undone.workingDefinition)).toEqual([]);
    expect(secondHero(undone.workingDefinition)).toEqual(["es"]);
    expect(homeHero(redone.workingDefinition)).toEqual(["fr"]);
    expect(secondHero(redone.workingDefinition)).toEqual(["es"]);
  });

  it("does not let Undo remove a saved second copy of a section id that the other tab hid in Spanish", () => {
    // Codex round 1 on #431, P1: the home page holds "section_hero". This
    // tab adds a copy with the same id to the second page and saves. The
    // undo step comes from before that copy existed. The other tab hides the
    // second page's copy in Spanish. The home page's copy is not the same
    // section, so the step must not count as holding it: going back to the
    // step would remove the second page's copy and the Spanish hide.
    const hero = homePage(twoPages).sections.find(({ id }) => id === "section_hero")!;
    const second = findPageById(twoPages, secondPageId)!;
    const withCopy = replacePage(twoPages, {
      ...second,
      sections: [...second.sections, hero],
    });
    const start = createContentEditorState({ definition: twoPages, revision: 1 });
    const saved = autosave(
      contentEditorReducer(start, { type: "compose", definition: withCopy }),
      2,
    );
    const secondHero = (draft: SiteDefinition) =>
      findPageById(draft, secondPageId)!.sections.find(({ id }) => id === "section_hero");
    expect(secondHero(saved.past[0]!)).toBeUndefined();

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(withCopy, "section_hero", "es", secondPageId),
      revision: 3,
    });
    expect(merged.past).toEqual([]);
    expect(merged.historyNotice).toBe(undoNotice);
    expect(merged.workingDefinition).toEqual(
      hide(saved.workingDefinition, "section_hero", "es", secondPageId),
    );

    const { undone, redone } = undoThenRedo(merged);
    for (const draft of [undone.workingDefinition, redone.workingDefinition]) {
      expect(secondHero(draft)?.hiddenIn).toEqual(["es"]);
      expect(
        homePage(draft).sections.find(({ id }) => id === "section_hero")?.hiddenIn ?? [],
      ).toEqual([]);
    }
  });

  describe("a section id that repeats on one page", () => {
    // The home page holds "section_proof" twice. Each argument is the
    // hidden languages of one copy, in page order. Such a draft cannot
    // reach the merge through the reducer (the last test shows why), so
    // these tests call the merge rule directly: once with this tab's draft,
    // and once with an undo step in its place, as the history merge does.
    const home = homePage(threeLanguages);
    const proof = home.sections.find(({ id }) => id === "section_proof")!;
    const withCopies = (...lists: ReadonlyArray<ReadonlyArray<string>>) =>
      replacePage(threeLanguages, {
        ...home,
        sections: [
          ...home.sections.filter(({ id }) => id !== "section_proof"),
          ...lists.map((list) =>
            list.length === 0 ? proof : { ...proof, hiddenIn: [...list] },
          ),
        ],
      });
    const copies = (definition: SiteDefinition) =>
      homePage(definition)
        .sections.filter(({ id }) => id === "section_proof")
        .map((section) => section.hiddenIn ?? []);
    const merge = (
      confirmed: SiteDefinition,
      draft: SiteDefinition,
      incoming: SiteDefinition,
      sent?: SiteDefinition,
    ) =>
      mergeSectionLanguagesForTest(
        {
          ...createContentEditorState({ definition: confirmed, revision: 1 }),
          workingDefinition: draft,
        },
        incoming,
        sent,
      );

    it("keeps the other tab's Spanish hide on the first copy, and this tab's French hide on the second", () => {
      const confirmed = withCopies([], []);
      const merged = merge(confirmed, withCopies([], ["fr"]), withCopies(["es"], []));
      expect(copies(merged)).toEqual([["es"], ["fr"]]);
      // An undo step from before the French hide keeps the Spanish hide and
      // does not change the second copy.
      expect(copies(merge(confirmed, confirmed, withCopies(["es"], [])))).toEqual([["es"], []]);
    });

    it("keeps both tabs' changes on one copy, language by language", () => {
      const confirmed = withCopies(["fr"], []);
      const merged = merge(confirmed, withCopies([], []), withCopies(["fr", "es"], []));
      // This tab showed French on the first copy; the other tab hid it in Spanish.
      expect(copies(merged)).toEqual([["es"], []]);
      expect(copies(merge(confirmed, confirmed, withCopies(["fr", "es"], [])))).toEqual([
        ["fr", "es"],
        [],
      ]);
    });

    it("keeps nothing from the other tab when its lists are this tab's sent draft", () => {
      const confirmed = withCopies([], []);
      const sent = withCopies(["fr"], []);
      const merged = merge(confirmed, sent, sent, sent);
      expect(copies(merged)).toEqual([["fr"], []]);
    });

    it("is refused by the field-path check before the languages rule runs (today's behaviour)", () => {
      // Such a draft cannot reach the history rule through the reducer:
      // listing its fields finds two fields with one path. #434 makes a
      // repeated section id a refused shape on the site.
      const start = createContentEditorState({ definition: withCopies([], []), revision: 1 });
      const saved = autosave(
        contentEditorReducer(start, { type: "compose", definition: withCopies(["fr"], []) }),
        2,
      );
      expect(() =>
        contentEditorReducer(saved, {
          type: "externalRevision",
          definition: withCopies(["fr", "es"], []),
          revision: 3,
        }),
      ).toThrow(DuplicateEditableSiteFieldPathError);
    });
  });
});

/**
 * #431: another tab's save and this tab's unsaved change to the same
 * section's hidden languages are merged language by language. For each
 * language, this tab's state wins when this tab changed that language from
 * the confirmed draft (or from the draft a running save was sent from);
 * otherwise the other tab's state is kept. Undo and Redo steps are merged by
 * the same rule. Each test reads the draft, and after Undo and Redo.
 */
describe("hidden languages merged language by language (#431)", () => {
  const languages = {
    default: "en",
    available: ["en", "fr", "es"],
    addressMode: "single",
  } as const;
  const threeLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, languages },
  };
  const homeId = homePage(threeLanguages).id;

  function hide(
    definition: SiteDefinition,
    language: string,
    hidden = true,
    sectionId = "section_hero",
    pageId = homeId,
  ): SiteDefinition {
    return setSectionHiddenIn(definition, pageId, sectionId, language, hidden);
  }

  function heroHiddenIn(definition: SiteDefinition): ReadonlyArray<string> {
    return (
      homePage(definition).sections.find(({ id }) => id === "section_hero")?.hiddenIn ?? []
    );
  }

  function compose(state: ContentEditorState, definition: SiteDefinition) {
    return contentEditorReducer(state, { type: "compose", definition });
  }

  it("keeps the other tab's Spanish hide with this tab's unsaved French hide (the ticket's example)", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hiddenFrench = compose(start, hide(threeLanguages, "fr"));

    const merged = contentEditorReducer(hiddenFrench, {
      type: "externalRevision",
      definition: hide(threeLanguages, "es"),
      revision: 2,
    });
    expect(merged.status).not.toBe("conflict");
    expect(heroHiddenIn(merged.workingDefinition)).toEqual(["fr", "es"]);
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    // Undo takes back this tab's French hide only; Redo puts it back.
    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(heroHiddenIn(undone.workingDefinition)).toEqual(["es"]);
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(heroHiddenIn(redone.workingDefinition)).toEqual(["fr", "es"]);
  });

  it("keeps one French hide when both tabs hid the section in French (the tabs agree)", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hiddenFrench = compose(start, hide(threeLanguages, "fr"));

    const merged = contentEditorReducer(hiddenFrench, {
      type: "externalRevision",
      definition: hide(threeLanguages, "fr"),
      revision: 2,
    });
    expect(heroHiddenIn(merged.workingDefinition)).toEqual(["fr"]);

    // The other tab saved the same hide, so Undo has nothing to take back.
    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(heroHiddenIn(undone.workingDefinition)).toEqual(["fr"]);
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(heroHiddenIn(redone.workingDefinition)).toEqual(["fr"]);
  });

  it("keeps this tab's French state and the other tab's Spanish hide when both changed French differently", () => {
    // This tab hid French and sent the save, then showed French again. The
    // other tab's save (made before it saw this tab's save) hides French and
    // Spanish. French: this tab changed it from the sent draft, so this
    // tab's "shown" wins. Spanish: only the other tab changed it.
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const saving = contentEditorReducer(compose(start, hide(threeLanguages, "fr")), {
      type: "saving",
    });
    const sent = saving.workingDefinition;
    const shownAgain = compose(saving, hide(sent, "fr", false));
    expect(heroHiddenIn(shownAgain.workingDefinition)).toEqual([]);

    const merged = contentEditorReducer(shownAgain, {
      type: "externalRevision",
      definition: hide(hide(threeLanguages, "fr"), "es"),
      revision: 2,
      sent,
    });
    expect(merged.status).not.toBe("conflict");
    expect(heroHiddenIn(merged.workingDefinition)).toEqual(["es"]);

    // Undo goes back to the sent hide in French; the Spanish hide stays.
    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(heroHiddenIn(undone.workingDefinition)).toEqual(["fr", "es"]);
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(heroHiddenIn(redone.workingDefinition)).toEqual(["es"]);
  });

  it("keeps the other tab's Spanish hide through Undo and Redo when this tab already saved its French hide", () => {
    const start = createContentEditorState({ definition: threeLanguages, revision: 1 });
    const hidden = hide(threeLanguages, "fr");
    const saved = autosave(compose(start, hidden), 2);

    const merged = contentEditorReducer(saved, {
      type: "externalRevision",
      definition: hide(hidden, "es"),
      revision: 3,
    });
    expect(heroHiddenIn(merged.workingDefinition)).toEqual(["fr", "es"]);
    expect(merged.past).toHaveLength(1);
    expect(merged.historyNotice).toBeUndefined();

    const undone = contentEditorReducer(merged, { type: "undo" });
    expect(heroHiddenIn(undone.workingDefinition)).toEqual(["es"]);
    const redone = contentEditorReducer(undone, { type: "redo" });
    expect(heroHiddenIn(redone.workingDefinition)).toEqual(["fr", "es"]);
  });
});
