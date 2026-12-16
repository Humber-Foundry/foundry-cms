/**
 * The one place that starts the reference-site dev server for the browser
 * test scripts (#404).
 *
 * A dev server that starts on a saved Turbopack dev cache can hang at
 * "Compiling /". `apps/reference-site/next.config.ts` turns that cache off
 * when FOUNDRY_BROWSER_TEST_DEV_CACHE is "off". This helper sets the
 * variable last in the server's environment, so no caller value can replace
 * it.
 *
 * `scripts/browser-test-dev-cache.test.mjs` fails when a script in the
 * scanned folders starts a dev server in any other way.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const repositoryRoot = resolve(import.meta.dirname, "..", "..");

/**
 * Start `npm run dev` for the reference site from the repository root.
 *
 * @param {string[]} devArguments Words passed to `next dev` after `--`.
 * @param {Record<string, string>} [extraEnv] Values added to the parent
 *   process environment for this server.
 */
export function startBrowserTestDevServer(devArguments, extraEnv = {}) {
  return spawn(
    "npm",
    [
      "run",
      "dev",
      "--workspace",
      "@humber-foundry/reference-site",
      "--",
      ...devArguments,
    ],
    {
      cwd: repositoryRoot,
      detached: true,
      env: {
        ...process.env,
        ...extraEnv,
        FOUNDRY_BROWSER_TEST_DEV_CACHE: "off",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
