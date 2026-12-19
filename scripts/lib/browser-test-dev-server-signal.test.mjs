import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

// A browser test script stopped by a signal must not leave its dev server
// running (#483). These tests start a stand-in script with a stub dev server.
// They send the signal to the script's PID only, never to its process group,
// so only the script's own handler can stop the server.
const fixture = fileURLToPath(
  new URL("./fixtures/browser-script-with-stub-server.mjs", import.meta.url),
);

// Process groups and scripts this file started, so a failed test leaves
// nothing running. A group that a probe saw gone leaves its set at once: its ID
// can be given to a new group, and the clean-up must not signal that group. A
// script leaves its set when it exits.
const startedGroups = new Set();
const startedScripts = new Set();

afterEach(() => {
  for (const group of startedGroups) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // ESRCH: the group is gone.
    }
  }
  startedGroups.clear();
  for (const script of startedScripts) script.kill("SIGKILL");
  startedScripts.clear();
});

const outputs = new WeakMap();

function scriptOutput(script) {
  return outputs.get(script)();
}

function startScript(mode) {
  const script = spawn(process.execPath, [fixture, mode], { stdio: ["ignore", "pipe", "pipe"] });
  startedScripts.add(script);
  script.once("exit", () => startedScripts.delete(script));
  let output = "";
  outputs.set(script, () => output);
  script.stdout.on("data", (chunk) => {
    output += chunk;
  });
  script.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise((done) => {
    script.on("exit", (code, signal) => done({ code, signal, output }));
  });
  // Tracks the group once only, from the line that the script writes before
  // the stub listens. Later output must not track it again after a probe saw
  // it gone.
  const trackGroup = () => {
    const match = /^group (\d+)$/m.exec(output);
    if (match) {
      script.stdout.off("data", trackGroup);
      startedGroups.add(Number(match[1]));
    }
  };
  script.stdout.on("data", trackGroup);
  const ready = new Promise((done, fail) => {
    const readWhenReady = () => {
      const match = /^ready (\d+) (\d+)$/m.exec(output);
      if (match) {
        script.stdout.off("data", readWhenReady);
        done({ port: Number(match[1]), group: Number(match[2]) });
      }
    };
    script.stdout.on("data", readWhenReady);
    exited.then(() => fail(new Error(`The script stopped before it was ready:\n${output}`)));
  });
  return { script, ready, exited };
}

function groupIsRunning(group) {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") {
      startedGroups.delete(group);
      return false;
    }
    throw error;
  }
}

// Whether the one process with this PID runs. The group leader is a child of
// the script, so the script removes it from the process table when it exits.
function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function processStops(pid) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!processIsRunning(pid)) return true;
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

describe("a browser test script with a dev server from the helper", () => {
  it.each([
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ])(
    "on %s to its PID only, stops the dev server's process group and exits %i",
    async (signal, exitCode) => {
      const { script, ready, exited } = startScript("wait");
      const { port, group } = await ready;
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
      const { script, ready, exited } = startScript("wait-ignore-term");
      const { port, group } = await ready;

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
    const { script, ready, exited } = startScript("leader-exits");
    const { port, group } = await ready;
    await new Promise((done) => {
      const check = () =>
        /^leader gone$/m.test(scriptOutput(script)) ? done() : setTimeout(check, 20);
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
    const { ready, exited } = startScript("pass");
    const { port, group } = await ready;

    const result = await exited;

    expect(result, result.output).toMatchObject({ code: 0, signal: null });
    expect(result.output).toContain("handlers 0 0");
    expect(await groupStops(group)).toBe(true);
    expect(await portIsFree(port)).toBe(true);
  });

  it("keeps the script's own exit code on a failure, and stops the server", async () => {
    const { ready, exited } = startScript("fail");
    const { port, group } = await ready;

    const result = await exited;

    expect(result, result.output).toMatchObject({ code: 4, signal: null });
    expect(await groupStops(group)).toBe(true);
    expect(await portIsFree(port)).toBe(true);
  });

  it("forgets a group for the clean-up once a probe saw it gone, and later output does not track it again", async () => {
    const { script, ready, exited } = startScript("pass");
    const { group } = await ready;
    await exited;

    expect(await groupStops(group)).toBe(true);
    expect(startedGroups.has(group)).toBe(false);

    script.stdout.emit("data", Buffer.from("more output\n"));
    expect(startedGroups.has(group)).toBe(false);
  });
});
