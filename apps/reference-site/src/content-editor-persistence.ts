"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import {
  createContentEditorOutboxController,
  type ContentEditorOutboxRecord,
} from "./content-editor-outbox";
import type { StaleRecoveryEdit } from "./content-editor-recovery";

type SaveAttempt = NonNullable<ContentEditorOutboxRecord["attempt"]>;

/**
 * The edits stored with one save attempt: the edits it sends, on the
 * confirmed revision, and the edits made after it started, on the draft it
 * sends (#335).
 */
export type ContentEditorAttemptEdits = Readonly<{
  idempotencyKey: string;
  edits: ReadonlyArray<StaleRecoveryEdit>;
  newerEdits: ReadonlyArray<StaleRecoveryEdit>;
}>;

export type ContentEditorWorkspaceCoordinator = Readonly<{
  run<Value>(operation: () => Promise<Value>): Promise<Value>;
}>;

export async function withContentEditorWorkspaceCoordination<Value>(
  coordinator: Promise<ContentEditorWorkspaceCoordinator>,
  operation: () => Promise<Value>,
): Promise<Value> {
  return (await coordinator).run(operation);
}

export async function createContentEditorWorkspaceCoordinator(
  workspaceId: string,
  locks: Pick<LockManager, "request"> | undefined =
    typeof navigator === "undefined" ? undefined : navigator.locks,
): Promise<ContentEditorWorkspaceCoordinator> {
  const lockName = `foundry-cms:content-editor:${workspaceId}`;
  return {
    run<Value>(operation: () => Promise<Value>): Promise<Value> {
      return locks === undefined
        ? operation()
        : locks.request(lockName, operation);
    },
  };
}

type ContentEditorTabLease = Readonly<{
  ready: Promise<void>;
  isScopeLive(scopeId: string): Promise<boolean>;
  release(): void;
}>;

export type ContentEditorLeaseChannel = Readonly<{
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  close(): void;
}>;

export function createContentEditorTabLease(
  workspaceId: string,
  scopeId: string,
  locks: LockManager | undefined | false =
    typeof navigator === "undefined" ? undefined : navigator.locks,
  createChannel: (() => ContentEditorLeaseChannel) | undefined =
    typeof BroadcastChannel === "undefined"
      ? undefined
      : () =>
          new BroadcastChannel(
            `foundry-cms:content-editor:${workspaceId}:scope-liveness`,
          ),
  probeTimeoutMilliseconds = 2_000,
): ContentEditorTabLease {
  const lockManager = locks === false ? undefined : locks;
  let releaseHeld!: () => void;
  let markReady!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHeld = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const lockName = (candidateScopeId: string) =>
    `foundry-cms:content-editor:${workspaceId}:scope:${candidateScopeId}`;
  const channel = lockManager === undefined ? createChannel?.() : undefined;
  const pendingProbes = new Map<string, (isLive: boolean) => void>();
  const onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (
      typeof message !== "object" ||
      message === null ||
      !("kind" in message) ||
      !("scopeId" in message) ||
      typeof message.scopeId !== "string" ||
      !("probeId" in message) ||
      typeof message.probeId !== "string"
    ) {
      return;
    }
    if (message.kind === "probe" && message.scopeId === scopeId) {
      channel?.postMessage({
        kind: "alive",
        scopeId,
        probeId: message.probeId,
      });
    } else if (message.kind === "alive") {
      pendingProbes.get(message.probeId)?.(true);
    }
  };
  if (lockManager !== undefined) {
    void lockManager.request(lockName(scopeId), () => {
      markReady();
      return held;
    });
  } else {
    channel?.addEventListener("message", onMessage);
    markReady();
  }
  return {
    ready,
    async isScopeLive(candidateScopeId: string) {
      if (candidateScopeId === scopeId) {
        return true;
      }
      if (lockManager === undefined) {
        if (channel === undefined) {
          return false;
        }
        return new Promise<boolean>((resolve) => {
          const probeId = crypto.randomUUID();
          const finish = (isLive: boolean) => {
            globalThis.clearTimeout(timeout);
            pendingProbes.delete(probeId);
            resolve(isLive);
          };
          const timeout = globalThis.setTimeout(
            () => finish(false),
            probeTimeoutMilliseconds,
          );
          pendingProbes.set(probeId, finish);
          channel.postMessage({
            kind: "probe",
            scopeId: candidateScopeId,
            probeId,
          });
        });
      }
      return lockManager.request(
        lockName(candidateScopeId),
        { ifAvailable: true },
        (lock) => lock === null,
      );
    },
    release() {
      releaseHeld();
      channel?.removeEventListener("message", onMessage);
      channel?.close();
      pendingProbes.forEach((finish) => finish(false));
      pendingProbes.clear();
    },
  };
}

