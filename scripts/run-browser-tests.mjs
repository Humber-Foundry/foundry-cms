/**
 * `npm run test:browser`: runs the browser tests (`npm run test:browser:run`)
 * inside the Turbopack dev cache guard (#455).
 *
 * Before the run, it lists the files under
 * apps/reference-site/.next/dev/cache/turbopack. After the run, it lists them
 * again. If the run created or changed a file, the run fails, because a dev
 * server started with that cache on (#404). The check is also done when the
 * browser tests fail, so the output shows both results. When the browser tests
 * fail, their exit code stays. The guard refuses a cache folder that holds a
 * symbolic link.
 *
 * Plain `npm run dev` does not use this script and keeps writing the cache.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import {
  browserRunExitCode,
  cacheWriteFailureMessage,
  listCacheFiles,
  writtenCacheFiles,
} from "./lib/turbopack-dev-cache-guard.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const cacheFolderPath = "apps/reference-site/.next/dev/cache/turbopack";
const cacheFolder = resolve(repositoryRoot, cacheFolderPath);

let before;
try {
  before = listCacheFiles(cacheFolder);
} catch (error) {
  console.error(`test:browser failed before the browser tests started: ${error.message}`);
  process.exit(1);
}

// The browser tests run in their own process group. npm runs the
// test:browser:run steps through `sh`, and `sh` does not send a signal on to
// the step that runs. So this script sends each signal to the whole group.
// The group does not read the terminal, so stdin is not given to it.
const run = spawn("npm", ["run", "test:browser:run"], {
  cwd: repositoryRoot,
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});

// This script does not stop on SIGINT or SIGTERM. It sends the signal to the
// browser test group, waits for npm to stop, and then checks the cache.
let interruptedBy;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    interruptedBy ??= signal;
    // When npm did not start, there is no group, and the "error" handler stops
    // this script.
    if (run.pid === undefined) return;
    try {
      process.kill(-run.pid, signal);
    } catch (error) {
      // ESRCH: the group has already stopped.
      if (error?.code !== "ESRCH") throw error;
    }
  });
}

run.on("error", (error) => {
  console.error(`test:browser failed: could not start the browser tests: ${error.message}`);
  process.exit(1);
});

run.on("exit", (code, signal) => {
  let cacheWritten = false;
  try {
    const written = writtenCacheFiles(before, listCacheFiles(cacheFolder));
    if (written.length > 0) {
      console.error(cacheWriteFailureMessage(cacheFolderPath, written));
      cacheWritten = true;
    }
  } catch (error) {
    // The guard could not check the cache, so the run does not pass.
    console.error(`test:browser failed: ${error.message}`);
    cacheWritten = true;
  }
  const stoppedBy = interruptedBy ?? signal;
  if (stoppedBy) console.error(`test:browser stopped: the browser tests got ${stoppedBy}.`);
  process.exit(browserRunExitCode({ code, signal, interruptedBy, cacheWritten }));
});
