/**
 * #456: the answer to the Owner's save arrives after another tab's newer
 * revision.
 *
 * The order of events:
 *
 * 1. The Owner types a title. The editor sends the Owner's save.
 * 2. Another tab's save is received (revision 2) while the Owner's save
 *    still waits for its answer.
 * 3. The answer to the Owner's save arrives. It carries the older
 *    revision (1).
 *
 * Each test says which layer its asserts run at: the editor's reducer, or
 * the content revision application with its in-memory store (the same
 * base-revision check as the D1 store).
 */
import { describe, expect, it } from "vitest";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "@humber-foundry/application";
import {
  homePage,
  listEditableSiteFields,
  referenceSiteDefinition,
  updateEditableSiteField,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  contentEditorReducer,
  contentEditorStatusLocked,
  createContentEditorState,
  saveAnswerIsCurrent,
  takeLatestRevision,
  type ContentEditorState,
  type LatestPersistedRevision,
} from "./content-editor-history";
import { changedFieldEdits } from "./content-editor-recovery";

const titlePath = "section_hero.title";
const ownerTitle = "Owner's title";
const otherTabTitle = "Other tab's title";

function withTitle(title: string): SiteDefinition {
  const definition = structuredClone(referenceSiteDefinition);
  const page = homePage(definition);
  return {
    ...definition,
    pages: definition.pages.map((candidate) =>
      candidate.id === page.id
        ? {
            ...candidate,
            sections: candidate.sections.map((section) =>
              section.id === "section_hero" ? { ...section, title } : section,
            ),
          }
        : candidate,
    ),
  };
}

function heroTitle(definition: SiteDefinition): unknown {
  const hero = homePage(definition).sections.find(
    (section) => section.id === "section_hero",
  );
  return hero !== undefined && "title" in hero ? hero.title : undefined;
}

/**
 * Steps 1 and 2: the Owner's save is in flight (sent from `sent`), and the
 * other tab's revision 2 is taken.
 */
function ownerSaveInFlightThenOtherTab() {
  const initial = createContentEditorState({
    definition: referenceSiteDefinition,
    revision: 0,
  });
  const edited = contentEditorReducer(initial, {
    type: "edit",
    path: titlePath,
    value: ownerTitle,
  });
  const sent = edited.workingDefinition;
  const saving = contentEditorReducer(edited, { type: "saving" });
  const afterOtherTab = contentEditorReducer(saving, {
    type: "externalRevision",
    definition: withTitle(otherTabTitle),
    revision: 2,
    sent,
  });
  return { sent, afterOtherTab };
}

/** Step 3: the older answer to the Owner's save arrives. */
function lateOwnerAnswer(state: ContentEditorState, sent: SiteDefinition) {
  return contentEditorReducer(state, {
    type: "saved",
    definition: withTitle(ownerTitle),
    revision: 1,
    sent,
  });
}

