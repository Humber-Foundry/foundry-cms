import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  killChecked,
  readLines,
  readPortLine,
  runnerGroup,
  wholeNumber,
} from "./fixtures/test-process-tools.mjs";

// A browser test script stopped by a signal must not leave its dev server
// running (#483). These tests start a stand-in script with a stub dev server.
// They send the signal to the script's PID only, never to its process group,
// so only the script's own handler can stop the server.
const fixture = fileURLToPath(
  new URL("./fixtures/browser-script-with-stub-server.mjs", import.meta.url),
);

// Each test waits this long at most for the script's "group" line. It is well
// inside Vitest's 5 s limit, so the test fails with its own error first.
const groupLineLimitMs = 2_000;

/**
 * Tracks the scripts that tests start and their stub process groups, so that a
 * failed test leaves nothing running. A signal to a stub group, and each
 * probe, goes through killChecked() with the given kill function. A signal to
 * a script uses the script's own kill(), which sends nothing after Node has
 * seen the script exit.
 *
 * - A group is read only from a complete "group <pgid>" line, once.
 * - A group that a probe saw gone leaves the set at once: its ID can be given
 *   to a new group, and the clean-up must not signal that group.
 * - The clean-up closes each script's record. A "group" line read after that
 *   is not tracked: its group is stopped at once.
 */
function createTracker(kill) {
  const groups = new Set();
  const records = new Set();

  function send(target, signal) {
    return killChecked(target, signal, kill);
  }

  function stopGroup(group) {
    groups.delete(group);
    try {
      send(-group, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") console.error(error);
    }
  }

  function groupIsRunning(group) {
    try {
      send(-group, 0);
      return true;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      groups.delete(group);
      return false;
    }
  }

  function processIsRunning(pid) {
    try {
      send(pid, 0);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  }

  function track(script) {
    const record = { closed: false, script };
    records.add(record);
    let output = "";
    let group = null;
    let startedDone;
    let startedFail;
    let readyDone;
    let readyFail;
    const started = new Promise((done, fail) => {
      startedDone = done;
      startedFail = fail;
    });
    const ready = new Promise((done, fail) => {
      readyDone = done;
      readyFail = fail;
    });
    // A test that does not wait for one of these must not fail on it.
    started.catch(() => {});
    ready.catch(() => {});

    const onLine = (line) => {
      if (line.startsWith("group ") && group === null) {
        const value = wholeNumber(line.slice("group ".length), 2);
        if (value === null) {
          startedFail(new Error(`The script wrote a bad group line: ${JSON.stringify(line)}`));
          return;
        }
        group = value;
        if (record.closed) {
          stopGroup(value);
          return;
        }
        groups.add(value);
        startedDone(value);
      }
      const match = /^ready (\d+) (\d+)$/.exec(line);
      if (match) {
        const port = wholeNumber(match[1], 1, 65_535);
        const readyGroup = wholeNumber(match[2], 2);
        if (port === null || readyGroup === null || readyGroup !== group) {
          readyFail(new Error(`The script wrote a bad ready line: ${JSON.stringify(line)}`));
        } else {
          readyDone({ port, group: readyGroup });
        }
      }
    };
    script.stdout.on("data", (chunk) => {
      output += chunk;
    });
    script.stderr.on("data", (chunk) => {
      output += chunk;
    });
    script.stdout.on("data", readLines(onLine));
    const exited = new Promise((done) => {
      script.on("exit", (code, signal) => done({ code, signal, output }));
    });
    exited.then(() => {
      const error = new Error(`The script stopped before it was ready:\n${output}`);
      startedFail(error);
      readyFail(error);
    });

    // Resolves with the group, or fails the test on its own assert when the
    // "group" line does not come in time.
    async function startedInTime() {
      let timer;
      const late = new Promise((_, fail) => {
        timer = setTimeout(
          () => fail(new Error(`no group line within ${groupLineLimitMs} ms`)),
          groupLineLimitMs,
        );
      });
      try {
        return await Promise.race([started, late]);
      } finally {
        clearTimeout(timer);
      }
    }

    return { script, startedInTime, ready, exited, output: () => output };
  }

  function cleanUp() {
    for (const group of [...groups]) stopGroup(group);
    for (const record of records) {
      record.closed = true;
      record.script.kill("SIGKILL");
    }
    records.clear();
  }

  return { groups, track, cleanUp, groupIsRunning, processIsRunning };
}

const tracker = createTracker(process.kill);

afterEach(() => {
  tracker.cleanUp();
});

function startScript(mode) {
  const script = spawn(process.execPath, [fixture, mode], { stdio: ["ignore", "pipe", "pipe"] });
  return tracker.track(script);
}

// Starts the script and waits for its "group" line before anything else, so a
// failed test still has its group tracked.
async function startScriptAndGroup(mode) {
  const started = startScript(mode);
  const group = await started.startedInTime();
  return { ...started, group };
}

const groupIsRunning = (group) => tracker.groupIsRunning(group);

// Whether the one process with this PID runs. The group leader is a child of
// the script, so the script removes it from the process table when it exits.
async function processStops(pid) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!tracker.processIsRunning(pid)) return true;
    await new Promise((wait) => setTimeout(wait, 20));
  }
  return false;
}

