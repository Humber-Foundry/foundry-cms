import { describe, expect, it } from "vitest";

import {
  createContentEditorOutboxController,
  type ContentEditorOutboxRecord,
} from "./content-editor-outbox";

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