describe("a save answer that arrives after another tab's newer revision (#456)", () => {
  // Layer: the editor's reducer.
  it("keeps the newer revision and its stored draft", () => {
    const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
    expect(afterOtherTab.persistedRevision).toBe(2);

    const afterLateAnswer = lateOwnerAnswer(afterOtherTab, sent);

    expect(afterLateAnswer.persistedRevision).toBe(2);
    expect(heroTitle(afterLateAnswer.persistedDefinition)).toBe(otherTabTitle);
  });

  // Layer: the editor's reducer. The other tab's revision found a
  // conflict on the title. The older answer carries nothing newer, so what
  // the Owner sees must stay as the other tab's revision left it.
  it("keeps the conflict and the screen that the other tab's revision made", () => {
    const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
    expect(afterOtherTab.status).toBe("conflict");
    expect(Object.keys(afterOtherTab.errors)).toEqual([titlePath]);

    const afterLateAnswer = lateOwnerAnswer(afterOtherTab, sent);

    expect(afterLateAnswer.status).toBe("conflict");
    expect(afterLateAnswer.errors).toEqual(afterOtherTab.errors);
    expect(heroTitle(afterLateAnswer.workingDefinition)).toBe(
      heroTitle(afterOtherTab.workingDefinition),
    );
  });

  describe("the Owner's next save after that window", () => {
    async function serverAtRevision2() {
      const workspaceId = createContentWorkspaceId("workspace_late_save");
      const actorId = createContentActorId("membership-late-save");
      const application = createContentRevisionApplication({
        siteDefinition: referenceSiteDefinition,
        store: createInMemoryContentRevisionStore(),
        workspaceId,
        actorId,
        rendererVersion: "renderer-v1",
        productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
        now: () => "2026-12-16T10:00:00.000Z",
      });
      await application.commands.create({
        actorId,
        workspaceId,
        idempotencyKey: "create-late-save-workspace",
      });
      // Revision 1: the Owner's save, the one whose answer is late.
      await application.commands.save({
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        edits: [{ path: titlePath, value: ownerTitle }],
        idempotencyKey: "save-late-save-owner-0001",
      });
      // Revision 2: the other tab's save.
      await application.commands.save({
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 1,
        edits: [{ path: titlePath, value: otherTabTitle }],
        idempotencyKey: "save-late-save-other-0002",
      });
      /**
       * Sends the save the editor builds from `state`, the way the content
       * editor does: the base is `persistedRevision`, and the edits are the
       * working draft's field changes against the stored draft. Like
       * `startSave` in content-editor.tsx, it sends nothing while the status
       * is locked (a conflict or a stale workspace).
       */
      async function sendNextSave(state: ContentEditorState) {
        if (contentEditorStatusLocked(state.status)) {
          return { refused: false as const, sent: false as const };
        }
        try {
          const saved = await application.commands.save({
            actorId,
            workspaceId,
            schemaVersion: state.persistedDefinition.schemaVersion,
            baseRevision: state.persistedRevision,
            edits: changedFieldEdits(
              listEditableSiteFields(state.persistedDefinition),
              listEditableSiteFields(state.workingDefinition),
            ),
            idempotencyKey: "save-late-save-owner-0003",
          });
          return { refused: false as const, sent: true as const, saved };
        } catch (error) {
          return { refused: true as const, sent: true as const, error };
        }
      }
      async function storedTitle() {
        const current = await application.queries.getCurrent();
        return heroTitle(current.definition);
      }
      return { sendNextSave, storedTitle };
    }

    // Layers: the editor's reducer builds the save; the content revision
    // application and its in-memory store answer it. This is the state
    // straight after the late answer, before the editor takes the other
    // tab's revision again. On main the late answer moved the editor back to
    // revision 1 and the server refused the save. Now the late answer keeps
    // the conflict, so the editor sends no save.
    it("is not sent, and nothing is stored, when it is built straight after the late answer", async () => {
      const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
      const afterLateAnswer = lateOwnerAnswer(afterOtherTab, sent);
      const typedAgain = contentEditorReducer(afterLateAnswer, {
        type: "edit",
        path: titlePath,
        value: `${ownerTitle} again`,
      });
      const server = await serverAtRevision2();

      const result = await server.sendNextSave(typedAgain);

      expect(result).toEqual({ refused: false, sent: false });
      expect(await server.storedTitle()).toBe(otherTabTitle);
    });

    // Layers as above. On main the content editor takes the other tab's
    // revision again when `persistedRevision` moves back below the revision
    // head (content-editor.tsx, the `externalRevision` effect). This models
    // that second dispatch, if it happens, then the Owner's next keystroke
    // and save. The conflict must still be there, and the save must not be
    // stored over the other tab's text.
    it("is not stored over the other tab's text, also after the editor takes the other tab's revision again", async () => {
      const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
      const afterLateAnswer = lateOwnerAnswer(afterOtherTab, sent);
      const retaken =
        afterLateAnswer.persistedRevision < 2
          ? contentEditorReducer(afterLateAnswer, {
              type: "externalRevision",
              definition: withTitle(otherTabTitle),
              revision: 2,
            })
          : afterLateAnswer;
      expect(retaken.status).toBe("conflict");

      const typedAgain = contentEditorReducer(retaken, {
        type: "edit",
        path: titlePath,
        value: `${ownerTitle} again`,
      });
      const server = await serverAtRevision2();

      await server.sendNextSave(typedAgain);

      expect(await server.storedTitle()).toBe(otherTabTitle);
    });
  });
});

