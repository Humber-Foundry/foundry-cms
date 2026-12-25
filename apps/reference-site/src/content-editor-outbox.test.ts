import { describe, expect, it } from "vitest";

import {
  editorLanguageView,
  findTranslation,
  referenceSiteDefinition,
  setTranslation,
  updateEditableSiteField,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  createContentEditorOutboxController,
  outboxRecordEdits,
  type ContentEditorOutboxRecord,
} from "./content-editor-outbox";
import {
  applyRecoveryEdit,
  comparableRecoveryBaseValue,
  draftRecoveryEdits,
  recoveryEditKey,
  recoveryFieldValues,
} from "./content-editor-recovery";

function memoryDriver() {
  const records = new Map<string, ContentEditorOutboxRecord>();
  return {
    records,
    driver: {
      async read(workspaceId: string) {
        const record =
          records.get(workspaceId) ??
          (workspaceId.includes("::")
            ? undefined
            : [...records.values()].find(({ workspaceId: candidate }) =>
                candidate.startsWith(`${workspaceId}::`),
              ));
        return structuredClone(record ?? null);
      },
      async write(record: ContentEditorOutboxRecord) {
        records.set(record.workspaceId, structuredClone(record));
      },
      async list(workspaceId: string) {
        return structuredClone(
          [...records.values()].filter(
            ({ workspaceId: candidate }) =>
              candidate === workspaceId ||
              candidate.startsWith(`${workspaceId}::`),
          ),
        );
      },
      async clear(workspaceId: string) {
        records.delete(workspaceId);
      },
      async replace(
        record: ContentEditorOutboxRecord,
        sourceWorkspaceIds: ReadonlyArray<string>,
      ) {
        records.set(record.workspaceId, structuredClone(record));
        sourceWorkspaceIds
          .filter((sourceWorkspaceId) => sourceWorkspaceId !== record.workspaceId)
          .forEach((sourceWorkspaceId) => records.delete(sourceWorkspaceId));
      },
    },
  };
}

const edit = {
  path: "section_hero.title",
  baseValue: "Original title",
  value: "Recovered before autosave",
} as const;

