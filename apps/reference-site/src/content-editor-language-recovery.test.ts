import { describe, expect, it } from "vitest";

import {
  changeSiteLanguages,
  editorLanguageView,
  isSiteDefinition,
  findTranslation,
  homePage,
  referenceSiteDefinition,
  setSectionHiddenIn,
  setTranslation,
  translationSaveChanges,
  updateEditableSiteField,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  contentEditorReducer,
  createContentEditorState,
} from "./content-editor-history";
import {
  applyRecoveryEdit,
  applyStructuralRecovery,
  recoveryBasisApplied,
  recoveryFieldValues,
  translationRecoveryEdits,
  comparableRecoveryBaseValue,
  comparableRecoveryValue,
  draftRecoveryEdits,
  planStructuralFirstRecovery,
  recoveryEditKey,
} from "./content-editor-recovery";

/**
 * Codex round 1 on #300, finding 3: "Hide in French" and "Show in French"
 * change only a section's `hiddenIn` list. Browser recovery and the merge of a
 * revision saved in another tab must keep that change, as they keep a move.
 */
const registry = installedPageComponentRegistry;
const twoLanguages: SiteDefinition = {
  ...referenceSiteDefinition,
  site: {
    ...referenceSiteDefinition.site,
    languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
  },
};
const homeId = homePage(twoLanguages).id;
const sectionId = "section_hero";

function hiddenIn(definition: SiteDefinition): ReadonlyArray<string> | undefined {
  return homePage(definition).sections.find(({ id }) => id === sectionId)
    ?.hiddenIn;
}

/** Recover `edits` onto `destination`, as the editor does after a reload. */
function recover(
  destination: SiteDefinition,
  edits: ReturnType<typeof draftRecoveryEdits>,
): Readonly<{ definition: SiteDefinition; alreadyApplied: number; conflicts: number }> {
  const { orderedEdits, destinationValues } = planStructuralFirstRecovery(
    destination,
    edits,
  );
  let definition = destination;
  let alreadyApplied = 0;
  let conflicts = 0;
  for (const edit of orderedEdits) {
    const current = destinationValues.get(recoveryEditKey(edit));
    if (current === comparableRecoveryValue(edit)) {
      alreadyApplied += 1;
      continue;
    }
    if (current !== comparableRecoveryBaseValue(edit)) {
      conflicts += 1;
      continue;
    }
    const result = applyStructuralRecovery(definition, edit);
    if (!result.ok) {
      conflicts += 1;
      continue;
    }
    definition = result.definition;
  }
  return { definition, alreadyApplied, conflicts };
}

/**
 * Recover text `edits` onto `destination`, as the editor does after a
 * reload: an edit whose base value still stands is applied.
 */
function recoverTexts(
  destination: SiteDefinition,
  edits: ReadonlyArray<ReturnType<typeof draftRecoveryEdits>[number]>,
): Readonly<{ definition: SiteDefinition; conflicts: number }> {
  const current = new Map(recoveryFieldValues(destination));
  let definition = destination;
  let conflicts = 0;
  for (const edit of edits) {
    const restored =
      current.get(recoveryEditKey(edit)) === comparableRecoveryBaseValue(edit)
        ? applyRecoveryEdit(definition, edit)
        : null;
    if (restored === null) {
      conflicts += 1;
      continue;
    }
    definition = restored;
  }
  return { definition, conflicts };
}

