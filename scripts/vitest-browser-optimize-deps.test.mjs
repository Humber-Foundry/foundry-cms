import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { optimizeDeps, resolveConfig } from "vite";
import { afterEach, describe, expect, it } from "vitest";

import browserConfig from "../vitest.browser.config.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

// The browser tests import these Vitest packages. Vitest excludes them from
// dependency optimization, so the scan below excludes them too. Vitest
// excludes more of its own packages. If a browser test imports one of those,
// add it here. The browser test setup imports `@vitest/runner` through
// apps/reference-site/src/test-support/wait-for.ts (#509).
const vitestPackagesImportedByBrowserTests = [
  "vitest",
  "vitest/browser",
  "@vitest/runner",
];

let cacheDir;

afterEach(() => {
  if (cacheDir) {
    rmSync(cacheDir, { recursive: true, force: true });
    cacheDir = undefined;
  }
});

// The comment on optimizeDeps in vitest.browser.config.ts tells why every
// package must be listed (#337).
describe("vitest.browser.config.ts optimizeDeps.include", () => {
  it(
    "lists every package that the browser tests import",
    async () => {
      cacheDir = mkdtempSync(join(tmpdir(), "foundry-optimize-deps-"));

      // Use the real browser config. Replace only optimizeDeps, so that the
      // scan reports every imported package, listed or not.
      const config = await resolveConfig(
        {
          ...browserConfig,
          configFile: false,
          root: repositoryRoot,
          cacheDir,
          logLevel: "error",
          optimizeDeps: {
            // Vitest gives the browser test files to the scanner as entries.
            entries: browserConfig.test.include,
            include: [],
            exclude: vitestPackagesImportedByBrowserTests,
          },
        },
        "serve",
      );

      // Vite marks this function as deprecated, but it runs the same scan
      // that Vite runs when the browser tests start.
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