describe("content editor outbox controller", () => {
  it("hydrates an edit recorded before the autosave debounce starts", async () => {
    const { driver } = memoryDriver();
    const activeTab = createContentEditorOutboxController(
      "workspace_crash_recovery",
      driver,
    );
    await activeTab.snapshot(7, [edit]);

    const reloadedTab = createContentEditorOutboxController(
      "workspace_crash_recovery",
      driver,
    );
    await expect(reloadedTab.read()).resolves.toEqual({
      workspaceId: "workspace_crash_recovery",
      baseRevision: 7,
      edits: [edit],
    });
  });

  it("serializes the attempt upgrade after the latest edit snapshot", async () => {
    const { driver } = memoryDriver();
    const controller = createContentEditorOutboxController(
      "workspace_attempt",
      driver,
    );

    const snapshot = controller.snapshot(3, [edit]);
    const attempt = controller.saveAttempt(3, [edit], {
      body: '{"workspaceId":"workspace_attempt","baseRevision":3}',
      idempotencyKey: "stable-attempt-0001",
    });
    await Promise.all([snapshot, attempt]);

    await expect(controller.read()).resolves.toEqual({
      workspaceId: "workspace_attempt",
      baseRevision: 3,
      edits: [edit],
      attempt: {
        body: '{"workspaceId":"workspace_attempt","baseRevision":3}',
        idempotencyKey: "stable-attempt-0001",
      },
    });
  });

  it("continues with the newest snapshot after one storage failure", async () => {
    const { driver, records } = memoryDriver();
    let fail = true;
    const controller = createContentEditorOutboxController(
      "workspace_retry",
      {
        ...driver,
        async write(record) {
          if (fail) {
            fail = false;
            throw new Error("storage_unavailable");
          }
          await driver.write(record);
        },
      },
    );

    await expect(controller.snapshot(1, [edit])).rejects.toThrow(
      "storage_unavailable",
    );
    await controller.snapshot(1, [{ ...edit, value: "Newest value" }]);

    expect(records.get("workspace_retry")?.edits).toEqual([
      { ...edit, value: "Newest value" },
    ]);
  });

  it("keeps a closed tab's snapshot discoverable by the next workspace owner", async () => {
    const { driver, records } = memoryDriver();
    const closedTab = createContentEditorOutboxController(
      "workspace_shared",
      driver,
      "tab_closed",
    );
    await closedTab.snapshot(2, [edit]);

    const reopenedTab = createContentEditorOutboxController(
      "workspace_shared",
      driver,
      "tab_reopened",
    );
    await expect(reopenedTab.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_shared",
      baseRevision: 2,
      edits: [edit],
    });
    expect(records.has("workspace_shared::tab_closed")).toBe(false);
    expect(records.get("workspace_shared::tab_reopened")?.edits).toEqual([
      edit,
    ]);
    await reopenedTab.clear();
    expect(records.has("workspace_shared::tab_reopened")).toBe(false);
  });

  it("keeps concurrent tab attempts in separate recovery records", async () => {
    const { driver, records } = memoryDriver();
    const first = createContentEditorOutboxController(
      "workspace_shared",
      driver,
      "tab_first",
    );
    const second = createContentEditorOutboxController(
      "workspace_shared",
      driver,
      "tab_second",
    );
    await first.saveAttempt(2, [edit], {
      body: '{"workspaceId":"workspace_shared","baseRevision":2}',
      idempotencyKey: "stable-attempt-first-0001",
    });
    await second.saveAttempt(2, [{ ...edit, path: "section_proof.quote" }], {
      body: '{"workspaceId":"workspace_shared","baseRevision":2}',
      idempotencyKey: "stable-attempt-second-0001",
    });

    await first.clear();

    expect(
      records.get("workspace_shared::tab_first"),
    ).toBeUndefined();
    expect(
      records.get("workspace_shared::tab_second")?.attempt?.idempotencyKey,
    ).toBe("stable-attempt-second-0001");
  });

  it("does not claim a live tab's durable record", async () => {
    const { driver, records } = memoryDriver();
    const first = createContentEditorOutboxController(
      "workspace_live",
      driver,
      "tab_first",
    );
    const duplicate = createContentEditorOutboxController(
      "workspace_live",
      driver,
      "tab_duplicate",
    );
    await first.snapshot(2, [edit]);

    await expect(
      duplicate.read(async (scopeId) => scopeId === "tab_first"),
    ).resolves.toBeNull();
    expect(records.get("workspace_live::tab_first")?.edits).toEqual([
      edit,
    ]);
  });

  it("atomically reconciles every orphaned tab record", async () => {
    const { driver, records } = memoryDriver();
    const first = createContentEditorOutboxController(
      "workspace_orphans",
      driver,
      "tab_first",
    );
    const second = createContentEditorOutboxController(
      "workspace_orphans",
      driver,
      "tab_second",
    );
    const reopened = createContentEditorOutboxController(
      "workspace_orphans",
      driver,
      "tab_reopened",
    );
    await first.snapshot(2, [edit]);
    await second.snapshot(3, [
      { ...edit, path: "section_proof.quote", value: "Second tab" },
    ]);

    await expect(reopened.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_orphans",
      baseRevision: 3,
      edits: [
        edit,
        { ...edit, path: "section_proof.quote", value: "Second tab" },
      ],
    });
    expect([...records.keys()]).toEqual([
      "workspace_orphans::tab_reopened",
    ]);
  });

  it("preserves a conflicting orphaned tab record for later resolution", async () => {
    const { driver, records } = memoryDriver();
    const first = createContentEditorOutboxController(
      "workspace_conflicting_orphans",
      driver,
      "tab_first",
    );
    const second = createContentEditorOutboxController(
      "workspace_conflicting_orphans",
      driver,
      "tab_second",
    );
    const reopened = createContentEditorOutboxController(
      "workspace_conflicting_orphans",
      driver,
      "tab_reopened",
    );
    await first.snapshot(2, [edit]);
    await second.snapshot(2, [{ ...edit, value: "Second tab value" }]);

    await expect(reopened.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_conflicting_orphans",
      baseRevision: 2,
      edits: [edit],
    });
    expect(
      records.get("workspace_conflicting_orphans::tab_reopened")?.edits,
    ).toEqual([edit]);
    expect(
      records.get("workspace_conflicting_orphans::tab_second")?.edits,
    ).toEqual([{ ...edit, value: "Second tab value" }]);
    expect(records.has("workspace_conflicting_orphans::tab_first")).toBe(
      false,
    );
  });

  it("replays one orphaned attempt without discarding the others", async () => {
    const { driver, records } = memoryDriver();
    const first = createContentEditorOutboxController(
      "workspace_attempts",
      driver,
      "tab_first",
    );
    const second = createContentEditorOutboxController(
      "workspace_attempts",
      driver,
      "tab_second",
    );
    const reopened = createContentEditorOutboxController(
      "workspace_attempts",
      driver,
      "tab_reopened",
    );
    await first.saveAttempt(2, [edit], {
      body: '{"workspaceId":"workspace_attempts","baseRevision":2}',
      idempotencyKey: "stable-attempt-first-0002",
    });
    await second.saveAttempt(2, [{ ...edit, value: "Second attempt" }], {
      body: '{"workspaceId":"workspace_attempts","baseRevision":2}',
      idempotencyKey: "stable-attempt-second-0002",
    });

    const recovered = await reopened.read(async () => false);
    expect(recovered?.attempt?.idempotencyKey).toBe(
      "stable-attempt-second-0002",
    );
    expect(
      records.get("workspace_attempts::tab_first")?.attempt?.idempotencyKey,
    ).toBe("stable-attempt-first-0002");
    expect(records.has("workspace_attempts::tab_second")).toBe(false);
  });

  it("keeps an English and a French edit at the same path (#299)", async () => {
    const { driver } = memoryDriver();
    const french = { ...edit, language: "fr", baseValue: "", value: "Titre" };
    const tab = createContentEditorOutboxController(
      "workspace_languages",
      driver,
      "tab_one",
    );
    await tab.snapshot(2, [edit, french]);

    const reopened = createContentEditorOutboxController(
      "workspace_languages",
      driver,
      "tab_two",
    );
    await expect(reopened.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_languages",
      baseRevision: 2,
      edits: [edit, french],
    });
  });

  it("merges an English record from one tab and a French record from another without a conflict", async () => {
    const { driver } = memoryDriver();
    const french = { ...edit, language: "fr", baseValue: "", value: "Titre" };
    await createContentEditorOutboxController(
      "workspace_two_tabs",
      driver,
      "tab_english",
    ).snapshot(2, [edit]);
    await createContentEditorOutboxController(
      "workspace_two_tabs",
      driver,
      "tab_french",
    ).snapshot(2, [french]);

    const reopened = createContentEditorOutboxController(
      "workspace_two_tabs",
      driver,
      "tab_reopened",
    );
    await expect(reopened.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_two_tabs",
      baseRevision: 2,
      edits: [edit, french],
    });
  });

  it("reads a record written before languages as default-language edits", async () => {
    const { driver, records } = memoryDriver();
    // A record from an editor released before #299 has no language on its
    // edits.
    records.set("workspace_old", {
      workspaceId: "workspace_old",
      baseRevision: 4,
      edits: [edit],
    });
    const reopened = createContentEditorOutboxController("workspace_old", driver);

    const record = await reopened.read();
    expect(record?.edits).toEqual([edit]);
    expect(record?.edits[0]).not.toHaveProperty("language");
  });

  describe("the edits made after a save attempt started (#335)", () => {
    const attempt = {
      body: '{"workspaceId":"workspace_newer","baseRevision":4}',
      idempotencyKey: "stable-attempt-newer-0004",
    } as const;
    // The attempt sent the title. The owner then typed over it, and wrote a
    // French title, while the attempt ran.
    const newerTitle = {
      path: "section_hero.title",
      baseValue: "Recovered before autosave",
      value: "Typed during the save",
    } as const;
    const newerFrench = {
      path: "section_hero.title",
      language: "fr",
      baseValue: "",
      value: "Titre tapé pendant la sauvegarde",
    } as const;

    it("keeps the newer edits apart from the attempt's own edits", async () => {
      const { driver, records } = memoryDriver();
      const tab = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_one",
      );
      await tab.saveAttempt(4, [edit], attempt, [newerTitle, newerFrench]);
      expect(records.get("workspace_newer::tab_one")).toEqual({
        workspaceId: "workspace_newer::tab_one",
        baseRevision: 4,
        edits: [edit],
        attempt,
        newerEdits: [newerTitle, newerFrench],
      });

      const reopened = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_two",
      );
      await expect(reopened.read(async () => false)).resolves.toEqual({
        workspaceId: "workspace_newer",
        baseRevision: 4,
        edits: [edit],
        attempt,
        newerEdits: [newerTitle, newerFrench],
      });
    });

    it("lists every edit on the base revision, a newer edit replacing the attempt's edit at its path", () => {
      const subtitle = {
        path: "section_hero.subtitle",
        baseValue: "Original subtitle",
        value: "Sent subtitle",
      } as const;
      // The owner put the subtitle back to its start value during the save.
      const subtitleBack = {
        ...subtitle,
        baseValue: "Sent subtitle",
        value: "Original subtitle",
      };
      expect(
        outboxRecordEdits({
          edits: [edit, subtitle],
          newerEdits: [newerTitle, subtitleBack, newerFrench],
        }),
      ).toEqual([
        { ...newerTitle, baseValue: edit.baseValue },
        newerFrench,
      ]);
      expect(outboxRecordEdits({ edits: [edit] })).toEqual([edit]);
    });

    it("writes the newer edits list only when it is given, even empty, and never without an attempt", async () => {
      const { driver, records } = memoryDriver();
      const tab = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_one",
      );
      // The list marks a record whose edits are exactly the attempt's edits.
      await tab.saveAttempt(4, [edit], attempt, []);
      expect(records.get("workspace_newer::tab_one")?.newerEdits).toEqual([]);
      const reopened = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_two",
      );
      expect((await reopened.read(async () => false))?.newerEdits).toEqual([]);

      await reopened.snapshot(4, [edit]);
      expect(records.get("workspace_newer::tab_two")).not.toHaveProperty(
        "newerEdits",
      );

      // A tab that does not know the draft the attempt sends gives no list,
      // so the record keeps main's shape.
      await reopened.saveAttempt(4, [edit, newerTitle], attempt);
      expect(records.get("workspace_newer::tab_two")).not.toHaveProperty(
        "newerEdits",
      );
      await reopened.acknowledge(5, [newerTitle]);
      expect(records.get("workspace_newer::tab_two")).not.toHaveProperty(
        "newerEdits",
      );
    });

    it("reads a record with an attempt and no newer edits list as it is", async () => {
      const { driver, records } = memoryDriver();
      // An older editor's record: the attempt, and every pending edit in one
      // list.
      records.set("workspace_newer::tab_old", {
        workspaceId: "workspace_newer::tab_old",
        baseRevision: 4,
        edits: [edit],
        attempt,
      });
      const reopened = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_two",
      );
      const record = await reopened.read(async () => false);
      expect(record).toEqual({
        workspaceId: "workspace_newer",
        baseRevision: 4,
        edits: [edit],
        attempt,
      });
      expect(record).not.toHaveProperty("newerEdits");
    });

    it("refuses a write whose attempt edits and newer edits together pass the limit, and keeps the stored record", async () => {
      const { driver, records } = memoryDriver();
      const tab = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_one",
      );
      await tab.saveAttempt(4, [edit], attempt, [newerTitle]);
      const many = (count: number, prefix: string) =>
        Array.from({ length: count }, (_, index) => ({
          path: `${prefix}_${index}.title`,
          baseValue: "",
          value: `Value ${index}`,
        }));
      await expect(
        tab.saveAttempt(4, many(300, "attempt"), attempt, many(201, "newer")),
      ).rejects.toThrow("content_editor_outbox_too_large");
      expect(records.get("workspace_newer::tab_one")?.newerEdits).toEqual([
        newerTitle,
      ]);
      // At the limit, the write goes through.
      await tab.saveAttempt(4, many(300, "attempt"), attempt, many(200, "newer"));
      expect(records.get("workspace_newer::tab_one")?.newerEdits).toHaveLength(
        200,
      );
    });

    it("stops the read on a stored record whose attempt edits and newer edits together pass the limit, and keeps it", async () => {
      const { driver, records } = memoryDriver();
      const many = (count: number, prefix: string) =>
        Array.from({ length: count }, (_, index) => ({
          path: `${prefix}_${index}.title`,
          baseValue: "",
          value: `Value ${index}`,
        }));
      const oversized = {
        workspaceId: "workspace_newer::tab_closed",
        baseRevision: 4,
        edits: many(300, "attempt"),
        attempt,
        newerEdits: many(201, "newer"),
      };
      records.set(oversized.workspaceId, oversized);
      const reopened = createContentEditorOutboxController(
        "workspace_newer",
        driver,
        "tab_two",
      );
      await expect(reopened.read(async () => false)).rejects.toThrow(
        "content_editor_outbox_too_large",
      );
      expect(records.get(oversized.workspaceId)).toEqual(oversized);
      expect(records.has("workspace_newer::tab_two")).toBe(false);
    });

    it("replaces the record with the newer edits on the returned revision in one write", async () => {
      const { driver, records } = memoryDriver();
      const operations: string[] = [];
      const tab = createContentEditorOutboxController(
        "workspace_newer",
        {
          ...driver,
          async write(record) {
            operations.push(`write ${record.baseRevision}`);
            await driver.write(record);
          },
          async clear(workspaceId) {
            operations.push("clear");
            await driver.clear(workspaceId);
          },
        },
        "tab_one",
      );
      await tab.saveAttempt(4, [edit], attempt, [newerTitle]);
      operations.length = 0;

      await tab.acknowledge(5, [newerTitle]);
      expect(operations).toEqual(["write 5"]);
      expect(records.get("workspace_newer::tab_one")).toEqual({
        workspaceId: "workspace_newer::tab_one",
        baseRevision: 5,
        edits: [newerTitle],
      });

      // With nothing newer, the record is cleared.
      await tab.saveAttempt(5, [newerTitle], attempt, []);
      operations.length = 0;
      await tab.acknowledge(6, []);
      expect(operations).toEqual(["clear"]);
      expect(records.has("workspace_newer::tab_one")).toBe(false);
    });
  });
});

