/**
 * A stand-in for a browser test script in the #483 signal tests. It starts
 * the stub dev server the way `startBrowserTestDevServer` starts `npm run dev`:
 * detached, in its own process group, and given to `stopDevServerOnSignal`.
 * Like the browser scripts, it stops the server in a `finally` block.
 *
 * It writes "group <process group>" at once after it starts the stub, before
 * the stub listens. So a test can stop the group even when the stub never
 * listens. It writes "ready <port> <process group>" when the stub listens.
 *
 * The first argument is the mode:
 * - "wait": waits until a signal stops it.
 * - "wait-ignore-term": as "wait", but the stub's child ignores SIGTERM.
 * - "leader-exits": the stub's parent exits by itself and its child runs on.
 *   The script writes "leader gone" and waits until a signal stops it.
 * - "pass": stops the server, writes "handlers <SIGINT> <SIGTERM>" with the
 *   number of each signal handler after the server's group stopped, and
 *   exits 0.
 * - "fail": fails with exit code 4 after the server stops.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { stopDevServerOnSignal } from "../browser-test-dev-server.mjs";
import { killChecked, readLines, wholeNumber } from "./test-process-tools.mjs";

const mode = process.argv[2];

const server = spawn(
  process.execPath,
  [fileURLToPath(new URL("./stub-dev-server.mjs", import.meta.url)), mode],
  {
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
  },
);
stopDevServerOnSignal(server);
process.stdout.write(`group ${server.pid}\n`);

function stopServer(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    killChecked(-child.pid, "SIGTERM");
  } catch {
    try {
      killChecked(child.pid, "SIGTERM");
    } catch {
      // ESRCH: the server is gone.
    }
  }
}

// The stub writes its port on one line. Only a complete line is read.
const port = await new Promise((done, fail) => {
  const onData = readLines((line) => {
    server.stdout.off("data", onData);
    const value = wholeNumber(line, 1, 65_535);
    if (value === null) fail(new Error(`The stub wrote no port: ${JSON.stringify(line)}`));
    else done(value);
  });
  server.stdout.on("data", onData);
});
process.stdout.write(`ready ${port} ${server.pid}\n`);

try {
  if (mode === "leader-exits") {
    await new Promise((done) => server.once("exit", done));
    process.stdout.write("leader gone\n");
  }
  if (mode === "wait" || mode === "wait-ignore-term" || mode === "leader-exits") {
    await new Promise(() => setInterval(() => {}, 1000));
  }
  if (mode === "fail") process.exitCode = 4;
} finally {
  stopServer(server);
  // A second stop does no harm.
  stopServer(server);
}

await new Promise((done) => server.once("exit", done));
// The helper removes its handlers when the whole group has stopped. It checks
// every 100 ms, so this waits up to 2 s.
for (let attempt = 0; attempt < 100 && process.listenerCount("SIGTERM") > 0; attempt += 1) {
  await new Promise((wait) => setTimeout(wait, 20));
}
process.stdout.write(
  `handlers ${process.listenerCount("SIGINT")} ${process.listenerCount("SIGTERM")}\n`,
);
