/**
 * Waits until no unmounted editor is still part of the way through a save,
 * and fails if one does not finish.
 *
 * Unmount stops the autosave timer, but not a save that has already started.
 * That save writes browser recovery storage under the workspace Web Lock and
 * then sends its POST. If the test's fetch stand-in is removed first, the
 * POST goes to the next test's fetch stand-in (#338).
 *
 * After unmount, the editor's tab leases are released too. So the wait ends
 * when no Web Lock is held or requested at all.
 */
export async function waitForSavesInFlight(): Promise<void> {
  const deadline = performance.now() + 5_000;
  for (;;) {
    const { held = [], pending = [] } = await navigator.locks.query();
    const locks = [...held, ...pending];
    if (locks.length === 0) {
      break;
    }
    if (performance.now() > deadline) {
      throw new Error(
        `Web Locks were still held or requested 5 s after the editors unmounted. A save may not have finished: ${locks
          .map((lock) => lock.name)
          .join(", ")}`,
      );
    }
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  // A lock is released in the same step that settles its request. After
  // that, only promise steps run until the POST. One timer turn lets them
  // all run.
  await new Promise((resolve) => window.setTimeout(resolve, 0));
}
