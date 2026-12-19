/**
 * The Turbopack dev cache guard that `npm run test:browser` runs (#455).
 *
 * The browser test scripts must start the dev server only through
 * `startBrowserTestDevServer` in `scripts/lib/browser-test-dev-server.mjs`,
 * which turns the Turbopack dev cache off (#404). A dev server that starts
 * with that cache on writes files under the cache folder. The guard lists the
 * files before and after the run, and the run fails if a file was created or
 * changed.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * The size and change time of one file.
 *
 * @typedef {{ size: number, mtimeMs: number }} CacheFileState
 */

/**
 * List the files under a folder, with the size and change time of each.
 * When the folder does not exist, the list is empty. A file that is removed
 * while the list is made is not in the list.
 *
 * @param {string} folder
 * @returns {Map<string, CacheFileState>} Keys are paths
 *   relative to the folder, with "/" between the parts.
 */
export function listCacheFiles(folder) {
  const files = new Map();
  let entries;
  try {
    entries = readdirSync(folder, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    let state;
    try {
      state = lstatSync(path);
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    const relativePath = relative(folder, path).split(sep).join("/");
    files.set(relativePath, { size: state.size, mtimeMs: state.mtimeMs });
  }
  return files;
}

/**
 * The files that are new in the second list, or that have a different size
 * or change time. A file that is only in the first list was removed; that is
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
    if (!then || then.size !== now.size || then.mtimeMs !== now.mtimeMs) written.push(path);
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