describe("a browser recovery record at the size limit (#343)", () => {
  const edits = (count: number, prefix = "Value") =>
    Array.from({ length: count }, (_, index) => ({
      path: `section_hero.title_${index}`,
      baseValue: "Base",
      value: `${prefix} ${index}`,
    }));

  it("refuses to write more than 500 edits and keeps the record it holds", async () => {
    const { driver, records } = memoryDriver();
    const controller = createContentEditorOutboxController(
      "workspace_limit",
      driver,
      "tab_one",
    );
    await controller.snapshot(3, edits(500));
    await expect(controller.snapshot(3, edits(501, "Newer"))).rejects.toThrow(
      "content_editor_outbox_too_large",
    );
    expect(records.get("workspace_limit::tab_one")?.edits).toEqual(edits(500));
  });

  it("stops a read that finds a stored record with more than 500 edits, and keeps it", async () => {
    const { driver, records } = memoryDriver();
    records.set("workspace_limit::closed_tab", {
      workspaceId: "workspace_limit::closed_tab",
      baseRevision: 3,
      edits: edits(501),
    });
    const controller = createContentEditorOutboxController(
      "workspace_limit",
      driver,
      "tab_two",
    );
    await expect(controller.read(async () => false)).rejects.toThrow(
      "content_editor_outbox_too_large",
    );
    expect(records.get("workspace_limit::closed_tab")?.edits).toHaveLength(501);
  });
});

