import { EventEmitter } from "node:events";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn(() => ({ pid: 1 })) }));
vi.mock("node:child_process", () => ({ spawn: spawnMock }));

const { startBrowserTestDevServer, stopDevServerOnSignal, useStopSystemForTests } =
  await import("./browser-test-dev-server.mjs");

const repositoryRoot = resolve(import.meta.dirname, "..", "..");

describe("startBrowserTestDevServer", () => {
  beforeEach(() => {
    spawnMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts npm run dev for the reference site with the scripts' spawn options", () => {
    const server = startBrowserTestDevServer(["--hostname", "127.0.0.1", "--port", "4123"], {
      FOUNDRY_PRIVATE_PREVIEW_ORIGIN: "http://127.0.0.1:4123",
      NEXT_TELEMETRY_DISABLED: "1",
    });

    expect(server).toEqual({ pid: 1 });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnMock.mock.calls[0];
    expect(command).toBe("npm");
    expect(args).toEqual([
      "run",
      "dev",
      "--workspace",
      "@humber-foundry/reference-site",
      "--",
      "--hostname",
      "127.0.0.1",
      "--port",
      "4123",
    ]);
    expect(options.cwd).toBe(repositoryRoot);
    expect(options.detached).toBe(true);
    expect(options.stdio).toEqual(["ignore", "pipe", "pipe"]);
    expect(Object.keys(options).sort()).toEqual(["cwd", "detached", "env", "stdio"]);
  });

  it("passes the parent environment and the caller's values through", () => {
    vi.stubEnv("FOUNDRY_TEST_PARENT_VALUE", "from-parent");
    vi.stubEnv("FOUNDRY_PRIVATE_PREVIEW_ORIGIN", "http://parent.example");

    startBrowserTestDevServer([], {
      FOUNDRY_PRIVATE_PREVIEW_ORIGIN: "http://127.0.0.1:4123",
      NEXT_TELEMETRY_DISABLED: "1",
    });

    const { env } = spawnMock.mock.calls[0][2];
    expect(env).toEqual({
      ...process.env,
      FOUNDRY_PRIVATE_PREVIEW_ORIGIN: "http://127.0.0.1:4123",
      NEXT_TELEMETRY_DISABLED: "1",
      FOUNDRY_BROWSER_TEST_DEV_CACHE: "off",
    });
    expect(env.FOUNDRY_TEST_PARENT_VALUE).toBe("from-parent");
  });

  it("turns the Turbopack dev cache off even when the caller or the parent sets it on", () => {
    vi.stubEnv("FOUNDRY_BROWSER_TEST_DEV_CACHE", "on");

    startBrowserTestDevServer([], { FOUNDRY_BROWSER_TEST_DEV_CACHE: "on" });

    expect(spawnMock.mock.calls[0][2].env.FOUNDRY_BROWSER_TEST_DEV_CACHE).toBe("off");
  });

  it("turns the cache off when the caller gives no values", () => {
    startBrowserTestDevServer(["--port", "4123"]);

    expect(spawnMock.mock.calls[0][2].env.FOUNDRY_BROWSER_TEST_DEV_CACHE).toBe("off");
  });
});

describe("stopDevServerOnSignal", () => {
  // A PID above the largest PID on macOS and Linux, so no process group has
  // it. The handlers are removed before each test ends, so no signal can
  // reach them.
  const unusedPid = 2 ** 30;
  const counts = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];

  function fakeServer(pid) {
    return Object.assign(new EventEmitter(), { pid });
  }

  it("holds one SIGINT and one SIGTERM handler while servers run, and none after they stop", () => {
    const [sigint, sigterm] = counts();
    const first = fakeServer(unusedPid);
    const second = fakeServer(unusedPid + 1);

    stopDevServerOnSignal(first);
    stopDevServerOnSignal(second);
    expect(counts()).toEqual([sigint + 1, sigterm + 1]);

    first.emit("exit", 0, null);
    expect(counts()).toEqual([sigint + 1, sigterm + 1]);
    second.emit("exit", 0, null);
    expect(counts()).toEqual([sigint, sigterm]);
  });

  it("adds no handler for a PID that is not a process group it may stop", () => {
    const before = counts();

    for (const pid of [undefined, 0, 1]) stopDevServerOnSignal(fakeServer(pid));

    expect(counts()).toEqual(before);
  });

  it("is used for each server that startBrowserTestDevServer starts", () => {
    const [sigint, sigterm] = counts();
    const server = fakeServer(unusedPid);
    spawnMock.mockReturnValueOnce(server);

    expect(startBrowserTestDevServer(["--port", "4123"])).toBe(server);
    expect(counts()).toEqual([sigint + 1, sigterm + 1]);

    server.emit("exit", 0, null);
    expect(counts()).toEqual([sigint, sigterm]);
  });
});