describe("other save answers around another tab's newer revision (#456)", () => {
  type ContentEditorAction = Parameters<typeof contentEditorReducer>[1];

  // Layer: the editor's reducer. The dashboard passed in the Owner's own
  // revision before the answer came, so the editor already has it. It is
  // the same save, so the answer only ends "saving".
  it("only ends the saving status, and adds no error, for an answer for the revision the editor has", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 0,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: titlePath,
      value: ownerTitle,
    });
    const sent = edited.workingDefinition;
    const saving = contentEditorReducer(edited, { type: "saving" });
    const taken = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: withTitle(ownerTitle),
      revision: 1,
      sent,
    });
    expect(taken.persistedRevision).toBe(1);
    expect(taken.status).toBe("saving");

    const answered = contentEditorReducer(taken, {
      type: "saved",
      definition: withTitle(ownerTitle),
      revision: 1,
      sent,
    });
    expect(answered).toEqual({ ...taken, status: "saved" });
    expect(answered.persistedDefinition).toBe(taken.persistedDefinition);
    expect(answered.workingDefinition).toBe(taken.workingDefinition);
    expect(answered.errors).toEqual({});
  });

  // Layer: the editor's reducer. An answer for the revision the editor has
  // never ends a conflict.
  it("keeps the conflict for an answer for the revision the editor has", () => {
    const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
    expect(afterOtherTab.status).toBe("conflict");

    const answered = contentEditorReducer(afterOtherTab, {
      type: "saved",
      definition: withTitle(ownerTitle),
      revision: 2,
      sent,
    });
    expect(answered).toBe(afterOtherTab);
  });

  // Layer: the editor's reducer. A refusal of the Owner's save sent from
  // revision 0 comes after the other tab's revision 2.
  it.each([
    {
      answer: "field errors",
      action: { type: "failed", baseRevision: 0, errors: { [titlePath]: "Too long" } },
    },
    {
      answer: "a conflict",
      action: { type: "failed", baseRevision: 0, conflict: "conflict", errors: {} },
    },
    {
      answer: "a stale draft",
      action: {
        type: "failed",
        baseRevision: 0,
        conflict: "stale",
        acknowledgedRevision: 1,
        errors: {},
      },
    },
    { answer: "a failed save", action: { type: "failed", baseRevision: 0, errors: {} } },
  ])("changes nothing for a late answer with $answer", ({ action }) => {
    const { afterOtherTab } = ownerSaveInFlightThenOtherTab();
    expect(afterOtherTab.status).toBe("conflict");

    const afterLateAnswer = contentEditorReducer(
      afterOtherTab,
      action as unknown as ContentEditorAction,
    );

    expect(afterLateAnswer).toBe(afterOtherTab);
  });

  // Layer: the editor's reducer. No regression: an answer for a newer
  // revision than the editor has is taken as before.
  it("takes an answer for a newer revision", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 0,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: titlePath,
      value: ownerTitle,
    });
    const sent = edited.workingDefinition;
    const saving = contentEditorReducer(edited, { type: "saving" });
    const answered = contentEditorReducer(saving, {
      type: "saved",
      definition: withTitle(ownerTitle),
      revision: 1,
      sent,
    });
    expect(answered.persistedRevision).toBe(1);
    expect(answered.status).toBe("saved");
    expect(heroTitle(answered.persistedDefinition)).toBe(ownerTitle);
  });

  // Layer: the editor's reducer. A refusal of a save sent from the revision
  // the editor has is still shown.
  it("shows a refusal of a save sent from the revision the editor has", () => {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 0,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: titlePath,
      value: ownerTitle,
    });
    const saving = contentEditorReducer(edited, { type: "saving" });
    const refused = contentEditorReducer(saving, {
      type: "failed",
      baseRevision: 0,
      errors: { [titlePath]: "Too long" },
    } as unknown as ContentEditorAction);
    expect(refused.status).toBe("dirty");
    expect(refused.errors).toEqual({ [titlePath]: "Too long" });
  });
});

