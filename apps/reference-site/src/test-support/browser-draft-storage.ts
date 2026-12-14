import { waitForSavesInFlight } from "./wait-for-saves-in-flight";

/**
 * Browser tests in one Vitest browser session share one origin. So the draft
 * outbox in IndexedDB and the stale-edit recovery copies in local storage stay
 * after the test that wrote them. A late save can also write an outbox record
 * after its test ended (#266). Then the result of a test can depend on the
 * tests that ran before it.
 *
 * `browser-test-setup.ts` calls this function before and after every browser
 * test, so that each test starts with empty draft storage.
 *
 * It first waits until no Web Lock is held or requested. The content editor
 * writes its outbox records under its Web Locks, so after that wait no save
 * is still part of the way through a write. Then it deletes every IndexedDB
 * database and clears local storage.
 */
export async function clearBrowserDraftStorage(): Promise<void> {
  await waitForSavesInFlight();
  const databases = await indexedDB.databases();
  await Promise.all(
    databases.flatMap(({ name }) =>
      name === undefined ? [] : [deleteDatabase(name)],
    ),
  );
  window.localStorage.clear();
}

/** The longest time a deletion can wait for an open connection to close. */
const blockedLimitMilliseconds = 2_000;

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    // An outbox operation closes its connection when it finishes, and that
    // lets the deletion go on. A connection that stays open would hold the
    // deletion until the test times out. So fail with the database name.
    let blockedTimer: number | undefined;
    request.onblocked = () => {
      blockedTimer = window.setTimeout(
        () =>
          reject(new Error(`IndexedDB database still open: ${name}`)),
        blockedLimitMilliseconds,
      );
    };
    request.onsuccess = () => {
      window.clearTimeout(blockedTimer);
      resolve();
    };
    request.onerror = () => {
      window.clearTimeout(blockedTimer);
      reject(request.error);
    };
  });
}
