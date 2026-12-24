import { vi } from "vitest";

import { listContentEditorOutboxRecords } from "../content-editor-outbox";

/**
 * A check that a refused text never went into the recovery record (#488,
 * #506). The recovery store is the IndexedDB object store
 * "workspace-outbox" (src/content-editor-outbox.ts). `observeRecoveryWrites`
 * records each write to it, so a check also sees a record that a later
 * write replaced. Call it in `beforeEach`, and restore the mocks in
 * `afterEach`.
 */

const recoveryWrites: unknown[] = [];

/** Records each write to the recovery store, then does the write. */
export function observeRecoveryWrites(): void {
  recoveryWrites.length = 0;
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (this.name === "workspace-outbox") recoveryWrites.push(structuredClone(value));
    return key === undefined ? put.call(this, value) : put.call(this, value, key);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a value is a text of only white space, or empty. */
export function isBlank(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

/** Which stored values a check looks for. */
type IsRefused = (value: unknown) => boolean;

/**
 * The value at a field path in a composition's sections. The first segment
 * is the section's id. A segment in a list is the id of an item.
 */
function valueInSections(sections: unknown, path: string): unknown {
  let current: unknown = sections;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      current = current.find((item) => isRecord(item) && item.id === segment);
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Whether a page composition holds a refused text at `path`. */
function compositionHolds(composition: unknown, path: string, isRefused: IsRefused): boolean {
  return isRecord(composition) && isRefused(valueInSections(composition.components, path));
}

/** A recovery edit's value read as a page composition, if it is one. */
function compositionIn(value: unknown): unknown {
  if (typeof value !== "string" || !value.startsWith("{")) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Whether a list of edits holds a refused text for `path`: as the edit's
 * own value, or inside a page composition. A recovery record keeps a change
 * to a page's sections as one edit whose path is the page's slot id and
 * whose value is the composition, so in the default language a registered
 * section's text travels there (src/content-editor-recovery.ts).
 */
function editsHold(edits: unknown, path: string, isRefused: IsRefused): boolean {
  if (!Array.isArray(edits)) return false;
  return edits.some(
    (edit) =>
      isRecord(edit) &&
      ((edit.path === path && isRefused(edit.value)) ||
        compositionHolds(compositionIn(edit.value), path, isRefused)),
  );
}

/**
 * Whether one recovery record holds a refused text for `path`: in its
 * edits, in its newer edits, or in the save body of its attempt (the field
 * edits and the page compositions).
 */
function recordHolds(record: Record<string, unknown>, path: string, isRefused: IsRefused): boolean {
  if (editsHold(record.edits, path, isRefused) || editsHold(record.newerEdits, path, isRefused)) {
    return true;
  }
  const attempt = record.attempt;
  if (!isRecord(attempt) || typeof attempt.body !== "string") return false;
  const body = JSON.parse(attempt.body) as unknown;
  if (!isRecord(body)) return false;
  return (
    editsHold(body.edits, path, isRefused) ||
    (Array.isArray(body.compositions) &&
      body.compositions.some((composition) => compositionHolds(composition, path, isRefused)))
  );
}

/**
 * Whether the recovery store ever held a refused text for `path` in this
 * test: in any record written since `observeRecoveryWrites`, or in a record
 * stored now. A check of the last record only would miss a refused text
 * that a later write replaced.
 */
export async function recoveryHolds(
  workspaceId: string,
  path: string,
  isRefused: IsRefused,
): Promise<boolean> {
  const stored = await listContentEditorOutboxRecords(workspaceId);
  return [...recoveryWrites, ...stored].some(
    (record) =>
      isRecord(record) &&
      typeof record.workspaceId === "string" &&
      (record.workspaceId === workspaceId || record.workspaceId.startsWith(`${workspaceId}::`)) &&
      recordHolds(record, path, isRefused),
  );
}

/** Whether the recovery store ever held a blank text for `path` in this test. */
export function recoveryHoldsBlank(workspaceId: string, path: string): Promise<boolean> {
  return recoveryHolds(workspaceId, path, isBlank);
}