// After a normal stop, the script does not wait for every process in the
// group to end. So these checks wait up to 2 s for the group to stop.
async function groupStops(group) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!groupIsRunning(group)) return true;
    await new Promise((wait) => setTimeout(wait, 20));
  }
  return false;
}

function portIsFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

// These cases use a fake script and a stub kill function that only records
// its calls. They start no process and send no signal.
describe("killChecked and the tracker, with a stub kill", () => {
  // Above the largest PID on macOS and Linux, so never a real process.
  const group = 2 ** 30;
  const fakePid = 2 ** 30 + 1;

  function stubKill() {
    const calls = [];
    const kill = (target, signal) => {
      calls.push([target, signal]);
      return true;
    };
    return { calls, kill };
  }

  // A fake ChildProcess. Like Node's, its kill() sends nothing once the exit
  // was seen. `sent` holds the signals that it sent.
  function fakeScript() {
    const script = new EventEmitter();
    script.stdout = new EventEmitter();
    script.stderr = new EventEmitter();
    script.pid = fakePid;
    script.exitCode = null;
    script.signalCode = null;
    script.sent = [];
    script.kill = (signal) => {
      if (script.exitCode !== null || script.signalCode !== null) return false;
      script.sent.push(signal);
      return true;
    };
    return script;
  }

  function refusal(action) {
    try {
      action();
    } catch (error) {
      return error.code;
    }
    return "sent";
  }

  it("refuses each target that could reach a process the tests did not start", () => {
    const { calls, kill } = stubKill();
    const targets = [
      1,
      0,
      -1,
      Number.NaN,
      1.5,
      -1.5,
      "12345",
      2 ** 53,
      process.pid,
      -process.pid,
      runnerGroup,
      -runnerGroup,
    ];

    for (const target of targets) {
      expect(
        refusal(() => killChecked(target, "SIGKILL", kill)),
        String(target),
      ).toBe("REFUSED");
    }
    const tracker = createTracker(kill);
    expect(refusal(() => tracker.groupIsRunning(1))).toBe("REFUSED");
    expect(refusal(() => tracker.processIsRunning(1))).toBe("REFUSED");
    expect(calls).toEqual([]);

    killChecked(-group, "SIGKILL", kill);
    killChecked(fakePid, 0, kill);
    expect(calls).toEqual([
      [-group, "SIGKILL"],
      [fakePid, 0],
    ]);
  });

  it("reads a group line split over two chunks as one complete line", async () => {
    const { calls, kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    const { startedInTime } = tracker.track(script);

    script.stdout.emit("data", Buffer.from("group 1"));
    expect([...tracker.groups]).toEqual([]);
    script.stdout.emit("data", Buffer.from(`${String(group).slice(1)}\n`));

    expect(await startedInTime()).toBe(group);
    expect([...tracker.groups]).toEqual([group]);
    tracker.cleanUp();
    expect(calls).toEqual([[-group, "SIGKILL"]]);
    expect(script.sent).toEqual(["SIGKILL"]);
  });

  it.each(["group 1\n", "group 0\n", "group 01x\n", "group -5\n", "group \n"])(
    "tracks no group and signals no group for the line %j",
    async (line) => {
      const { calls, kill } = stubKill();
      const tracker = createTracker(kill);
      const script = fakeScript();
      const { startedInTime } = tracker.track(script);

      script.stdout.emit("data", Buffer.from(line));

      await expect(startedInTime()).rejects.toThrow("bad group line");
      expect([...tracker.groups]).toEqual([]);
      tracker.cleanUp();
      expect(calls).toEqual([]);
      expect(script.sent).toEqual(["SIGKILL"]);
    },
  );

  it("reads a ready line only when it is complete", async () => {
    const { kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    const { ready } = tracker.track(script);
    let readyValue = null;
    ready.then((value) => {
      readyValue = value;
    });

    script.stdout.emit("data", Buffer.from(`group ${group}\nready 51234 1`));
    await new Promise((done) => setImmediate(done));
    expect(readyValue).toBe(null);

    script.stdout.emit("data", Buffer.from(`${String(group).slice(1)}\n`));
    expect(await ready).toEqual({ port: 51234, group });
    tracker.cleanUp();
  });

  it("stops a group at once, and does not track it, when its line comes after the clean-up", () => {
    const { calls, kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    tracker.track(script);

    tracker.cleanUp();
    expect(calls).toEqual([]);
    expect(script.sent).toEqual(["SIGKILL"]);
    script.stdout.emit("data", Buffer.from(`group ${group}\n`));

    expect(calls).toEqual([[-group, "SIGKILL"]]);
    expect([...tracker.groups]).toEqual([]);
  });

  it("fails when no group line comes within the time limit", async () => {
    vi.useFakeTimers();
    try {
      const { calls, kill } = stubKill();
      const tracker = createTracker(kill);
      const script = fakeScript();
      const { startedInTime } = tracker.track(script);

      const waiting = expect(startedInTime()).rejects.toThrow(
        `no group line within ${groupLineLimitMs} ms`,
      );
      await vi.advanceTimersByTimeAsync(groupLineLimitMs);
      await waiting;
      tracker.cleanUp();
      expect(calls).toEqual([]);
      expect(script.sent).toEqual(["SIGKILL"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends no signal to a script that has exited", () => {
    const { calls, kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    tracker.track(script);

    script.exitCode = 1;
    tracker.cleanUp();

    expect(script.sent).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("fails on a ready line whose group is not the group line's group", async () => {
    const { kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    const { ready } = tracker.track(script);

    script.stdout.emit("data", Buffer.from(`group ${group}\nready 51234 ${group + 2}\n`));

    await expect(ready).rejects.toThrow("bad ready line");
    tracker.cleanUp();
  });

  it.each([0, 65_536])("fails on a ready line with the port %i", async (port) => {
    const { kill } = stubKill();
    const tracker = createTracker(kill);
    const script = fakeScript();
    const { ready } = tracker.track(script);

    script.stdout.emit("data", Buffer.from(`group ${group}\nready ${port} ${group}\n`));

    await expect(ready).rejects.toThrow("bad ready line");
    tracker.cleanUp();
  });
});

describe("readPortLine, with a fake stream", () => {
  it("reads a port line split over two chunks as one complete line", async () => {
    const stream = new EventEmitter();
    const port = readPortLine(stream);

    stream.emit("data", Buffer.from("51"));
    stream.emit("data", Buffer.from("234\n"));

    expect(await port).toBe(51234);
  });

  it.each(["0\n", "65536\n", "51234x\n", "\n"])("fails on the port line %j", async (line) => {
    const stream = new EventEmitter();
    const port = readPortLine(stream);

    stream.emit("data", Buffer.from(line));

    await expect(port).rejects.toThrow("The stub wrote no port");
  });
});

describe("a browser test script with a dev server from the helper", () => {
  it.each([
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ])(
    "on %s to its PID only, stops the dev server's process group and exits %i",
    async (signal, exitCode) => {
      const { script, ready, exited, group } = await startScriptAndGroup("wait");
      const { port } = await ready;
      expect(groupIsRunning(group)).toBe(true);
      expect(await portIsFree(port)).toBe(false);

      script.kill(signal);
      const result = await exited;

      expect(result, result.output).toMatchObject({ code: exitCode, signal: null });
      expect(groupIsRunning(group)).toBe(false);
      expect(await portIsFree(port)).toBe(true);
    },
  );

  it.each([
    ["SIGTERM", "SIGTERM", 143],
    ["SIGINT", "SIGTERM", 130],
  ])(
    "on %s and then %s during the stop, kills the group at once and exits %i, the first signal's code",
    async (first, second, exitCode) => {
      const { script, ready, exited, group } = await startScriptAndGroup("wait-ignore-term");
      const { port } = await ready;

      script.kill(first);
      // The stop has started when the group leader is gone. Its child ignores
      // SIGTERM, so the group still runs and the stop waits.
      expect(await processStops(group)).toBe(true);
      expect(groupIsRunning(group)).toBe(true);
      expect(await portIsFree(port)).toBe(false);

      script.kill(second);
      const result = await exited;

      expect(result, result.output).toMatchObject({ code: exitCode, signal: null });
      expect(groupIsRunning(group)).toBe(false);
      expect(await portIsFree(port)).toBe(true);
    },
  );

  it("stops the group on SIGTERM when npm, the group leader, has exited and its child runs on", async () => {
    const { script, ready, exited, output, group } = await startScriptAndGroup("leader-exits");
    const { port } = await ready;
    await new Promise((done) => {
      const check = () => (/^leader gone$/m.test(output()) ? done() : setTimeout(check, 20));
      check();
    });
    expect(groupIsRunning(group)).toBe(true);
    expect(await portIsFree(port)).toBe(false);

    script.kill("SIGTERM");
    const result = await exited;

    expect(result, result.output).toMatchObject({ code: 143, signal: null });
    expect(groupIsRunning(group)).toBe(false);
    expect(await portIsFree(port)).toBe(true);
  });

  it("stops the server in its finally block on a pass, and then holds no signal handler", async () => {
    const { ready, exited, group } = await startScriptAndGroup("pass");
    const { port } = await ready;

    const result = await exited;

    expect(result, result.output).toMatchObject({ code: 0, signal: null });
    expect(result.output).toContain("handlers 0 0");
    expect(await groupStops(group)).toBe(true);
    expect(await portIsFree(port)).toBe(true);
  });

  it("keeps the script's own exit code on a failure, and stops the server", async () => {
    const { ready, exited, group } = await startScriptAndGroup("fail");
    const { port } = await ready;

    const result = await exited;

    expect(result, result.output).toMatchObject({ code: 4, signal: null });
    expect(await groupStops(group)).toBe(true);
    expect(await portIsFree(port)).toBe(true);
  });

  it("forgets a group for the clean-up once a probe saw it gone, and later output does not track it again", async () => {
    const { script, ready, exited, group } = await startScriptAndGroup("pass");
    await ready;
    await exited;

    expect(await groupStops(group)).toBe(true);
    expect(tracker.groups.has(group)).toBe(false);

    script.stdout.emit("data", Buffer.from(`more output\ngroup ${group}\n`));
    expect(tracker.groups.has(group)).toBe(false);
  });
});
