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
 *
 * The server runs in its own process group. So when a signal stops the
 * script, the server does not get the signal, and the script's `finally`
 * block does not run. The helper stops the server's process group on SIGINT
 * or SIGTERM, and then the script exits with 130 or 143 (#483).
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
  const server = spawn(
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
  stopDevServerOnSignal(server);
  return server;
}

// The exit codes after a signal, as the shell gives them.
const signalExitCodes = { SIGINT: 130, SIGTERM: 143 };
// How long the handler waits for a process group to stop after SIGTERM,
// before it sends SIGKILL.
const stopWaitMs = 10_000;

/** The dev servers that run now. Each one is a process group leader. */
const runningServers = new Set();

/**
 * Stop each running dev server's process group when this process gets
 * SIGINT or SIGTERM, then exit with 130 or 143. There is one handler for each
 * signal while at least one server runs, and none when no server runs. A
 * second signal of the same kind stops this process at once.
 *
 * The browser scripts also stop their server in a `finally` block. A second
 * stop does no harm.
 *
 * @param {import("node:child_process").ChildProcess} server A process that
 *   was started with `detached: true`, so its PID is its process group.
 */
export function stopDevServerOnSignal(server) {
  // A PID of 1 or less is not a process group that this code may stop:
  // kill(-1) sends the signal to every process of this user.
  if (!Number.isInteger(server.pid) || server.pid <= 1) return;
  if (runningServers.size === 0) {
    process.once("SIGINT", stopServersAndExit);
    process.once("SIGTERM", stopServersAndExit);
  }
  runningServers.add(server);
  // npm is the group leader. When npm exits, a `next dev` process in its
  // group can still run. So the server stays in the set until its whole
  // group has stopped. The timer does not keep this process running.
  server.once("exit", function forgetWhenGroupStops() {
    if (groupIsRunning(server.pid)) {
      setTimeout(forgetWhenGroupStops, 100).unref();
      return;
    }
    runningServers.delete(server);
    if (runningServers.size === 0) {
      process.removeListener("SIGINT", stopServersAndExit);
      process.removeListener("SIGTERM", stopServersAndExit);
    }
  });
}

async function stopServersAndExit(signal) {
  const groups = [...runningServers].map((server) => server.pid);
  for (const group of groups) signalGroup(group, "SIGTERM");
  const deadline = Date.now() + stopWaitMs;
  while (groups.some(groupIsRunning) && Date.now() < deadline) {
    await new Promise((wait) => setTimeout(wait, 50));
  }
  for (const group of groups.filter(groupIsRunning)) signalGroup(group, "SIGKILL");
  process.exit(signalExitCodes[signal]);
}

// This function does not throw, so one group that cannot be stopped does
// not keep the others running or change the exit code.
function signalGroup(group, signal) {
  try {
    process.kill(-group, signal);
  } catch (error) {
    // ESRCH: the group has already stopped.
    if (error?.code === "ESRCH") return;
    console.error(`Could not send ${signal} to dev server process group ${group}: ${error}`);
  }
}

function groupIsRunning(group) {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    // EPERM: a process in the group runs as another user, so it runs.
    return true;
  }
}