describe("a section's languages in browser recovery (#300)", () => {
  it("restores an unsaved 'Hide in French' after a reload", () => {
    const hidden = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const edits = draftRecoveryEdits(twoLanguages, hidden);

    const result = recover(twoLanguages, edits);

    expect(result.alreadyApplied).toBe(0);
    expect(result.conflicts).toBe(0);
    expect(hiddenIn(result.definition)).toEqual(["fr"]);
  });

  it("restores the section without 'Hide in French' when French was removed before the reload", () => {
    const hidden = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const edits = draftRecoveryEdits(twoLanguages, hidden);
    const withoutFrench = changeSiteLanguages(
      twoLanguages,
      { kind: "remove_language", language: "fr" },
      isSiteDefinition,
      registry,
    );

    const result = recover(withoutFrench, edits);

    expect(hiddenIn(result.definition)).toBeUndefined();
    expect(isSiteDefinition(result.definition)).toBe(true);
  });

  it("restores an unsaved 'Show in French' after a reload", () => {
    const stored = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const shown = setSectionHiddenIn(stored, homeId, sectionId, "fr", false);
    const edits = draftRecoveryEdits(stored, shown);

    const result = recover(stored, edits);

    expect(result.conflicts).toBe(0);
    expect(hiddenIn(result.definition)).toBeUndefined();
  });

  it("keeps a text another tab saved meanwhile when it restores the hide", () => {
    const hidden = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const edits = draftRecoveryEdits(twoLanguages, hidden);
    const elsewhere = updateEditableSiteField(
      twoLanguages,
      { path: "section_proof.quote", value: "Saved in another tab" },
      registry,
    );
    if (elsewhere === null) throw new Error("no proof quote");

    const result = recover(elsewhere, edits);

    expect(result.conflicts).toBe(0);
    expect(hiddenIn(result.definition)).toEqual(["fr"]);
    const proof = homePage(result.definition).sections.find(
      ({ id }) => id === "section_proof",
    );
    expect(proof?.type === "proof" ? proof.quote : undefined).toBe(
      "Saved in another tab",
    );
  });
});

describe("a section's languages when another tab saves (#300)", () => {
  it("keeps an unsaved 'Hide in French' and the other tab's text", () => {
    const hidden = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const state = contentEditorReducer(
      createContentEditorState({ definition: twoLanguages, revision: 4 }),
      { type: "compose", definition: hidden },
    );
    const elsewhere = updateEditableSiteField(
      twoLanguages,
      { path: "section_proof.quote", value: "Saved in another tab" },
      registry,
    );
    if (elsewhere === null) throw new Error("no proof quote");

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 5,
    });

    expect(merged.status).not.toBe("conflict");
    expect(hiddenIn(merged.workingDefinition)).toEqual(["fr"]);
    const proof = homePage(merged.workingDefinition).sections.find(
      ({ id }) => id === "section_proof",
    );
    expect(proof?.type === "proof" ? proof.quote : undefined).toBe(
      "Saved in another tab",
    );
  });

  it("drops an unsaved 'Hide in French' when another tab removes French from the site", () => {
    const hidden = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);
    const state = contentEditorReducer(
      createContentEditorState({ definition: twoLanguages, revision: 4 }),
      { type: "compose", definition: hidden },
    );
    const withoutFrench = changeSiteLanguages(
      twoLanguages,
      { kind: "remove_language", language: "fr" },
      isSiteDefinition,
      registry,
    );

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: withoutFrench,
      revision: 5,
    });

    expect(hiddenIn(merged.workingDefinition)).toBeUndefined();
    expect(isSiteDefinition(merged.workingDefinition)).toBe(true);
  });

  it("takes a hide saved in another tab when this tab did not change that section", () => {
    const state = createContentEditorState({ definition: twoLanguages, revision: 4 });
    const elsewhere = setSectionHiddenIn(twoLanguages, homeId, sectionId, "fr", true);

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 5,
    });

    expect(hiddenIn(merged.workingDefinition)).toEqual(["fr"]);
  });
});

/**
 * Codex round 1 on #300, findings 1 and 2: "Still correct" stores the English
 * the owner checked as the French text's `basis`. Another tab's change of the
 * English, and a reload before the save, must keep that basis, so a later
 * English change shows the mark again and an unsaved check is not lost.
 */
