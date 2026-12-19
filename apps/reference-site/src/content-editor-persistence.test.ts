import { describe, expect, it } from "vitest";

import {
  attemptBaseRevision,
  contentEditorAutosaveInput,
  createContentEditorTabLease,
  createContentEditorWorkspaceCoordinator,
  contentEditorPersistenceTransition,
  outboxAttemptMatchesWorkspace,
  withContentEditorWorkspaceCoordination,
  type ContentEditorPersistenceEvent,
  type ContentEditorPersistenceState,
  type ContentEditorLeaseChannel,
} from "./content-editor-persistence";

const loading: ContentEditorPersistenceState = {
  phase: "loading",
  attempt: null,
};
const attempt = {
  body: '{"workspaceId":"workspace_transition","baseRevision":6}',
  idempotencyKey: "persistence-transition-0001",
} as const;

describe("content editor persistence lifecycle", () => {
  it("moves from hydration through snapshot, stable attempt, and acknowledgement", () => {
    const ready = contentEditorPersistenceTransition(loading, {
      type: "hydrated",
    });
    const snapshotted = contentEditorPersistenceTransition(ready, {
      type: "snapshot",
    });
    const saving = contentEditorPersistenceTransition(snapshotted, {
      type: "attempt",
      attempt,
    });
    const acknowledged = contentEditorPersistenceTransition(saving, {
      type: "acknowledged",
      idempotencyKey: attempt.idempotencyKey,
    });

    expect([ready.phase, snapshotted.phase, saving, acknowledged]).toEqual([
      "ready",
      "snapshot",
      { phase: "attempt", attempt },
      { phase: "ready", attempt: null },
    ]);
  });

  // #456: a save answer that comes after its attempt was dropped, or after
  // another attempt began, is late. It must not end the current state.
  it("is not moved to acknowledged by a late save answer", () => {
    const late = {
      type: "acknowledged",
      idempotencyKey: attempt.idempotencyKey,
    } as ContentEditorPersistenceEvent;
    const saving = contentEditorPersistenceTransition(loading, {
      type: "attempt",
      attempt,
    });
    // A newer revision arrived: the editor dropped the attempt.
    const dropped = contentEditorPersistenceTransition(saving, {
      type: "snapshot",
    });
    expect(contentEditorPersistenceTransition(dropped, late)).toBe(dropped);

    // A newer attempt began after the one that answers late.
    const newer = contentEditorPersistenceTransition(dropped, {
      type: "attempt",
      attempt: { ...attempt, idempotencyKey: "persistence-transition-0002" },
    });
    expect(contentEditorPersistenceTransition(newer, late)).toBe(newer);

    // The answer for the current attempt still acknowledges it.
    expect(contentEditorPersistenceTransition(saving, late)).toEqual({
      phase: "ready",
      attempt: null,
    });
  });

  it("keeps a recovered stable attempt when hydration finishes", () => {
    const recovered = contentEditorPersistenceTransition(loading, {
      type: "attempt",
      attempt,
    });

    expect(
      contentEditorPersistenceTransition(recovered, { type: "hydrated" }),
    ).toEqual({ phase: "attempt", attempt });
  });

  it("abandons a failed attempt before accepting a different edit", () => {
    const saving = contentEditorPersistenceTransition(loading, {
      type: "attempt",
      attempt,
    });

    expect(
      contentEditorPersistenceTransition(saving, { type: "snapshot" }),
    ).toEqual({ phase: "snapshot", attempt: null });
  });

  it("replays an attempt only for its matching workspace and base revision", () => {
    const record = {
      workspaceId: "workspace_transition",
      baseRevision: 6,
      edits: [],
      attempt,
    };

    expect(
      outboxAttemptMatchesWorkspace(record, "workspace_transition"),
    ).toBe(true);
    expect(
      outboxAttemptMatchesWorkspace(record, "workspace_other"),
    ).toBe(false);
    expect(
      outboxAttemptMatchesWorkspace(
        { ...record, baseRevision: 7 },
        "workspace_transition",
      ),
    ).toBe(false);
  });

  it("coordinates persistence operations without making a browser tab the workspace owner", async () => {
    const queues = new Map<string, Promise<unknown>>();
    const locks = {
      async request(
        name: string,
        callback: () => Promise<unknown>,
      ) {
        const previous = queues.get(name) ?? Promise.resolve();
        const current = previous.then(callback);
        queues.set(name, current.catch(() => undefined));
        return current;
      },
    };

    const first = await createContentEditorWorkspaceCoordinator(
      "workspace_shared",
      locks as never,
    );
    const duplicate = await createContentEditorWorkspaceCoordinator(
      "workspace_shared",
      locks as never,
    );
    let active = 0;
    let maximumActive = 0;
    const operation = async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
    };
    await Promise.all([
      first.run(operation),
      duplicate.run(operation),
    ]);
    expect(maximumActive).toBe(1);
  });

  it("continues without Web Locks when coordination is unavailable", async () => {
    let driverCalls = 0;

    const coordinator = createContentEditorWorkspaceCoordinator(
      "workspace_without_locks",
      undefined,
    );
    await withContentEditorWorkspaceCoordination(
      coordinator,
      async () => {
        driverCalls += 1;
      },
    );
    expect(driverCalls).toBe(1);
  });

  it("distinguishes live tabs from reload orphans without Web Locks", async () => {
    const channels = new Set<{
      listener: ((event: MessageEvent<unknown>) => void) | null;
      channel: ContentEditorLeaseChannel;
    }>();
    const createChannel = () => {
      const entry = {
        listener: null as ((event: MessageEvent<unknown>) => void) | null,
        channel: undefined as unknown as ContentEditorLeaseChannel,
      };
      entry.channel = {
        postMessage(message) {
          for (const candidate of channels) {
            if (candidate !== entry) {
              const deliver = () =>
                candidate.listener?.({ data: message } as MessageEvent);
              if (
                typeof message === "object" &&
                message !== null &&
                "kind" in message &&
                message.kind === "alive"
              ) {
                setTimeout(deliver, 75);
              } else {
                deliver();
              }
            }
          }
        },
        addEventListener(_type, listener) {
          entry.listener = listener;
        },
        removeEventListener(_type, listener) {
          if (entry.listener === listener) {
            entry.listener = null;
          }
        },
        close() {
          channels.delete(entry);
        },
      };
      channels.add(entry);
      return entry.channel;
    };
    const first = createContentEditorTabLease(
      "workspace_without_locks",
      "tab_first",
      false,
      createChannel,
      150,
    );
    const second = createContentEditorTabLease(
      "workspace_without_locks",
      "tab_second",
      false,
      createChannel,
      150,
    );
    await Promise.all([first.ready, second.ready]);

    await expect(first.isScopeLive("tab_second")).resolves.toBe(true);
    second.release();
    await expect(first.isScopeLive("tab_second")).resolves.toBe(false);
    first.release();
  });
});