export type ContentEditorPersistenceState = Readonly<{
  phase: "loading" | "ready" | "snapshot" | "attempt";
  attempt: SaveAttempt | null;
}>;

export type ContentEditorPersistenceEvent =
  | Readonly<{ type: "hydrated" }>
  | Readonly<{ type: "snapshot" }>
  | Readonly<{ type: "attempt"; attempt: SaveAttempt }>
  /**
   * The server answered the attempt with this key. An answer for an attempt
   * that is no longer the current one is late and changes nothing (#456).
   */
  | Readonly<{ type: "acknowledged"; idempotencyKey: string }>;

export function contentEditorPersistenceTransition(
  state: ContentEditorPersistenceState,
  event: ContentEditorPersistenceEvent,
): ContentEditorPersistenceState {
  switch (event.type) {
    case "hydrated":
      return {
        ...state,
        phase: state.attempt === null ? "ready" : "attempt",
      };
    case "snapshot":
      return { phase: "snapshot", attempt: null };
    case "attempt":
      return { phase: "attempt", attempt: event.attempt };
    case "acknowledged":
      return state.attempt?.idempotencyKey === event.idempotencyKey
        ? { phase: "ready", attempt: null }
        : state;
  }
}

export function outboxAttemptMatchesWorkspace(
  record: ContentEditorOutboxRecord,
  workspaceId: string,
): boolean {
  if (record.attempt === undefined) {
    return false;
  }
  try {
    const body: unknown = JSON.parse(record.attempt.body);
    return (
      typeof body === "object" &&
      body !== null &&
      "workspaceId" in body &&
      body.workspaceId === workspaceId &&
      "baseRevision" in body &&
      body.baseRevision === record.baseRevision
    );
  } catch {
    return false;
  }
}

