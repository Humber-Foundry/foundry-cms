import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

const scriptsDirectory = fileURLToPath(new URL(".", import.meta.url));

// A browser script starts the dev server with
// spawn("npm", ["run", "dev", "--workspace", "@humber-foundry/reference-site", ...]).
const devServerSpawn =
  /\[\s*"run",\s*"dev",\s*"--workspace",\s*"@humber-foundry\/reference-site"/;
const cacheOffSetting = /FOUNDRY_BROWSER_TEST_DEV_CACHE:\s*"off"/;

function scriptsThatStartTheDevServer() {
  return readdirSync(scriptsDirectory, { recursive: true })
    .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    .filter((name) =>
      devServerSpawn.test(readFileSync(join(scriptsDirectory, name), "utf8")),
    )
    .sort();
}

// A dev server that starts on a saved Turbopack dev cache can hang at
// "Compiling /" (#404). Each browser script turns the cache off for its own
// dev server, so a script run alone is covered too.
describe("browser scripts that start the dev server", () => {
  it("each set FOUNDRY_BROWSER_TEST_DEV_CACHE=off", () => {
    const scripts = scriptsThatStartTheDevServer();
    // The scan must find the known scripts, or it proves nothing.
    expect(scripts.length).toBeGreaterThanOrEqual(15);

    const missing = scripts.filter(
      (name) =>
        !cacheOffSetting.test(readFileSync(join(scriptsDirectory, name), "utf8")),
    );
    expect(missing).toEqual([]);
  });
});

describe("apps/reference-site/next.config.ts turbopackFileSystemCacheForDev", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadConfig() {
    vi.resetModules();
    const module = await import("../apps/reference-site/next.config.ts");
    return module.default;
  }

  it("keeps the Next default (on) when the variable is not set", async () => {
    vi.stubEnv("FOUNDRY_BROWSER_TEST_DEV_CACHE", undefined);
    const config = await loadConfig();
    expect(config.experimental?.turbopackFileSystemCacheForDev).toBe(true);
  });

  it("is off when FOUNDRY_BROWSER_TEST_DEV_CACHE=off", async () => {
    vi.stubEnv("FOUNDRY_BROWSER_TEST_DEV_CACHE", "off");
    const config = await loadConfig();
    expect(config.experimental?.turbopackFileSystemCacheForDev).toBe(false);
  });
});