describe("a check made while a save runs (#300)", () => {
  it("keeps a newer 'Still correct' whose French text is the text before the save", () => {
    const sent = {
      path: "section_hero.title",
      language: "fr",
      value: "Nouveau titre",
      baseValue: "Titre",
    };
    const newer = {
      path: "section_hero.title",
      language: "fr",
      value: "Titre",
      baseValue: "Nouveau titre",
      basis: "English B",
    };

    expect(outboxRecordEdits({ edits: [sent], newerEdits: [newer] })).toEqual([
      { ...newer, baseValue: "Titre" },
    ]);
  });

  it("keeps two closed tabs apart when they checked one French text against different English", async () => {
    const { driver, records } = memoryDriver();
    const checked = {
      path: "section_hero.title",
      language: "fr",
      baseValue: "Titre",
      value: "Titre",
    };
    await createContentEditorOutboxController(
      "workspace_two_checks",
      driver,
      "tab_first",
    ).snapshot(2, [{ ...checked, basis: "English B" }]);
    await createContentEditorOutboxController(
      "workspace_two_checks",
      driver,
      "tab_second",
    ).snapshot(2, [{ ...checked, basis: "English C" }]);

    const reopened = createContentEditorOutboxController(
      "workspace_two_checks",
      driver,
      "tab_reopened",
    );
    await expect(reopened.read(async () => false)).resolves.toEqual({
      workspaceId: "workspace_two_checks",
      baseRevision: 2,
      edits: [{ ...checked, basis: "English B" }],
    });
    expect(records.get("workspace_two_checks::tab_second")?.edits).toEqual([
      { ...checked, basis: "English C" },
    ]);
  });
});

