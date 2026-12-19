/**
 * The run-time guard of `npm run test:browser` (#455).
 *
 * The browser test scripts must start the dev server only through
 * `startBrowserTestDevServer` in `scripts/lib/browser-test-dev-server.mjs`,
 * which turns the Turbopack dev cache off (#404). A dev server that starts
 * with that cache on writes files under the cache folder. The guard lists the
 * files before and after the run, and the run fails if a file was created or
 * changed.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * List the files under a folder, with the size and change time of each.
 * When the folder does not exist, the list is empty.
 *
 * @param {string} folder
 * @returns {Map<string, { size: number, mtimeMs: number }>} Keys are paths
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
    const { size, mtimeMs } = lstatSync(path);
    const relativePath = path
      .slice(folder.length + 1)
      .split("\\")
      .join("/");
    files.set(relativePath, { size, mtimeMs });
  }
  return files;
}

/**
 * The files that are new in the second list, or that have a different size
 * or change time. A file that is only in the first list was removed; that is
 * not a write, so it is not in the result.
 *
 * @param {Map<string, { size: number, mtimeMs: number }>} before
 * @param {Map<string, { size: number, mtimeMs: number }>} after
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
    "A `npm run dev` in this worktree during the run also writes the cache.",
  ].join("\n");
}
