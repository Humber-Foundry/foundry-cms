import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { optimizeDeps, resolveConfig } from "vite";
import { afterAll, describe, expect, it } from "vitest";

import browserConfig from "../vitest.browser.config.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

// Vitest excludes its own packages from dependency optimization. The scan
// below does the same, so that it reports only the packages the tests use.
const vitestOwnedPackages = ["vitest", "vitest/browser"];

const cacheDirectories = [];

afterAll(async () => {
  await Promise.all(
    cacheDirectories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

// Vite keys its dependency cache on the Vite config and the lockfile only.
// It does not look at the test files. A cache made before a browser test
// imported a new package is used again, Vite finds the package during the
// run, and it reloads the test page. After the reload the page can hold two
// copies of React, and tests fail with "Invalid hook call" (#337).
//
// When every package is in optimizeDeps.include, Vite optimizes it before the
// first test. Adding a package to that list also changes the cache key, so an
// old cache is not used again.
describe("vitest.browser.config.ts optimizeDeps.include", () => {
  it(
    "lists every package that the browser tests import",
    async () => {
      const cacheDir = await mkdtemp(join(tmpdir(), "foundry-optimize-deps-"));
      cacheDirectories.push(cacheDir);

      const config = await resolveConfig(
        {
          configFile: false,
          root: repositoryRoot,
          cacheDir,
          logLevel: "error",
          resolve: browserConfig.resolve,
          oxc: browserConfig.oxc,
          optimizeDeps: {
            // Vitest gives the browser test files to the scanner as entries.
            entries: browserConfig.test.include,
            include: [],
            exclude: vitestOwnedPackages,
          },
        },
        "serve",
      );

      const metadata = await optimizeDeps(config, true);
      const importedPackages = Object.keys(metadata.optimized).sort();
      const listedPackages = new Set(browserConfig.optimizeDeps.include);

      expect(importedPackages).toContain("react");
      expect(
        importedPackages.filter(
          (packageName) => !listedPackages.has(packageName),
        ),
      ).toEqual([]);
    },
    60_000,
  );
});