describe("a French text changed after 'Still correct', kept in the outbox (#300)", () => {
  it("keeps the mark when another tab saves new English before the reload", async () => {
    const registry = installedPageComponentRegistry;
    const titlePath = "section_hero.title";
    const withEnglish = (definition: SiteDefinition, value: string) =>
      updateEditableSiteField(definition, { path: titlePath, value }, registry)!;
    const twoLanguages: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
    };
    // English B is stored, and the French was written against English A.
    const stored = withEnglish(
      setTranslation(withEnglish(twoLanguages, "English A"), "fr", titlePath, "Titre", registry),
      "English B",
    );
    // "Still correct" against B, then a French change, then the tab closes.
    const working = setTranslation(
      setTranslation(stored, "fr", titlePath, "Titre", registry),
      "fr",
      titlePath,
      "Titre Y",
      registry,
    );
    const { driver } = memoryDriver();
    await createContentEditorOutboxController(
      "workspace_checked_then_changed",
      driver,
      "tab_closed",
    ).snapshot(4, draftRecoveryEdits(stored, working));
    // Another tab saved English C before this tab came back.
    const destination = withEnglish(stored, "English C");

    const record = await createContentEditorOutboxController(
      "workspace_checked_then_changed",
      driver,
      "tab_reopened",
    ).read(async () => false);
    const current = new Map(recoveryFieldValues(destination));
    let restored = destination;
    for (const recovered of outboxRecordEdits(record!)) {
      expect(current.get(recoveryEditKey(recovered))).toBe(
        comparableRecoveryBaseValue(recovered),
      );
      restored = applyRecoveryEdit(restored, recovered)!;
    }

    expect(findTranslation(restored, "fr", titlePath, registry)).toEqual({
      value: "Titre Y",
      basis: "English B",
    });
    expect(
      editorLanguageView(restored, "fr", registry).outOfDate.has(titlePath),
    ).toBe(true);
  });
});