export function useContentEditorPersistence({
  workspaceId,
  baseRevision,
  edits,
  attemptEdits,
  recoveryBlocked,
  onStorageError,
}: {
  workspaceId: string;
  baseRevision: number;
  /** Every pending edit: the working draft against the confirmed revision. */
  edits: ReadonlyArray<StaleRecoveryEdit>;
  /**
   * The edits of the save attempt whose sent draft this page knows. They are
   * used while that attempt is the stored one. A stored attempt whose sent
   * draft is unknown is written with every pending edit and no newer edits.
   */
  attemptEdits: ContentEditorAttemptEdits | null;
  recoveryBlocked: boolean;
  onStorageError(message: string): void;
}) {
  const scopedPersistence = useMemo(
    () => {
      // A document-local identity is intentionally not stored in
      // sessionStorage: browsers copy that storage when a tab is duplicated.
      // A reload claims any previous durable record into this fresh scope.
      const tabId = crypto.randomUUID();
      return {
        controller: createContentEditorOutboxController(
          workspaceId,
          undefined,
          tabId,
        ),
        tabId,
      };
    },
    [workspaceId],
  );
  const { controller, tabId } = scopedPersistence;
  const leaseRef = useRef<ContentEditorTabLease | null>(null);
  const coordinationWaiter = useRef<{
    promise: Promise<ContentEditorWorkspaceCoordinator>;
    resolve(coordinator: ContentEditorWorkspaceCoordinator): void;
  } | null>(null);
  if (coordinationWaiter.current === null) {
    let resolve!: (coordinator: ContentEditorWorkspaceCoordinator) => void;
    const promise = new Promise<ContentEditorWorkspaceCoordinator>((next) => {
      resolve = next;
    });
    coordinationWaiter.current = { promise, resolve };
  }
  const [coordinated, setCoordinated] = useState(false);
  const [lifecycle, transition] = useReducer(
    contentEditorPersistenceTransition,
    { phase: "loading", attempt: null },
  );
  const coordinate = <Value,>(
    operation: () => Promise<Value>,
  ): Promise<Value> =>
    withContentEditorWorkspaceCoordination(
      coordinationWaiter.current!.promise,
      operation,
    );

  useEffect(() => {
    const lease = createContentEditorTabLease(workspaceId, tabId);
    leaseRef.current = lease;
    let cancelled = false;
    void Promise.all([
      createContentEditorWorkspaceCoordinator(workspaceId),
      lease.ready,
    ]).then(
      ([coordinator]) => {
        if (cancelled) {
          return;
        }
        coordinationWaiter.current!.resolve(coordinator);
        setCoordinated(true);
      },
    );
    return () => {
      cancelled = true;
      lease.release();
      if (leaseRef.current === lease) {
        leaseRef.current = null;
      }
    };
  }, [tabId, workspaceId]);

  /**
   * Writes a stored attempt with the edits of this render or a later one.
   * - An attempt this page knows the sent draft of: its own edits, and the
   *   newer edits list, even when it is empty.
   * - Any other attempt, such as one restored from a record with no newer
   *   edits list: every pending edit, and no newer edits list. The record
   *   then keeps main's shape, and a later reload still treats the sent
   *   draft as unknown. A list here would mark pending edits the attempt
   *   does not send as sent.
   */
  const latest = useRef({ baseRevision, edits, attemptEdits });
  latest.current = { baseRevision, edits, attemptEdits };
  const storeAttempt = (attempt: SaveAttempt): Promise<void> => {
    const current = latest.current;
    return current.attemptEdits?.idempotencyKey === attempt.idempotencyKey
      ? controller.saveAttempt(
          current.baseRevision,
          current.attemptEdits.edits,
          attempt,
          current.attemptEdits.newerEdits,
        )
      : controller.saveAttempt(current.baseRevision, current.edits, attempt);
  };

  /**
   * Counts the writes of the browser recovery record that do not wait for the
   * workspace lock: the per-edit write and the acknowledgement. A recovery
   * clear or snapshot that waits for the lock compares this count when it
   * gets the lock (#373).
   */
  const writesWithoutLock = useRef(0);
  const writeUnlessNewerRecord = (write: () => Promise<void>): Promise<void> => {
    const writesWhenAsked = writesWithoutLock.current;
    // A write made without the lock while this one waited already holds the
    // more recent edits. This write would put older ones back, so it is not
    // made.
    return coordinate(() =>
      writesWithoutLock.current === writesWhenAsked
        ? write()
        : Promise.resolve(),
    );
  };

  // Browser recovery storage holds every pending edit, and the save attempt
  // that has no server answer yet. It is written on every change, also while
  // a save runs: an edit made then is stored as a newer edit beside the
  // attempt, so a tab that closes during the save keeps it (#335). Every save
  // outcome writes the record again, conflict and stale too (#326).
  useEffect(() => {
    if (!coordinated || lifecycle.phase === "loading" || recoveryBlocked) {
      return;
    }
    writesWithoutLock.current += 1;
    const persistence =
      lifecycle.attempt !== null
        ? storeAttempt(lifecycle.attempt)
        : edits.length === 0
          ? controller.clear()
          : controller.snapshot(baseRevision, edits);
    void persistence.catch(() => {
      onStorageError(
        "Browser recovery storage could not record the latest edit. Keep this tab open until it is saved.",
      );
    });
  }, [
    baseRevision,
    controller,
    edits,
    attemptEdits,
    lifecycle.attempt,
    lifecycle.phase,
    onStorageError,
    coordinated,
    recoveryBlocked,
  ]);

  return {
    coordinated,
    ready: lifecycle.phase !== "loading",
    attempt: lifecycle.attempt,
    read: () =>
      coordinate(() => {
        const lease = leaseRef.current;
        return controller.read((scopeId) =>
          lease === null ? Promise.resolve(true) : lease.isScopeLive(scopeId),
        );
      }),
    finishHydration: () => transition({ type: "hydrated" }),
    restoreAttempt: (attempt: SaveAttempt) =>
      transition({ type: "attempt", attempt }),
    discardAttempt: () => transition({ type: "snapshot" }),
    /**
     * Starts a save attempt, or the stored one again. The attempt is returned
     * at once, so the caller can name its sent draft before anything renders.
     * `stored` settles when browser recovery storage holds it. The write runs
     * under the workspace lock and takes the edits current at that time, so
     * an edit made while it waits is not overwritten.
     */
    beginAttempt(body: string): Readonly<{
      attempt: SaveAttempt;
      stored: Promise<void>;
    }> {
      const attempt =
        lifecycle.attempt ?? {
          body,
          idempotencyKey: crypto.randomUUID(),
        };
      transition({ type: "attempt", attempt });
      const stored = coordinate(() => storeAttempt(attempt)).catch(() => {
        onStorageError(
          "Browser recovery storage is unavailable. This save will continue with its stable retry identity.",
        );
      });
      return { attempt, stored };
    },
    /**
     * Ends the stored attempt after the server stored it as `revision`. One
     * write replaces the record with `remaining`, the edits still to save on
     * that revision. The write is queued at once, before the editor renders
     * the new revision, so it lands before any later write (#335).
     *
     * It does not wait for the workspace lock. The record it writes belongs
     * to this tab alone: its key is the workspace id plus this tab's own
     * random id (`tabId` above). No other tab writes that key. Another tab
     * reads it only to claim it, under the lock, and only once this tab's
     * lease is released, so never while this tab is open. Taking the lock
     * here would let a change written after it (the record effect does not
     * take the lock either) land before it and be overwritten.
     */
    acknowledge(
      idempotencyKey: string,
      revision: number,
      remaining: ReadonlyArray<StaleRecoveryEdit>,
    ): Promise<void> {
      transition({ type: "acknowledged", idempotencyKey });
      writesWithoutLock.current += 1;
      return controller.acknowledge(revision, remaining);
    },
    /**
     * A recovery clear or snapshot. It waits for the workspace lock. It is
     * not made if this tab wrote its record without the lock in that time,
     * because that write holds more recent edits (#373).
     */
    clear: () => writeUnlessNewerRecord(() => controller.clear()),
    snapshot: (snapshotEdits: ReadonlyArray<StaleRecoveryEdit>) =>
      writeUnlessNewerRecord(() =>
        controller.snapshot(baseRevision, snapshotEdits),
      ),
  };
}

