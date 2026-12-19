/**
 * A stand-in for a browser test script in the #483 signal tests. It starts
 * the stub dev server the way `startBrowserTestDevServer` starts `npm run dev`:
 * detached, in its own process group, and given to `stopDevServerOnSignal`.
 * Like the browser scripts, it stops the server in a `finally` block.
 *
 * It writes "ready <port> <process group>" when the stub listens.
 *
 * The first argument is the mode:
 * - "wait": waits until a signal stops it.
 * - "pass": stops the server, writes "handlers <SIGINT> <SIGTERM>" with the
 *   number of each signal handler after the server stopped, and exits 0.
 * - "fail": fails with exit code 4 after the server stops.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { stopDevServerOnSignal } from "../browser-test-dev-server.mjs";

const mode = process.argv[2];

const server = spawn(
  process.execPath,
  [fileURLToPath(new URL("./stub-dev-server.mjs", import.meta.url))],
  {
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
  },
);
stopDevServerOnSignal(server);

function stopServer(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

const port = await new Promise((done) => {
  server.stdout.once("data", (chunk) => done(String(chunk).trim()));
});
process.stdout.write(`ready ${port} ${server.pid}\n`);

try {
  if (mode === "wait") await new Promise(() => setInterval(() => {}, 1000));
  if (mode === "fail") process.exitCode = 4;
} finally {
  stopServer(server);
  // A second stop does no harm.
  stopServer(server);
}

await new Promise((done) => server.once("exit", done));
process.stdout.write(
  `handlers ${process.listenerCount("SIGINT")} ${process.listenerCount("SIGTERM")}\n`,
);
