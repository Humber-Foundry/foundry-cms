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
const cacheFolderPath = "apps/reference-site/.next/dev/cache/turbopack";
const cacheFolder = resolve(repositoryRoot, cacheFolderPath);

// The exit codes after an interrupt. They are the same as
// interruptedExitCode() in scripts/lib/worker-harness.mjs. That module loads
// Playwright and Wrangler, so this script does not import it.
const interruptedExitCodes = { SIGINT: 130, SIGTERM: 143 };

const before = listCacheFiles(cacheFolder);

const run = spawn("npm", ["run", "test:browser:run"], {
  cwd: repositoryRoot,
  stdio: "inherit",
});

// On the first stop signal, wait for the browser tests to stop, so their own
// clean-up runs before the guard checks the cache. A second signal of the same
// kind stops this script at once. A Ctrl-C in the terminal goes to the browser
// tests too, so only SIGTERM is sent on.
let interruptedBy;
process.once("SIGINT", () => {
  interruptedBy ??= "SIGINT";
});
process.once("SIGTERM", () => {
  interruptedBy ??= "SIGTERM";
  run.kill("SIGTERM");
});

run.on("error", (error) => {
  console.error(`test:browser failed: could not start the browser tests: ${error.message}`);
  process.exit(1);
});

run.on("exit", (code, signal) => {
  const written = writtenCacheFiles(before, listCacheFiles(cacheFolder));
  if (written.length > 0) console.error(cacheWriteFailureMessage(cacheFolderPath, written));
  const stoppedBy = interruptedBy ?? signal;
  if (stoppedBy) {
    console.error(`test:browser stopped: the browser tests got ${stoppedBy}.`);
    process.exit(interruptedExitCodes[stoppedBy] ?? 1);
  }
  if (written.length > 0) process.exit(1);
  process.exit(code ?? 1);
});
