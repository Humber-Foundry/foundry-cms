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
  refuseDuringStop();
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
// How long the stop waits for the process groups to stop after SIGTERM, and
// then after SIGKILL.
const stopWaitMs = 10_000;
const killWaitMs = 2_000;
const pollMs = 50;

const realSystem = {
  kill: (pid, signal) => process.kill(pid, signal),
  exit: (code) => process.exit(code),
  now: () => Date.now(),
  sleep: (ms) => new Promise((wait) => setTimeout(wait, ms)),
};
let system = realSystem;

/**
 * The process groups of the dev servers that this helper started and has not
 * yet seen stop. A group is removed as soon as a probe or a signal gives
 * ESRCH, and it is not probed or signalled again: its ID can be given to a
 * new, unrelated group.
 */
const liveGroups = new Set();

/** The first SIGINT or SIGTERM, once a stop has started. */
let stopSignal;

/**
 * Stop each dev server's process group when this process gets SIGINT or
 * SIGTERM, then exit with 130 or 143.
 *
 * - There is one handler for each signal while at least one group runs or a
 *   stop runs, and none at other times.
 * - The stop sends SIGTERM to each group and waits up to 10 s. Then it sends
 *   SIGKILL to each group that still runs, and waits up to 2 s more.
 * - A second SIGINT or SIGTERM during the stop sends SIGKILL at once to each
 *   group that still runs. The exit code stays the code of the first signal.
 * - During the stop, `startBrowserTestDevServer` and this function refuse a
 *   new server with an error.
 *
 * The browser scripts also stop their server in a `finally` block. A second
 * stop does no harm.
 *
 * @param {import("node:child_process").ChildProcess} server A process that
 *   was started with `detached: true`, so its PID is its process group.
 */
export function stopDevServerOnSignal(server) {
  refuseDuringStop();
  const group = server.pid;
  // A PID of 1 or less is not a process group that this code may stop:
  // kill(-1) sends the signal to every process of this user.
  if (!Number.isInteger(group) || group <= 1) return;
  if (liveGroups.size === 0) addHandlers();
  liveGroups.add(group);
  // npm is the group leader. When npm exits, a `next dev` process in its
  // group can still run. So the group stays in the set until a probe finds
  // it gone. The timer does not keep this process running.
  server.once("exit", function forgetWhenGroupStops() {
    if (!liveGroups.has(group)) return;
    if (groupIsRunning(group)) {
      setTimeout(forgetWhenGroupStops, 100).unref();
      return;
    }
    if (liveGroups.size === 0 && !stopSignal) removeHandlers();
  });
}

function refuseDuringStop() {
  if (stopSignal) {
    throw new Error(`Dev server start refused: the dev servers are stopping on ${stopSignal}.`);
  }
}

function addHandlers() {
  process.on("SIGINT", onStopSignal);
  process.on("SIGTERM", onStopSignal);
}

function removeHandlers() {
  process.removeListener("SIGINT", onStopSignal);
  process.removeListener("SIGTERM", onStopSignal);
}

function onStopSignal(signal) {
  if (stopSignal) {
    for (const group of [...liveGroups]) signalGroup(group, "SIGKILL");
    return;
  }
  stopSignal = signal;
  void stopGroupsAndExit();
}

// The stop keeps the clock, sleep and exit functions that it started with.
// So a test that puts the real ones back during a stop cannot make the stop
// call the real process.exit.
async function stopGroupsAndExit() {
  const { exit, now, sleep } = system;
  const waitForGroupsToStop = async (ms) => {
    const deadline = now() + ms;
    for (;;) {
      forgetGroupsThatStopped();
      if (liveGroups.size === 0 || now() >= deadline) return;
      await sleep(pollMs);
    }
  };
  for (const group of [...liveGroups]) signalGroup(group, "SIGTERM");
  await waitForGroupsToStop(stopWaitMs);
  for (const group of [...liveGroups]) signalGroup(group, "SIGKILL");
  await waitForGroupsToStop(killWaitMs);
  exit(signalExitCodes[stopSignal]);
}

// Probes each group in the set as it is now. A group that is gone is removed.
function forgetGroupsThatStopped() {
  for (const group of [...liveGroups]) groupIsRunning(group);
}

// This function does not throw, so one group that cannot be stopped does
// not keep the others running or change the exit code.
function signalGroup(group, signal) {
  if (!liveGroups.has(group)) return;
  try {
    system.kill(-group, signal);
  } catch (error) {
    if (error?.code === "ESRCH") {
      liveGroups.delete(group);
      return;
    }
    console.error(`Could not send ${signal} to dev server process group ${group}: ${error}`);
  }
}

// A probe. A group that is gone is removed from the set.
function groupIsRunning(group) {
  if (!liveGroups.has(group)) return false;
  try {
    system.kill(-group, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") {
      liveGroups.delete(group);
      return false;
    }
    // EPERM: a process in the group runs as another user, so it runs.
    return true;
  }
}

/**
 * For tests only: use `testSystem` in place of process.kill, process.exit,
 * Date.now and setTimeout. The returned function puts the real ones back and
 * clears the helper's state.
 *
 * @param {Partial<typeof realSystem>} testSystem
 */
export function useStopSystemForTests(testSystem) {
  system = { ...realSystem, ...testSystem };
  return () => {
    system = realSystem;
    stopSignal = undefined;
    liveGroups.clear();
    removeHandlers();
  };
}
