import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { dragByMouse } from "./apps/reference-site/src/test-support/browser-drag-command";

export default defineConfig({
  optimizeDeps: {
    include: [
      "@puckeditor/core",
      "react",
      "react-dom",
      "react/jsx-dev-runtime",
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
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      commands: { dragByMouse },
    },
  },
});