/** How long autosave waits after a change before it starts a save. */
export const contentEditorAutosaveDelayMs = 250;
/** How long autosave waits before it tries again when a save cannot start. */
export const contentEditorAutosaveRetryMs = 500;

/**
 * What autosave needs to know, from the editor's state (#456).
 *
 * - It runs only while the status is "dirty" and there is something to
 *   send: an edit, or a kept attempt to send again. A newer revision with
 *   nothing to send never starts a save.
 * - Its fingerprint is the revision the edits are on and the edits. The
 *   same edits on a newer revision are new work: they have not been sent
 *   on that revision. While a kept attempt waits to be sent again, the
 *   revision is the attempt's own base, because that is what is sent. A refused save on the same revision, with the same
 *   edits, is not sent again until there is a new edit or a newer revision.
 */
export function contentEditorAutosaveInput({
  status,
  baseRevision,
  edits,
  attemptKept,
  canSave,
}: {
  status: "saved" | "dirty" | "saving" | "conflict" | "stale";
  baseRevision: number;
  edits: ReadonlyArray<StaleRecoveryEdit>;
  attemptKept: boolean;
  /** Every other condition the editor puts on a save. */
  canSave: boolean;
}): Readonly<{ enabled: boolean; fingerprint: string }> {
  return {
    enabled: canSave && status === "dirty" && (edits.length > 0 || attemptKept),
    fingerprint: JSON.stringify([baseRevision, edits]),
  };
}

/**
 * The revision a save attempt was built on, read from its request body.
 * `undefined` when the body does not name one. A restored attempt can be
 * older than the revision the editor has (#456).
 */
export function attemptBaseRevision(
  attempt: Readonly<{ body: string }>,
): number | undefined {
  try {
    const body = JSON.parse(attempt.body) as { baseRevision?: unknown } | null;
    return typeof body?.baseRevision === "number" &&
      Number.isSafeInteger(body.baseRevision)
      ? body.baseRevision
      : undefined;
  } catch {
    return undefined;
  }
}

export function useContentEditorAutosave({
  enabled,
  fingerprint,
  onSave,
}: {
  enabled: boolean;
  fingerprint: string;
  /**
   * Starts a save. Returns false when the editor cannot start one right now —
   * for example while the previous save is still in flight — in which case
   * the autosave keeps retrying instead of treating the edit as saved.
   */
  onSave(): boolean;
}) {
  const lastSavedFingerprint = useRef<string | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let timer: number | undefined;
    const save = () => {
      // One pending timer at a time: a blur while a retry is queued must not
      // start a second chain.
      window.clearTimeout(timer);
      timer = undefined;
      if (lastSavedFingerprint.current === fingerprint) {
        return;
      }
      // The fingerprint is recorded only after a save actually starts. It
      // used to be recorded first, so a save that bailed — the previous one
      // still finishing, say — stranded the edit unsaved until the window
      // lost focus.
      if (onSaveRef.current()) {
        lastSavedFingerprint.current = fingerprint;
        return;
      }
      timer = window.setTimeout(save, contentEditorAutosaveRetryMs);
    };
    timer = window.setTimeout(save, contentEditorAutosaveDelayMs);
    window.addEventListener("blur", save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", save);
    };
  }, [enabled, fingerprint]);
}