describe("a late save answer after another tab's revision that does not conflict (#456)", () => {
  type ContentEditorAction = Parameters<typeof contentEditorReducer>[1];
  const eyebrowPath = "section_hero.eyebrow";
  const summaryPath = "section_hero.summary";
  const otherTabEyebrow = "Other tab's eyebrow";
  const ownerSummary = "Owner's summary, typed while the save ran";

  function withField(definition: SiteDefinition, path: string, value: string) {
    const changed = updateEditableSiteField(definition, { path, value });
    if (changed === null) throw new Error(`cannot change ${path}`);
    return changed;
  }

  function fieldValue(definition: SiteDefinition, path: string) {
    return listEditableSiteFields(definition).find((field) => field.path === path)?.value;
  }

  /** The Owner's title save is in flight. `typedDuringSave` edits the summary too. */
  function ownerSaveInFlight(typedDuringSave: boolean) {
    const initial = createContentEditorState({
      definition: referenceSiteDefinition,
      revision: 0,
    });
    const edited = contentEditorReducer(initial, {
      type: "edit",
      path: titlePath,
      value: ownerTitle,
    });
    const sent = edited.workingDefinition;
    const saving = contentEditorReducer(edited, { type: "saving" });
    const typed = typedDuringSave
      ? contentEditorReducer(saving, { type: "edit", path: summaryPath, value: ownerSummary })
      : saving;
    return { sent, saving: typed };
  }

  // Layer: the editor's reducer. The Owner's save was stored as revision 1;
  // the other tab then changed the eyebrow (revision 2). That merges without
  // a conflict, so the status is still "saving" when the late answer comes.
  it("ends saving as saved after a late success, and keeps the newer revision", () => {
    const { sent, saving } = ownerSaveInFlight(false);
    const revision2 = withField(withTitle(ownerTitle), eyebrowPath, otherTabEyebrow);
    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: revision2,
      revision: 2,
      sent,
    });
    expect(merged.status).toBe("saving");

    const answered = lateOwnerAnswer(merged, sent);

    expect(answered).toEqual({ ...merged, status: "saved" });
    expect(answered.persistedDefinition).toBe(merged.persistedDefinition);
    expect(answered.workingDefinition).toBe(merged.workingDefinition);
  });

  // Layer: the editor's reducer. The other tab's eyebrow came first
  // (revision 1), so the server refuses the Owner's save sent from 0. The
  // refusal is late: it ends "saving" as "dirty", with no conflict and no
  // error, so the Owner's title is sent again on revision 1.
  it("ends saving as dirty after a late failure, with no conflict and no error", () => {
    const { sent, saving } = ownerSaveInFlight(false);
    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: withField(referenceSiteDefinition, eyebrowPath, otherTabEyebrow),
      revision: 1,
      sent,
    });
    expect(merged.status).toBe("saving");

    const answered = contentEditorReducer(merged, {
      type: "failed",
      baseRevision: 0,
      conflict: "conflict",
      errors: {},
    } as unknown as ContentEditorAction);

    expect(answered).toEqual({ ...merged, status: "dirty" });
    expect(heroTitle(answered.workingDefinition)).toBe(ownerTitle);
    expect(fieldValue(answered.workingDefinition, eyebrowPath)).toBe(otherTabEyebrow);
  });

  // Layer: the editor's reducer. The content editor drops a late answer
  // with this action (Codex round 1 on #456, finding 1). It only ends
  // "saving": the errors, the revision and the drafts stay, and a conflict
  // is never changed.
  it("keeps the errors and the conflict when a late answer is dropped", () => {
    const { sent, saving } = ownerSaveInFlight(false);
    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: withField(referenceSiteDefinition, eyebrowPath, otherTabEyebrow),
      revision: 1,
      sent,
    });
    const withErrors = { ...merged, errors: { [eyebrowPath]: "Enter a shorter eyebrow." } };

    const ended = contentEditorReducer(withErrors, { type: "lateAnswer" });
    expect(ended).toEqual({ ...withErrors, status: "dirty" });

    const inConflict = { ...withErrors, status: "conflict" as const };
    expect(contentEditorReducer(inConflict, { type: "lateAnswer" })).toBe(inConflict);
  });

  // Layers: the editor's reducer builds the save; the content revision
  // application and its in-memory store answer it.
  it("sends the Owner's later change again on the newer revision after a late success", async () => {
    const workspaceId = createContentWorkspaceId("workspace_late_save_merge");
    const actorId = createContentActorId("membership-late-save");
    const application = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId,
      rendererVersion: "renderer-v1",
      productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
      now: () => "2026-12-16T10:00:00.000Z",
    });
    await application.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-late-save-merge",
    });
    // Revision 1: the Owner's title save, whose answer is late.
    await application.commands.save({
      actorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: titlePath, value: ownerTitle }],
      idempotencyKey: "save-late-save-merge-0001",
    });
    // Revision 2: the other tab changes the eyebrow.
    const revision2 = await application.commands.save({
      actorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 1,
      edits: [{ path: eyebrowPath, value: otherTabEyebrow }],
      idempotencyKey: "save-late-save-merge-0002",
    });

    // The Owner typed a summary while the title save ran.
    const { sent, saving } = ownerSaveInFlight(true);
    const merged = contentEditorReducer(saving, {
      type: "externalRevision",
      definition: revision2.definition,
      revision: revision2.revision,
      sent,
    });
    const answered = lateOwnerAnswer(merged, sent);
    expect(answered.status).toBe("dirty");

    // The next save, as the editor builds it: from the newer revision.
    const baseRevision = answered.persistedRevision;
    expect(baseRevision).toBe(2);
    const edits = changedFieldEdits(
      listEditableSiteFields(answered.persistedDefinition),
      listEditableSiteFields(answered.workingDefinition),
    );
    expect(edits.map(({ path, value }) => ({ path, value }))).toEqual([
      { path: summaryPath, value: ownerSummary },
    ]);
    const saved = await application.commands.save({
      actorId,
      workspaceId,
      schemaVersion: answered.persistedDefinition.schemaVersion,
      baseRevision,
      edits,
      idempotencyKey: "save-late-save-merge-0003",
    });
    expect(saved.revision).toBe(3);
    const stored = (await application.queries.getCurrent()).definition;
    expect(heroTitle(stored)).toBe(ownerTitle);
    expect(fieldValue(stored, eyebrowPath)).toBe(otherTabEyebrow);
    expect(fieldValue(stored, summaryPath)).toBe(ownerSummary);
  });
});

