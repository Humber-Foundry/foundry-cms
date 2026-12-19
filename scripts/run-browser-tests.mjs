/**
 * `npm run test:browser`: runs the browser tests (`npm run test:browser:run`)
 * inside the Turbopack dev cache guard (#455).
 *
 * Before the run, it lists the files under
 * apps/reference-site/.next/dev/cache/turbopack. After the run, it lists them
 * again. If the run created or changed a file, the run fails, because a dev
 * server started with that cache on (#404). The check is also done when the
 * browser tests fail, so the output shows both results.
 *
 * Plain `npm run dev` does not use this script and keeps writing the cache.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import {
  cacheWriteFailureMessage,
  listCacheFiles,
  writtenCacheFiles,
} from "./lib/turbopack-dev-cache-guard.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const cacheFolderName = "apps/reference-site/.next/dev/cache/turbopack";
const cacheFolder = resolve(repositoryRoot, cacheFolderName);

const before = listCacheFiles(cacheFolder);

const run = spawn("npm", ["run", "test:browser:run"], {
  cwd: repositoryRoot,
  stdio: "inherit",
});

// Give a stop signal to the browser tests too, and wait for them to stop,
// so their own clean-up runs before the guard checks the cache.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => run.kill(signal));
}

run.on("error", (error) => {
  console.error(`test:browser failed: could not start the browser tests: ${error.message}`);
  process.exit(1);
});

run.on("exit", (code, signal) => {
  const written = writtenCacheFiles(before, listCacheFiles(cacheFolder));
  if (written.length > 0) {
    console.error(cacheWriteFailureMessage(cacheFolderName, written));
    process.exit(1);
  }
  if (signal) {
    console.error(`test:browser failed: the browser tests stopped on ${signal}.`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
