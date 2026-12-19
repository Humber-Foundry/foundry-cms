/**
 * The Turbopack dev cache guard that `npm run test:browser` runs (#455).
 *
 * The browser test scripts must start the dev server only through
 * `startBrowserTestDevServer` in `scripts/lib/browser-test-dev-server.mjs`,
 * which turns the Turbopack dev cache off (#404). A dev server that starts
 * with that cache on writes files under the cache folder. The guard lists the
 * files before and after the run, and the run fails if a file was created or
 * changed.
 *
 * The guard refuses a cache folder that holds a symbolic link. A write through
 * a link goes to a file outside the list, so the guard cannot see it. A real
 * Turbopack dev cache folder holds only files and folders, with no links.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * The state of one file. A content write changes `ctimeMs`, and a program
 * cannot set it back. A file put in place by a rename has a new `ino`.
 *
 * @typedef {{ size: number, mtimeMs: number, ctimeMs: number, ino: number }} CacheFileState
 */

// The exit codes after an interrupt. They are the same as
// interruptedExitCode() in scripts/lib/worker-harness.mjs. That module loads
// Playwright and Wrangler, so this module does not import it.
const interruptedExitCodes = { SIGINT: 130, SIGTERM: 143 };

function symbolicLinkError(path) {
  return new Error(
    `${path} is a symbolic link. The Turbopack dev cache guard cannot see a write through a link. Remove the link.`,
  );
}

/**
 * List the files under a folder, with the state of each.
 * When the folder does not exist, the list is empty. A file that is removed
 * while the list is made is not in the list.
 *
 * Before it reads a folder, the cache folder too, this function checks the
 * folder with lstat and refuses a link. A link put in place of a folder
 * between that check and the read of the same folder is not found. Only a
 * deliberate race can do that, and a dev server does not.
 *
 * @throws {Error} When the folder is or holds a symbolic link. The message
 *   names it.
 * @param {string} folder
 * @param {{ lstat?: typeof lstatSync }} [options] `lstat` is for tests only.
 * @returns {Map<string, CacheFileState>} Keys are paths
 *   relative to the folder, with "/" between the parts.
 */
export function listCacheFiles(folder, { lstat = lstatSync } = {}) {
  const files = new Map();
  // Node reads through links to folders when it reads a folder tree with
  // `recursive: true`. So this code reads one folder at a time, and it stops
  // at the first link.
  const folders = [folder];
  while (folders.length > 0) {
    const current = folders.pop();
    let entries;
    try {
      if (lstat(current).isSymbolicLink()) throw symbolicLinkError(current);
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      // The cache folder, or a folder in it, does not exist (now).
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) throw symbolicLinkError(path);
      if (entry.isDirectory()) {
        folders.push(path);
        continue;
      }
      let state;
      try {
        state = lstat(path);
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      const relativePath = relative(folder, path).split(sep).join("/");
      const { size, mtimeMs, ctimeMs, ino } = state;
      files.set(relativePath, { size, mtimeMs, ctimeMs, ino });
    }
  }
  return files;
}

/**
 * The files that are new in the second list, or that have a different size,
 * change time, status change time or inode. A file that is only in the first list was removed; that is
 * not a write, so it is not in the result.
 *
 * @param {Map<string, CacheFileState>} before
 * @param {Map<string, CacheFileState>} after
 * @returns {string[]} Relative paths, sorted.
 */
export function writtenCacheFiles(before, after) {
  const written = [];
  for (const [path, now] of after) {
    const then = before.get(path);
    const changed =
      !then ||
      then.size !== now.size ||
      then.mtimeMs !== now.mtimeMs ||
      then.ctimeMs !== now.ctimeMs ||
      then.ino !== now.ino;
    if (changed) written.push(path);
  }
  return written.sort();
}

/**
 * The message for a failed run.
 *
 * @param {string} folder The cache folder, as the message shows it.
 * @param {string[]} files Relative paths from `writtenCacheFiles`.
 */
export function cacheWriteFailureMessage(folder, files) {
  return [
    `test:browser failed: the run created or changed ${files.length} file(s) in ${folder}:`,
    ...files.map((file) => `  ${folder}/${file}`),
    "A dev server started with the Turbopack dev cache on. Start each dev server only through",
    "startBrowserTestDevServer in scripts/lib/browser-test-dev-server.mjs, which turns the cache off.",
    "See https://github.com/Humber-Foundry/foundry-cms/issues/404.",
    "An `npm run dev` that runs in this worktree at the same time also writes the cache.",
  ].join("\n");
}

/**
 * The exit code of `npm run test:browser`.
 *
 * - An interrupt gives 130 for SIGINT and 143 for SIGTERM.
 * - When the browser tests fail, their exit code stays.
 * - When the browser tests pass and the cache was written, the code is 1.
 *
 * @param {object} run
 * @param {number | null} run.code The exit code of `npm run test:browser:run`.
 * @param {string | null} [run.signal] The signal that stopped npm, if any.
 * @param {string} [run.interruptedBy] The first signal this script got, if any.
 * @param {boolean} [run.cacheWritten] True when the cache was written, or when
 *   the guard could not check it.
 */
export function browserRunExitCode({ code, signal, interruptedBy, cacheWritten = false }) {
  const stoppedBy = interruptedBy ?? signal;
  if (stoppedBy) return interruptedExitCodes[stoppedBy] ?? 1;
  if (code !== 0) return code ?? 1;
  return cacheWritten ? 1 : 0;
}
