import { describe, expect, it } from "vitest";

import {
  listContentEditorOutboxRecords,
  writeContentEditorOutbox,
} from "../content-editor-outbox";
import { clearBrowserStorage } from "./browser-storage";

const workspaceId = "workspace_browser_storage";

describe("browser storage between tests", () => {
  it("deletes the browser recovery records and empties local storage", async () => {
    await writeContentEditorOutbox({
      workspaceId: `${workspaceId}::left-behind-tab`,
      baseRevision: 4,
      edits: [{ path: "site.name", baseValue: "Base", value: "Left behind" }],
    });
    window.localStorage.setItem(
      `foundry-cms:stale-edit-recovery:${workspaceId}:recovery`,
      "[]",
    );

    await clearBrowserStorage();

    expect(await indexedDB.databases()).toEqual([]);
    expect(await listContentEditorOutboxRecords(workspaceId)).toEqual([]);
    expect(window.localStorage.length).toBe(0);
  });

  it("waits for a held workspace lock to be released before it deletes", async () => {
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 4,
      edits: [{ path: "site.name", baseValue: "Base", value: "Pending" }],
    });
    const events: string[] = [];
    let releaseLock!: () => void;
    await new Promise<void>((acquired) => {
      void navigator.locks.request(
        `foundry-cms:content-editor:${workspaceId}`,
        () => {
          acquired();
          return new Promise<void>((release) => {
            releaseLock = () => {
              events.push("lock released");
              release();
            };
          });
        },
      );
    });
    window.setTimeout(() => releaseLock(), 100);

    await clearBrowserStorage();
    events.push("storage cleared");

    expect(events).toEqual(["lock released", "storage cleared"]);
    expect(await listContentEditorOutboxRecords(workspaceId)).toEqual([]);
  });
});