describe("a late save answer's acknowledgement (#456)", () => {
  const otherTab = {
    path: "section_hero.title",
    baseValue: "Headline from another tab",
    value: "Owner's headline",
  } as const;

  it("does not replace or clear the record written for a newer revision", async () => {
    const { driver, records } = memoryDriver();
    const tab = createContentEditorOutboxController(
      "workspace_late_answer",
      driver,
      "tab_one",
    );
    // The owner's save was sent from revision 2 and stored as revision 3.
    // Before its answer came, another tab's revision 4 arrived. The editor
    // dropped the attempt and wrote its unsaved edit against revision 4.
    await tab.snapshot(4, [otherTab]);

    // The late answer for revision 3 comes. Its working draft equals what
    // it sent, so it has nothing still to save.
    await tab.acknowledge(3, []);
    expect(records.get("workspace_late_answer::tab_one")).toEqual({
      workspaceId: "workspace_late_answer::tab_one",
      baseRevision: 4,
      edits: [otherTab],
    });

    // A late answer with edits still to save does not move the record back.
    await tab.acknowledge(3, [{ ...otherTab, baseValue: "Owner's headline" }]);
    expect(records.get("workspace_late_answer::tab_one")?.baseRevision).toBe(4);
  });
});

describe("a section photo kept as an unresolved conflict (#576)", () => {
  it("reads an edit with the part mark back with it", async () => {
    const { driver } = memoryDriver();
    // A photo of a registered section, stored only while its conflict is
    // open. `part` says that the value is a prop and not a text.
    const photoPart = {
      path: "section_story.props.imageSrc",
      value: "/foundry-gathering.svg",
      baseValue: "/foundry-workshop.svg",
      part: true,
    };
    const closedTab = createContentEditorOutboxController(
      "workspace_photo_part",
      driver,
    );
    await closedTab.snapshot(4, [photoPart]);

    const reloadedTab = createContentEditorOutboxController(
      "workspace_photo_part",
      driver,
    );
    const record = await reloadedTab.read();
    expect(record?.edits, "the part mark after the read").toEqual([photoPart]);
  });
});
