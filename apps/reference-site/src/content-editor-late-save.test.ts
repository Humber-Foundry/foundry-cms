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
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  contentEditorReducer,
  contentEditorStatusLocked,
  createContentEditorState,
  type ContentEditorState,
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
    // tab's revision again.
    it("is refused by the server when it is built straight after the late answer", async () => {
      const { sent, afterOtherTab } = ownerSaveInFlightThenOtherTab();
      const afterLateAnswer = lateOwnerAnswer(afterOtherTab, sent);
      const typedAgain = contentEditorReducer(afterLateAnswer, {
        type: "edit",
        path: titlePath,
        value: `${ownerTitle} again`,
      });
      const server = await serverAtRevision2();

      const result = await server.sendNextSave(typedAgain);

      expect(result.refused).toBe(true);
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