describe("the stop on SIGINT or SIGTERM", () => {
  // PIDs above the largest PID on macOS and Linux. The test system below
  // takes every kill() call, so no real signal is sent.
  const firstGroup = 2 ** 30;
  const secondGroup = 2 ** 30 + 1;
  let restore;

  beforeEach(() => {
    spawnMock.mockClear();
  });

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  function fakeServer(pid) {
    return Object.assign(new EventEmitter(), { pid });
  }

  function noSuchGroup() {
    return Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
  }

  // The test system: kill() calls `kill`, sleep() moves a fake clock, and
  // exit() gives its code to the returned promise.
  function useTestSystem(kill) {
    let clock = 0;
    let exitWith;
    const exited = new Promise((done) => {
      exitWith = done;
    });
    restore = useStopSystemForTests({
      kill,
      exit: (code) => exitWith(code),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    return exited;
  }

  // The helper's SIGTERM handler, called straight. No signal is sent.
  function helperHandler(before) {
    return process.listeners("SIGTERM").find((listener) => !before.includes(listener));
  }

  it("refuses to start a dev server once a stop has started, and spawns nothing", async () => {
    let groupRuns = true;
    const exited = useTestSystem(() => {
      if (!groupRuns) throw noSuchGroup();
    });
    const before = process.listeners("SIGTERM");
    spawnMock.mockReturnValueOnce(fakeServer(firstGroup));
    startBrowserTestDevServer(["--port", "4123"]);

    helperHandler(before)("SIGTERM");

    expect(() => startBrowserTestDevServer(["--port", "4124"])).toThrow(
      "Dev server start refused: the dev servers are stopping on SIGTERM.",
    );
    expect(spawnMock).toHaveBeenCalledTimes(1);
    groupRuns = false;
    expect(await exited).toBe(143);
  });

  it("refuses a server given straight to stopDevServerOnSignal during a stop, and signals it not", async () => {
    let groupRuns = true;
    const calls = [];
    const exited = useTestSystem((pid, signal) => {
      calls.push([pid, signal]);
      if (!groupRuns) throw noSuchGroup();
    });
    const before = process.listeners("SIGTERM");
    stopDevServerOnSignal(fakeServer(firstGroup));

    helperHandler(before)("SIGTERM");

    expect(() => stopDevServerOnSignal(fakeServer(secondGroup))).toThrow(
      "Dev server start refused: the dev servers are stopping on SIGTERM.",
    );
    groupRuns = false;
    expect(await exited).toBe(143);
    expect(calls.filter(([pid]) => pid === -secondGroup)).toEqual([]);
  });

  it("never probes or signals a group again after a probe found it gone", async () => {
    const calls = [];
    const exited = useTestSystem((pid, signal) => {
      calls.push([pid, signal]);
      // The first group stops after SIGTERM. The second group never stops.
      if (pid === -firstGroup && signal !== "SIGTERM") throw noSuchGroup();
    });
    const before = process.listeners("SIGTERM");
    stopDevServerOnSignal(fakeServer(firstGroup));
    stopDevServerOnSignal(fakeServer(secondGroup));

    helperHandler(before)("SIGTERM");

    expect(await exited).toBe(143);
    const firstGroupCalls = calls.filter(([pid]) => pid === -firstGroup);
    expect(firstGroupCalls).toEqual([
      [-firstGroup, "SIGTERM"],
      [-firstGroup, 0],
    ]);
    expect(calls).toContainEqual([-secondGroup, "SIGKILL"]);
  });
});
