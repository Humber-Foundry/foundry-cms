"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import type { ContentEditorState } from "./content-editor-history";
import {
  createContentEditorOutboxController,
  type ContentEditorOutboxRecord,
} from "./content-editor-outbox";
import type { StaleRecoveryEdit } from "./content-editor-recovery";

type SaveAttempt = NonNullable<ContentEditorOutboxRecord["attempt"]>;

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
  | Readonly<{ type: "acknowledged" }>;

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
      return { phase: "ready", attempt: null };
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
  editorStatus,
  recoveryBlocked,
  onStorageError,
}: {
  workspaceId: string;
  baseRevision: number;
  edits: ReadonlyArray<StaleRecoveryEdit>;
  editorStatus: ContentEditorState["status"];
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
   * Writes the recovery record: the edits given, plus the save attempt that
   * has no server answer yet, if there is one. With neither, the record is
   * cleared.
   */
  const storeRecoveryRecord = (
    recordEdits: ReadonlyArray<StaleRecoveryEdit>,
    attempt: SaveAttempt | null,
  ): Promise<void> =>
    attempt !== null
      ? controller.saveAttempt(baseRevision, recordEdits, attempt)
      : recordEdits.length === 0
        ? controller.clear()
        : controller.snapshot(baseRevision, recordEdits);

  // Browser recovery storage always holds every edit the working draft has
  // over the confirmed revision, and the save attempt that has no answer yet.
  // Every save outcome writes it, conflict and stale too, and so does every
  // edit made while a save runs (#326).
  //
  // Every write goes through the workspace lock, in the order it was asked
  // for, so a newer record always lands after an older one. `beginAttempt`
  // and `acknowledge()` use the same lock.
  //
  // Two moments are skipped:
  // - While `recoveryBlocked` is set: recovered edits clash with the draft,
  //   or the workspace opened stale. The stored record is then the only copy
  //   of those edits, and the editor writes it only when the owner settles
  //   each clash.
  // - The moment after `acknowledge()` cleared the record, while the status
  //   is still "saving". The working draft is still compared with the old
  //   revision then. The "saved" step comes next and writes the record on the
  //   new revision.
  useEffect(() => {
    if (
      !coordinated ||
      lifecycle.phase === "loading" ||
      recoveryBlocked ||
      (editorStatus === "saving" && lifecycle.phase === "ready")
    ) {
      return;
    }
    const attempt = lifecycle.attempt;
    void coordinate(() => storeRecoveryRecord(edits, attempt)).catch(() => {
      onStorageError(
        "Browser recovery storage could not record the latest edit. Keep this tab open until it is saved.",
      );
    });
  }, [
    baseRevision,
    controller,
    editorStatus,
    edits,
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
    async beginAttempt(body: string) {
      const attempt =
        lifecycle.attempt ?? {
          body,
          idempotencyKey: crypto.randomUUID(),
      };
      transition({ type: "attempt", attempt });
      try {
        await coordinate(() =>
          controller.saveAttempt(baseRevision, edits, attempt),
        );
      } catch (error) {
        onStorageError(
          "Browser recovery storage is unavailable. This save will continue with its stable retry identity.",
        );
      }
      return attempt;
    },
    async acknowledge() {
      transition({ type: "acknowledged" });
      await coordinate(() => controller.clear());
    },
    /**
     * Writes these edits as the recovery record. A save attempt with no
     * server answer stays in the record: only a server answer ends it.
     */
    storeEdits: (recordEdits: ReadonlyArray<StaleRecoveryEdit>) =>
      coordinate(() =>
        storeRecoveryRecord(recordEdits, lifecycle.attempt),
      ),
  };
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
      timer = window.setTimeout(save, 500);
    };
    timer = window.setTimeout(save, 250);
    window.addEventListener("blur", save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", save);
    };
  }, [enabled, fingerprint]);
}
