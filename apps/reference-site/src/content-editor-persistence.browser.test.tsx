import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
} from "./content-editor-outbox";
import { useContentEditorPersistence } from "./content-editor-persistence";
import type { StaleRecoveryEdit } from "./content-editor-recovery";

/**
 * A recovery clear waits for the workspace lock. These tests check, on the
 * persistence hook alone, that it is not made when a write made without the
 * lock stored more recent edits while it waited, and that it is made when
 * no such write was made (#373).
 */

type Persistence = ReturnType<typeof useContentEditorPersistence>;

const path = "site_reference.name";

function nameEdit(value: string): StaleRecoveryEdit {
  return { path, format: "plainText", baseValue: "Start name", value };
}

/** The same function on every render, so it starts no extra record write. */
const ignoreStorageError = () => undefined;

function Harness({
  workspaceId,
  edits,
  onRender,
}: {
  workspaceId: string;
  edits: ReadonlyArray<StaleRecoveryEdit>;
  onRender(persistence: Persistence): void;
}) {
  const persistence = useContentEditorPersistence({
    workspaceId,
    baseRevision: 4,
    edits,
    attemptEdits: null,
    recoveryBlocked: false,
    onStorageError: ignoreStorageError,
  });
  onRender(persistence);
  return null;
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  failure: string,
): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (await condition()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error(failure);
}

/** The site name value browser recovery storage holds, or null. */
async function storedName(workspaceId: string): Promise<unknown> {
  const records = await listContentEditorOutboxRecords(workspaceId);
  return records.at(-1)?.edits.find((edit) => edit.path === path)?.value ?? null;
}

/**
 * Holds back every request for the workspace lock, as when another tab
 * holds it. `grantNext` gives the lock to the oldest waiting request and
 * waits until its write ends.
 */
function holdWorkspaceLock(workspaceId: string) {
  // The same lock name as createContentEditorWorkspaceCoordinator uses.
  const workspaceLock = `foundry-cms:content-editor:${workspaceId}`;
  const request = LockManager.prototype.request;
  const waiting: Array<() => Promise<void>> = [];
  vi.spyOn(LockManager.prototype, "request").mockImplementation(function (
    this: LockManager,
    ...args: Parameters<LockManager["request"]>
  ) {
    if (args[0] !== workspaceLock) {
      return (request as (...values: unknown[]) => Promise<unknown>).apply(
        this,
        args,
      );
    }
    const operation = args.at(-1) as (lock: Lock | null) => unknown;
    return new Promise<unknown>((resolve, reject) => {
      waiting.push(async () => {
        try {
          resolve(await operation(null));
        } catch (error) {
          reject(error);
        }
      });
    });
  } as LockManager["request"]);
  return {
    waiting: () => waiting.length,
    async grantNext() {
      const next = waiting.shift();
      if (next === undefined) throw new Error("no_lock_request_waiting");
      await next();
    },
  };
}

describe("a recovery clear that waits for the workspace lock (#373)", () => {
  const roots: Root[] = [];
  const workspaces: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      flushSync(() => root.unmount());
    }
    vi.restoreAllMocks();
    document.body.replaceChildren();
    for (const workspaceId of workspaces.splice(0)) {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  /**
   * Renders the hook with the site name edit `value`, finishes hydration and
   * waits until the write made without the lock stores that value.
   */
  async function hydrated(workspaceId: string, value: string) {
    await clearContentEditorOutbox(workspaceId);
    workspaces.push(workspaceId);
    const lock = holdWorkspaceLock(workspaceId);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    let persistence!: Persistence;
    const render = (edits: ReadonlyArray<StaleRecoveryEdit>) =>
      flushSync(() =>
        root.render(
          createElement(Harness, {
            workspaceId,
            edits,
            onRender: (current) => {
              persistence = current;
            },
          }),
        ),
      );
    render([nameEdit(value)]);
    await waitFor(() => persistence.coordinated, "hook_not_coordinated");
    flushSync(() => persistence.finishHydration());
    await waitFor(
      async () => (await storedName(workspaceId)) === value,
      "hydration_write_not_stored",
    );
    return { lock, render, persistence: () => persistence };
  }

  it("is not made when a write without the lock stored a more recent edit while it waited", async () => {
    const workspaceId = "workspace_persistence_late_clear_skipped";
    const editor = await hydrated(workspaceId, "Name at hydration");

    const cleared = editor.persistence().clear();
    await waitFor(() => editor.lock.waiting() === 1, "clear_did_not_wait");
    editor.render([nameEdit("Name typed while the clear waited")]);
    await waitFor(
      async () =>
        (await storedName(workspaceId)) === "Name typed while the clear waited",
      "recent_edit_not_stored",
    );
    await editor.lock.grantNext();
    await cleared;

    expect(await storedName(workspaceId)).toBe(
      "Name typed while the clear waited",
    );
  });

  it("is made when no write without the lock was made while it waited", async () => {
    const workspaceId = "workspace_persistence_late_clear_made";
    const editor = await hydrated(workspaceId, "Name at hydration");

    const cleared = editor.persistence().clear();
    await waitFor(() => editor.lock.waiting() === 1, "clear_did_not_wait");
    await editor.lock.grantNext();
    await cleared;

    expect(await listContentEditorOutboxRecords(workspaceId)).toEqual([]);
  });
});
