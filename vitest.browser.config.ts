import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { dragByMouse } from "./apps/reference-site/src/test-support/browser-drag-command";
import { serverDashboardMoment } from "./apps/reference-site/src/test-support/server-time-command";

export default defineConfig({
  // List every package that a browser test imports, directly or through the
  // components it mounts. Vite keys its dependency cache on this config and
  // the lockfile, not on the test files. If a package is missing here, an old
  // cache can be used, Vite finds the package during the run and reloads the
  // test page, and React tests fail with "Invalid hook call" (#337).
  // scripts/vitest-browser-optimize-deps.test.mjs fails when a package is
  // missing.
  optimizeDeps: {
    include: [
      "@puckeditor/core",
      "@tiptap/extension-image",
      "@tiptap/react",
      "@tiptap/starter-kit",
      "next/navigation",
      "react",
      "react-dom",
      "react-dom/client",
      "react-dom/server",
      "react/jsx-dev-runtime",
      // A public route test (#398) imports a route whose installed site
      // module starts with `import "server-only"`. The test replaces that
      // module, but the scan still finds the package.
      "server-only",
    ],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/reference-site", import.meta.url)),
    },
  },
  oxc: {
    jsx: {
      runtime: "automatic",
    },
  },
  test: {
    include: ["**/*.browser.test.tsx"],
    // Each browser test starts and ends with empty IndexedDB and local
    // storage (#266).
    setupFiles: ["./apps/reference-site/src/test-support/browser-test-setup.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      commands: { dragByMouse, serverDashboardMoment },
    },
  },
});
