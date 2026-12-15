import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  bundleHoldsServerOnlyText,
  cloudflareContextImporters,
  forbiddenWorkerModuleChains,
  reachableOwnWorkerModules,
  serverOnlyThrowText,
} from "./worker-bundle-boundary.mjs";

function metafile(inputs) {
  return {
    inputs: Object.fromEntries(
      Object.entries(inputs).map(([path, imports]) => [
        path,
        {
          imports: imports.map((entry) =>
            typeof entry === "string" ? { path: entry } : entry,
          ),
        },
      ]),
    ),
  };
}

describe("the custom Worker bundle boundary (#387)", () => {
  it("names server-only when the entry reaches it through a dynamic import", () => {
    const meta = metafile({
      "custom-worker.ts": ["src/mcp-production-runtime.ts"],
      "src/mcp-production-runtime.ts": [
        { path: "src/content-revision-runtime.ts", kind: "dynamic-import" },
      ],
      "src/content-revision-runtime.ts": [
        "../../node_modules/server-only/index.js",
      ],
      "../../node_modules/server-only/index.js": [],
    });

    expect(forbiddenWorkerModuleChains(meta)).toEqual([
      [
        "custom-worker.ts",
        "src/mcp-production-runtime.ts",
        "src/content-revision-runtime.ts",
        "../../node_modules/server-only/index.js",
      ],
    ]);
  });

  it("names the server-only Site Definition module", () => {
    const meta = metafile({
      "custom-worker.ts": ["foundry/site-definition.server.ts"],
      "foundry/site-definition.server.ts": [],
    });

    expect(forbiddenWorkerModuleChains(meta)).toEqual([
      ["custom-worker.ts", "foundry/site-definition.server.ts"],
    ]);
  });

  it("does not walk into OpenNext's generated output", () => {
    const meta = metafile({
      "custom-worker.ts": [".open-next/worker.js", "src/public.ts"],
      ".open-next/worker.js": ["../../node_modules/server-only/index.js"],
      "src/public.ts": [],
      "../../node_modules/server-only/index.js": [],
    });

    expect(forbiddenWorkerModuleChains(meta)).toEqual([]);
    expect(reachableOwnWorkerModules(meta)).toEqual([
      "custom-worker.ts",
      "src/public.ts",
    ]);
  });

  it("names the Worker's own modules that import getCloudflareContext's package", () => {
    const meta = metafile({
      "custom-worker.ts": ["src/newsletter.ts", ".open-next/worker.js"],
      "src/newsletter.ts": [
        "../../node_modules/@opennextjs/cloudflare/dist/api/index.js",
      ],
      ".open-next/worker.js": [
        "../../node_modules/@opennextjs/cloudflare/dist/api/index.js",
      ],
      "../../node_modules/@opennextjs/cloudflare/dist/api/index.js": [],
    });

    expect(cloudflareContextImporters(meta)).toEqual(["src/newsletter.ts"]);
  });

  it("names server-only and the Site Definition module when esbuild leaves them external", () => {
    const meta = metafile({
      "custom-worker.ts": ["src/mcp-production-runtime.ts"],
      "src/mcp-production-runtime.ts": [
        { path: "server-only", kind: "import-statement", external: true },
        {
          path: "../foundry/site-definition.server",
          kind: "dynamic-import",
          external: true,
        },
        { path: "node:crypto", kind: "import-statement", external: true },
      ],
    });

    expect(forbiddenWorkerModuleChains(meta)).toEqual([
      [
        "custom-worker.ts",
        "src/mcp-production-runtime.ts",
        "../foundry/site-definition.server",
      ],
      ["custom-worker.ts", "src/mcp-production-runtime.ts", "server-only"],
    ]);
  });

  it("names an own module that imports getCloudflareContext's package as an external", () => {
    const meta = metafile({
      "custom-worker.ts": ["src/content-ids.ts"],
      "src/content-ids.ts": [
        {
          path: "@opennextjs/cloudflare",
          kind: "import-statement",
          external: true,
        },
      ],
    });

    expect(cloudflareContextImporters(meta)).toEqual(["src/content-ids.ts"]);
  });

  it("looks for the exact message the real server-only package throws", () => {
    let thrown;
    try {
      createRequire(import.meta.url)("server-only");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message.startsWith(serverOnlyThrowText)).toBe(true);
  });

  it("finds server-only in a bundle where esbuild joined its message", () => {
    const bundle =
      'throw new Error("This module cannot be imported from a Client Component module. It should only be used from a Server Component.");';

    expect(bundleHoldsServerOnlyText(bundle)).toBe(true);
  });

  it("finds server-only in a bundle that keeps its message in two parts", () => {
    const bundle = [
      "throw new Error(",
      '  "This module cannot be imported from a Client Component module. " +',
      '    "It should only be used from a Server Component."',
      ");",
    ].join("\n");

    expect(bundleHoldsServerOnlyText(bundle)).toBe(true);
  });

  it("does not find server-only in the MCP failure report's own source", () => {
    const source = readFileSync(
      new URL("../../packages/application/src/mcp-read.ts", import.meta.url),
      "utf8",
    );

    expect(source).toContain("server_only_module_reached");
    expect(bundleHoldsServerOnlyText(source)).toBe(false);
  });

  it("refuses a metafile without the Worker entry", () => {
    expect(() =>
      forbiddenWorkerModuleChains(metafile({ "other.ts": [] })),
    ).toThrow("worker_bundle_entry_not_in_metafile");
  });
});
