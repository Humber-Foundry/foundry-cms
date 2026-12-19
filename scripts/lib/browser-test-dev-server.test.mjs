import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn(() => ({ pid: 1 })) }));
vi.mock("node:child_process", () => ({ spawn: spawnMock }));

const { startBrowserTestDevServer } = await import("./browser-test-dev-server.mjs");

const repositoryRoot = resolve(import.meta.dirname, "..", "..");

describe("startBrowserTestDevServer", () => {
  beforeEach(() => {
    spawnMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts npm run dev for the reference site with the scripts' spawn options", () => {
    const server = startBrowserTestDevServer(
      ["--hostname", "127.0.0.1", "--port", "4123"],
      { FOUNDRY_PRIVATE_PREVIEW_ORIGIN: "http://127.0.0.1:4123", NEXT_TELEMETRY_DISABLED: "1" },
    );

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
