import {
  maximumRecoveryEdits,
  recoveryEditKey,
  type StaleRecoveryEdit,
} from "./content-editor-recovery";

const databaseName = "foundry-cms-content-editor";
const storeName = "workspace-outbox";

/**
 * One tab's browser recovery record.
 *
 * - `edits`: the edits on `baseRevision`. With an `attempt`, these are the
 *   edits that attempt sends.
 * - `attempt`: a save attempt that has no server answer yet. A retry sends
 *   its key and body unchanged.
 * - `newerEdits`: the edits made after the attempt started, on top of the
 *   draft the attempt sends. Each `baseValue` is the attempt's value. Every
 *   record with an attempt has this list, also when it is empty, and then
 *   `edits` are exactly the attempt's edits (#335).
 *
 *   The rule: `newerEdits` present, even `[]`, means `edits` are exactly the
 *   attempt's edits. `newerEdits` absent means main's shape: `edits` are
 *   every pending edit and can hold edits the attempt does not send, so the
 *   draft the attempt sends is unknown, as before.
 *
 * Edits are keyed by language and path (`recoveryEditKey`).
 */
export type ContentEditorOutboxRecord = Readonly<{
  workspaceId: string;
  baseRevision: number;
  edits: ReadonlyArray<StaleRecoveryEdit>;
  attempt?: Readonly<{
    body: string;
    idempotencyKey: string;
  }>;
  newerEdits?: ReadonlyArray<StaleRecoveryEdit>;
}>;

/**
 * Every edit in a record as one list on its base revision. A newer edit
 * replaces the attempt's edit at the same language and path, and keeps that
 * edit's base value. A newer edit that puts a value back to the base value
 * removes the edit, unless it carries the English a French text was checked
 * against (`basis`, #300). Every newer record of a written translation
 * carries it, so such an edit is kept and sends that check.
 */
export function outboxRecordEdits(
  record: Pick<ContentEditorOutboxRecord, "edits" | "newerEdits">,
): StaleRecoveryEdit[] {
  const edits = new Map(
    record.edits.map((edit) => [recoveryEditKey(edit), edit]),
  );
  for (const newer of record.newerEdits ?? []) {
    const key = recoveryEditKey(newer);
    const sent = edits.get(key);
    if (sent === undefined) {
      edits.set(key, newer);
    } else if (newer.value === sent.baseValue && newer.basis === undefined) {
      // The text is back to where it was, and no check is recorded: there
      // is nothing to send. A written translation carries `basis` (#300).
      edits.delete(key);
    } else {
      edits.set(key, { ...newer, baseValue: sent.baseValue });
    }
  }
  return [...edits.values()];
}

/** The number of edits a record holds, the attempt's and the newer ones. */
function outboxRecordSize(
  record: Pick<ContentEditorOutboxRecord, "edits" | "newerEdits">,
): number {
  return record.edits.length + (record.newerEdits?.length ?? 0);
}

function hasUniqueEditKeys(edits: ReadonlyArray<unknown>): boolean {
  return (
    new Set(
      edits.map((edit: unknown) =>
        isOutboxEdit(edit) ? recoveryEditKey(edit) : "",
      ),
    ).size === edits.length
  );
}

type StoredContentEditorOutboxRecord = ContentEditorOutboxRecord &
  Readonly<{ updatedAt?: number }>;

function outboxTimestamp(): number {
  return typeof performance === "undefined"
    ? Date.now()
    : performance.timeOrigin + performance.now();
}

type ContentEditorOutboxDriver = Readonly<{
  read(workspaceId: string): Promise<ContentEditorOutboxRecord | null>;
  list?(
    workspaceId: string,
  ): Promise<ReadonlyArray<ContentEditorOutboxRecord>>;
  write(record: ContentEditorOutboxRecord): Promise<void>;
  clear(workspaceId: string): Promise<void>;
  replace?(
    record: ContentEditorOutboxRecord,
    sourceWorkspaceIds: ReadonlyArray<string>,
  ): Promise<void>;
}>;

function openOutbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 3);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, {
          keyPath: "workspaceId",
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
  });
}