describe("the check a save answer passes in the content editor (#456)", () => {
  // Layer: the check save() runs on each answer, with the ref the content
  // editor keeps. The editor moves the ref in the same step as it
  // dispatches a newer revision. The late answer comes before React renders
  // that revision, so state.persistedRevision would still say 2; the ref
  // already says 4.
  it("sees a newer revision taken just before the late answer, before the next render", () => {
    const latest: LatestPersistedRevision = { current: 2 };
    const renderedPersistedRevision = 2;

    // The effect takes another tab's revision 4 and dispatches it.
    takeLatestRevision(latest, 4);
    expect(renderedPersistedRevision).toBe(2);

    // The late answers: a success stored as revision 3, and failures of
    // saves sent from revision 2.
    expect(saveAnswerIsCurrent(latest.current, { revision: 3 })).toBe(false);
    expect(saveAnswerIsCurrent(latest.current, { sentFrom: 2 })).toBe(false);
    // Answers that are current are kept.
    expect(saveAnswerIsCurrent(latest.current, { revision: 4 })).toBe(true);
    expect(saveAnswerIsCurrent(latest.current, { revision: 5 })).toBe(true);
    expect(saveAnswerIsCurrent(latest.current, { sentFrom: 4 })).toBe(true);
  });

  it("never moves the latest revision back", () => {
    const latest: LatestPersistedRevision = { current: 4 };
    takeLatestRevision(latest, 3);
    expect(latest.current).toBe(4);
  });
});