describe("what autosave is given (#456)", () => {
  const ownersEdit = {
    path: "site.name",
    value: "Owner's name",
    baseValue: "Start name",
  } as const;
  const input = (
    overrides: Partial<Parameters<typeof contentEditorAutosaveInput>[0]>,
  ) =>
    contentEditorAutosaveInput({
      status: "dirty",
      baseRevision: 4,
      edits: [ownersEdit],
      attemptKept: false,
      canSave: true,
      ...overrides,
    });

  it("starts no save after a successful save on a newer revision", () => {
    // The save ended: the status is "saved", and nothing is left to send.
    expect(input({ status: "saved", baseRevision: 5, edits: [] }).enabled).toBe(
      false,
    );
  });

  it("starts no save when another tab's revision arrives and the owner made no edit", () => {
    expect(input({ baseRevision: 5, edits: [] }).enabled).toBe(false);
  });

  it("sends a kept attempt again with no other edit, as before (#326)", () => {
    expect(input({ edits: [], attemptKept: true }).enabled).toBe(true);
  });

  it("treats the same edits on a newer revision as new work", () => {
    expect(input({ baseRevision: 5 }).fingerprint).not.toBe(
      input({ baseRevision: 4 }).fingerprint,
    );
  });

  it("gives a refused save's revision and edits the same fingerprint, so they are not sent again", () => {
    expect(input({}).fingerprint).toBe(input({}).fingerprint);
  });

  it("starts no save in a conflict, while stale, while saving, or when the editor cannot save", () => {
    for (const status of ["conflict", "stale", "saving"] as const) {
      expect(input({ status }).enabled).toBe(false);
    }
    expect(input({ canSave: false }).enabled).toBe(false);
  });
});

describe("the revision a save attempt was built on (#456)", () => {
  it("is read from the attempt's own request body", () => {
    expect(attemptBaseRevision(attempt)).toBe(6);
  });

  it("is unknown when the body names no revision, or is not JSON", () => {
    expect(attemptBaseRevision({ body: "{}" })).toBeUndefined();
    expect(attemptBaseRevision({ body: '{"baseRevision":"6"}' })).toBeUndefined();
    expect(attemptBaseRevision({ body: "not json" })).toBeUndefined();
  });
});
