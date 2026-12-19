/**
 * Tools for the #483 signal tests and their fixtures.
 *
 * killChecked() sends each signal to a raw PID or process group that was read
 * from a fixture's output: the stub's group, and the probes. It refuses every
 * target that could reach a process that the tests did not start: anything
 * that is not a safe integer with an absolute value above 1 (kill(-1) reaches
 * every process of the user), the runner's own PID, and the runner's own
 * process group. A signal to a child process that the caller spawned itself
 * uses that ChildProcess's own kill(), which sends nothing after Node has seen
 * the child exit, so a reused PID is never reached.
 *
 * readLines() gives out only complete lines, each ended by "\n". A PID read
 * from a part of a line can be wrong: "group 1" is the start of "group 12345".
 */
import { execFileSync } from "node:child_process";

// The process group of this process. Node has no API for it, so ps gives it.
export const runnerGroup = Number(
  execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim(),
);
if (!Number.isSafeInteger(runnerGroup) || runnerGroup <= 1) {
  throw new Error(`Cannot read the runner's process group: ${runnerGroup}`);
}

/**
 * Sends `signal` to `target`: a PID, or a process group as a negative number.
 * Throws an error with code "REFUSED", and sends nothing, for a target that
 * could reach a process the tests did not start.
 */
export function killChecked(target, signal, kill = process.kill) {
  const size = Math.abs(target);
  if (!Number.isSafeInteger(target) || size <= 1 || size === process.pid || size === runnerGroup) {
    throw Object.assign(new Error(`killChecked refused the target ${target}`), {
      code: "REFUSED",
    });
  }
  return kill(target, signal);
}

/** Returns a "data" listener that calls onLine once for each complete line. */
export function readLines(onLine) {
  let rest = "";
  return (chunk) => {
    rest += chunk;
    let end = rest.indexOf("\n");
    while (end !== -1) {
      const line = rest.slice(0, end);
      rest = rest.slice(end + 1);
      onLine(line);
      end = rest.indexOf("\n");
    }
  };
}

/**
 * Resolves with the port on the first complete line of `stream`. Fails if that
 * line is not a port from 1 to 65535.
 */
export function readPortLine(stream) {
  return new Promise((done, fail) => {
    const onData = readLines((line) => {
      stream.off("data", onData);
      const value = wholeNumber(line, 1, 65_535);
      if (value === null) fail(new Error(`The stub wrote no port: ${JSON.stringify(line)}`));
      else done(value);
    });
    stream.on("data", onData);
  });
}

/** The number in `text` if it is a whole decimal number from min to max, or null. */
export function wholeNumber(text, min, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