function complete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function isOutboxEdit(
  value: unknown,
): value is ContentEditorOutboxRecord["edits"][number] {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    typeof value.path === "string" &&
    "value" in value &&
    typeof value.value === "string" &&
    "baseValue" in value &&
    typeof value.baseValue === "string" &&
    (!("language" in value) || typeof value.language === "string") &&
    // The English a French text was checked against (#300). A record
    // written before #300 has none. `null`: the translation has no basis
    // (#391).
    (!("basis" in value) ||
      typeof value.basis === "string" ||
      value.basis === null)
  );
}

function isOutboxAttempt(
  value: unknown,
): value is NonNullable<ContentEditorOutboxRecord["attempt"]> {
  return (
    typeof value === "object" &&
    value !== null &&
    "body" in value &&
    typeof value.body === "string" &&
    "idempotencyKey" in value &&
    typeof value.idempotencyKey === "string" &&
    /^[A-Za-z0-9._:-]{16,128}$/u.test(value.idempotencyKey)
  );
}

function parseOutboxCandidate(
  candidate: unknown,
  workspaceId: string,
): ContentEditorOutboxRecord | null {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !("workspaceId" in candidate) ||
    (candidate.workspaceId !== workspaceId &&
      !(
        !workspaceId.includes("::") &&
        typeof candidate.workspaceId === "string" &&
        candidate.workspaceId.startsWith(`${workspaceId}::`)
      )) ||
    !("baseRevision" in candidate) ||
    !Number.isSafeInteger(candidate.baseRevision) ||
    !("edits" in candidate) ||
    !Array.isArray(candidate.edits) ||
    !candidate.edits.every(isOutboxEdit) ||
    !hasUniqueEditKeys(candidate.edits) ||
    ("attempt" in candidate &&
      candidate.attempt !== undefined &&
      !isOutboxAttempt(candidate.attempt)) ||
    ("newerEdits" in candidate &&
      candidate.newerEdits !== undefined &&
      (!("attempt" in candidate) ||
        candidate.attempt === undefined ||
        !Array.isArray(candidate.newerEdits) ||
        !candidate.newerEdits.every(isOutboxEdit) ||
        !hasUniqueEditKeys(candidate.newerEdits)))
  ) {
    return null;
  }
  return candidate as ContentEditorOutboxRecord;
}

export async function listContentEditorOutboxRecords(
  workspaceId: string,
): Promise<ReadonlyArray<ContentEditorOutboxRecord>> {
  const database = await openOutbox();
  try {
    const transaction = database.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).getAll();
    const result = await new Promise<unknown>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await complete(transaction);
    return Array.isArray(result)
      ? result
          .map((candidate) =>
            parseOutboxCandidate(candidate, workspaceId),
          )
          .filter(
            (candidate): candidate is ContentEditorOutboxRecord =>
              candidate !== null,
          )
      : [];
  } finally {
    database.close();
  }
}

async function readContentEditorOutboxEntry(
  workspaceId: string,
): Promise<ContentEditorOutboxRecord | null> {
  const entries = await listContentEditorOutboxRecords(workspaceId);
  return workspaceId.includes("::")
    ? entries.find(({ workspaceId: id }) => id === workspaceId) ?? null
    : entries[0] ?? null;
}

export async function readContentEditorOutbox(
  workspaceId: string,
): Promise<ContentEditorOutboxRecord | null> {
  const record = await readContentEditorOutboxEntry(workspaceId);
  return record === null
    ? null
    : {
        workspaceId: workspaceId.split("::")[0]!,
        baseRevision: record.baseRevision,
        edits: record.edits,
        ...(record.attempt === undefined
          ? {}
          : { attempt: record.attempt }),
        ...(record.newerEdits === undefined
          ? {}
          : { newerEdits: record.newerEdits }),
      };
}

export async function writeContentEditorOutbox(
  record: ContentEditorOutboxRecord,
): Promise<void> {
  const database = await openOutbox();
  try {
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(
      structuredClone({ ...record, updatedAt: outboxTimestamp() }),
    );
    await complete(transaction);
  } finally {
    database.close();
  }
}

async function replaceContentEditorOutboxEntries(
  record: ContentEditorOutboxRecord,
  sourceWorkspaceIds: ReadonlyArray<string>,
): Promise<void> {
  const database = await openOutbox();
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    store.put(structuredClone({ ...record, updatedAt: outboxTimestamp() }));
    sourceWorkspaceIds
      .filter((sourceWorkspaceId) => sourceWorkspaceId !== record.workspaceId)
      .forEach((sourceWorkspaceId) => store.delete(sourceWorkspaceId));
    await complete(transaction);
  } finally {
    database.close();
  }
}