describe("the English a French text was checked against (#300)", () => {
  const titlePath = "section_hero.title";

  function withEnglish(definition: SiteDefinition, value: string): SiteDefinition {
    const result = updateEditableSiteField(definition, { path: titlePath, value }, registry);
    if (result === null) throw new Error("no hero title");
    return result;
  }

  /** English B is stored. The French was written against English A. */
  function storedOutOfDate(): SiteDefinition {
    const written = setTranslation(
      withEnglish(twoLanguages, "English A"),
      "fr",
      titlePath,
      "Titre",
      registry,
    );
    return withEnglish(written, "English B");
  }

  /** The owner pressed "Still correct": the French is checked against B. */
  function checked(stored: SiteDefinition): SiteDefinition {
    return setTranslation(stored, "fr", titlePath, "Titre", registry);
  }

  function needsCheck(definition: SiteDefinition): boolean {
    return editorLanguageView(definition, "fr", registry).outOfDate.has(titlePath);
  }

  it("keeps the checked English when another tab changes the English before the save", () => {
    const stored = storedOutOfDate();
    const state = contentEditorReducer(
      createContentEditorState({ definition: stored, revision: 4 }),
      { type: "compose", definition: checked(stored) },
    );
    const elsewhere = withEnglish(stored, "English C");

    const merged = contentEditorReducer(state, {
      type: "externalRevision",
      definition: elsewhere,
      revision: 5,
    });

    expect(
      findTranslation(merged.workingDefinition, "fr", titlePath, registry)?.basis,
    ).toBe("English B");
    expect(needsCheck(merged.workingDefinition)).toBe(true);
    expect(
      translationSaveChanges(elsewhere, merged.workingDefinition, registry).edits,
    ).toEqual([
      {
        path: titlePath,
        format: "plainText",
        value: "Titre",
        language: "fr",
        basis: "English B",
      },
    ]);
  });

  it("restores an unsaved 'Still correct' after a reload", () => {
    const stored = storedOutOfDate();
    const edits = translationRecoveryEdits(stored, checked(stored));
    const destination = new Map(recoveryFieldValues(stored));

    expect(edits).toHaveLength(1);
    const [edit] = edits;
    const current = destination.get(recoveryEditKey(edit!));
    const alreadyApplied =
      current === comparableRecoveryValue(edit!) &&
      recoveryBasisApplied(stored, edit!);
    expect(alreadyApplied).toBe(false);
    expect(current).toBe(comparableRecoveryBaseValue(edit!));

    const restored = applyRecoveryEdit(stored, edit!);
    expect(restored).not.toBeNull();
    expect(needsCheck(restored!)).toBe(false);
    expect(findTranslation(restored!, "fr", titlePath, registry)?.basis).toBe(
      "English B",
    );
  });

  it("reads a restored check as applied once the draft holds it", () => {
    const stored = storedOutOfDate();
    const [edit] = translationRecoveryEdits(stored, checked(stored));

    expect(recoveryBasisApplied(checked(stored), edit!)).toBe(true);
  });

  it("records the checked English for a French text written against the current English", () => {
    const stored = withEnglish(twoLanguages, "English A");
    const working = setTranslation(stored, "fr", titlePath, "Titre", registry);

    const [edit] = translationRecoveryEdits(stored, working);

    expect(edit).toHaveProperty("basis", "English A");
  });

  it("keeps the mark on a French text changed after 'Still correct' when another tab saves new English before the reload", () => {
    // English B is stored, and the French was written against English A.
    const stored = storedOutOfDate();
    // "Still correct" checks the French against B. Then the owner changes
    // the French, still against B, and closes the tab before the save.
    const working = setTranslation(checked(stored), "fr", titlePath, "Titre Y", registry);
    const edits = draftRecoveryEdits(stored, working);
    // Another tab saved English C before this tab came back.
    const destination = withEnglish(stored, "English C");

    const { definition, conflicts } = recoverTexts(destination, edits);

    expect(conflicts).toBe(0);
    expect(findTranslation(definition, "fr", titlePath, registry)).toEqual({
      value: "Titre Y",
      basis: "English B",
    });
    expect(needsCheck(definition)).toBe(true);
  });

  it("reads a record without a basis, written before #300, against the current English", () => {
    const stored = storedOutOfDate();
    const destination = withEnglish(stored, "English C");
    const [edit] = translationRecoveryEdits(
      stored,
      setTranslation(stored, "fr", titlePath, "Titre Y", registry),
    );
    const { basis: _basis, ...oldRecord } = edit!;

    const { definition, conflicts } = recoverTexts(destination, [oldRecord]);

    expect(conflicts).toBe(0);
    expect(findTranslation(definition, "fr", titlePath, registry)).toEqual({
      value: "Titre Y",
      basis: "English C",
    });
  });

  it("restores a check against the English the owner saw, when the English changed before the reload", () => {
    const stored = storedOutOfDate();
    const [edit] = translationRecoveryEdits(stored, checked(stored));
    // Another tab saved English C before this tab came back.
    const destination = withEnglish(stored, "English C");

    const restored = applyRecoveryEdit(destination, edit!);

    expect(findTranslation(restored!, "fr", titlePath, registry)?.basis).toBe(
      "English B",
    );
    expect(needsCheck(restored!)).toBe(true);
    expect(recoveryBasisApplied(restored!, edit!)).toBe(true);
  });
});