export async function clearContentEditorOutbox(
  workspaceId: string,
): Promise<void> {
  const database = await openOutbox();
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    if (workspaceId.includes("::")) {
      store.delete(workspaceId);
    } else {
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const request = store.getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      keys
        .filter(
          (key) =>
            typeof key === "string" &&
            (key === workspaceId ||
              key.startsWith(`${workspaceId}::`)),
        )
        .forEach((key) => store.delete(key));
    }
    await complete(transaction);
  } finally {
    database.close();
  }
}

export function createContentEditorOutboxController(
  workspaceId: string,
  driver: ContentEditorOutboxDriver = {
    read: readContentEditorOutboxEntry,
    list: listContentEditorOutboxRecords,
    write: writeContentEditorOutbox,
    clear: clearContentEditorOutbox,
    replace: replaceContentEditorOutboxEntries,
  },
  scopeId = workspaceId,
) {
  const storageId =
    scopeId === workspaceId
      ? workspaceId
      : `${workspaceId}::${scopeId}`;
  let queue = Promise.resolve();
  const serialize = (operation: () => Promise<void>): Promise<void> => {
    const result = queue.catch(() => undefined).then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const record = (
    baseRevision: number,
    edits: ReadonlyArray<StaleRecoveryEdit>,
    attempt?: ContentEditorOutboxRecord["attempt"],
    newerEdits?: ReadonlyArray<StaleRecoveryEdit>,
  ): Promise<void> =>
    // A record with more edits could not be read back, so the write is
    // refused and the record already stored stays (#343). The attempt's
    // edits and the newer edits count together (#335).
    outboxRecordSize({ edits, newerEdits }) > maximumRecoveryEdits
      ? Promise.reject(new Error("content_editor_outbox_too_large"))
      : serialize(() =>
          driver.write({
            workspaceId: storageId,
            baseRevision,
            edits,
            // The newer edits list is written only when the caller gives
            // one. A caller that does not know the draft the attempt sends
            // gives none, so the record keeps main's shape.
            ...(attempt === undefined
              ? {}
              : newerEdits === undefined
                ? { attempt }
                : { attempt, newerEdits }),
          }),
        );

  return Object.freeze({
    read: async (
      isScopeLive: (scopeId: string) => Promise<boolean> = async () =>
        true,
    ) => {
      const own = await driver.read(storageId);
      const candidates =
        driver.list === undefined
          ? own === null && storageId !== workspaceId
            ? [await driver.read(workspaceId)].filter(
                (
                  candidate,
                ): candidate is ContentEditorOutboxRecord =>
                  candidate !== null,
              )
            : own === null
              ? []
              : [own]
          : await driver.list(workspaceId);
      // A stored record with too many edits is not read. The read stops, so
      // the record is not claimed, replaced or cleared, and its edits stay
      // in storage (#343).
      if (
        candidates.some(
          (candidate) => outboxRecordSize(candidate) > maximumRecoveryEdits,
        )
      ) {
        throw new Error("content_editor_outbox_too_large");
      }
      const recoverable: ContentEditorOutboxRecord[] = [];
      for (const candidate of candidates) {
        if (candidate.workspaceId === storageId) {
          recoverable.push(candidate);
          continue;
        }
        const separator = `${workspaceId}::`;
        if (
          !candidate.workspaceId.startsWith(separator) ||
          !(await isScopeLive(candidate.workspaceId.slice(separator.length)))
        ) {
          recoverable.push(candidate);
        }
      }
      if (recoverable.length === 0) {
        return null;
      }
      recoverable.sort(
        (first, second) =>
          ((first as StoredContentEditorOutboxRecord).updatedAt ?? 0) -
          ((second as StoredContentEditorOutboxRecord).updatedAt ?? 0),
      );
      const attempted = recoverable.filter(
        ({ attempt }) => attempt !== undefined,
      );
      const selected: ContentEditorOutboxRecord[] =
        attempted.length === 0 ? [] : [attempted.at(-1)!];
      if (attempted.length === 0) {
        const ownCandidate = recoverable.find(
          ({ workspaceId: id }) => id === storageId,
        );
        const candidates =
          ownCandidate === undefined
            ? recoverable
            : [
                ownCandidate,
                ...recoverable.filter(
                  ({ workspaceId: id }) => id !== storageId,
                ),
              ];
        const claimedEdits = new Map<string, StaleRecoveryEdit>();
        for (const candidate of candidates) {
          const conflicts = candidate.edits.some((edit) => {
            const claimed = claimedEdits.get(recoveryEditKey(edit));
            return (
              claimed !== undefined &&
              (claimed.baseValue !== edit.baseValue ||
                claimed.value !== edit.value ||
                claimed.basis !== edit.basis)
            );
          });
          if (conflicts) {
            continue;
          }
          selected.push(candidate);
          candidate.edits.forEach((edit) =>
            claimedEdits.set(recoveryEditKey(edit), edit),
          );
        }
      }
      // Keyed by language and path, so an English and a French edit at one
      // path are both kept (#299).
      const editsByPath = new Map<string, StaleRecoveryEdit>();
      for (const candidate of selected) {
        for (const edit of candidate.edits) {
          editsByPath.set(recoveryEditKey(edit), edit);
        }
      }
      const latest = selected.at(-1)!;
      const stored: ContentEditorOutboxRecord = {
        workspaceId: storageId,
        baseRevision: Math.max(
          ...selected.map(({ baseRevision }) => baseRevision),
        ),
        edits: [...editsByPath.values()],
        ...(selected.length === 1 && latest.attempt !== undefined
          ? { attempt: latest.attempt }
          : {}),
        ...(selected.length === 1 &&
        latest.attempt !== undefined &&
        latest.newerEdits !== undefined
          ? { newerEdits: latest.newerEdits }
          : {}),
      };
      if (outboxRecordSize(stored) > maximumRecoveryEdits) {
        throw new Error("content_editor_outbox_too_large");
      }
      if (
        selected.some(({ workspaceId: id }) => id !== storageId)
      ) {
        await serialize(async () => {
          if (driver.replace === undefined) {
            await driver.write(stored);
            for (const candidate of selected) {
              if (candidate.workspaceId !== storageId) {
                await driver.clear(candidate.workspaceId);
              }
            }
          } else {
            await driver.replace(
              stored,
              selected.map(({ workspaceId: id }) => id),
            );
          }
        });
      }
      return { ...stored, workspaceId };
    },
    snapshot: (
      baseRevision: number,
      edits: ReadonlyArray<StaleRecoveryEdit>,
    ) => record(baseRevision, edits),
    saveAttempt: (
      baseRevision: number,
      edits: ReadonlyArray<StaleRecoveryEdit>,
      attempt: NonNullable<ContentEditorOutboxRecord["attempt"]>,
      /**
       * The edits made after the attempt started. Give them, even `[]`, only
       * when `edits` are exactly the attempt's edits. Leave them out when
       * the draft the attempt sends is unknown.
       */
      newerEdits?: ReadonlyArray<StaleRecoveryEdit>,
    ) => record(baseRevision, edits, attempt, newerEdits),
    /**
     * Ends the stored attempt after the server stored it as `revision`. One
     * write replaces the record with the edits still to save on that
     * revision, or clears it when there are none. There is no moment with no
     * record while edits are still to save (#335).
     */
    acknowledge: (
      revision: number,
      edits: ReadonlyArray<StaleRecoveryEdit>,
    ): Promise<void> =>
      outboxRecordSize({ edits }) > maximumRecoveryEdits
        ? Promise.reject(new Error("content_editor_outbox_too_large"))
        : serialize(async () => {
            // A late answer is for an older revision than the record this
            // tab wrote after a newer revision arrived. It must not clear
            // that record or move it back: the record holds the owner's
            // unsaved text on the newer revision (#456).
            const stored = await driver.read(storageId);
            if (
              stored !== null &&
              stored.workspaceId === storageId &&
              stored.baseRevision > revision
            ) {
              return;
            }
            if (edits.length === 0) {
              await driver.clear(storageId);
              return;
            }
            await driver.write({ workspaceId: storageId, baseRevision: revision, edits });
          }),
    clear: () => serialize(() => driver.clear(storageId)),
  });
}
