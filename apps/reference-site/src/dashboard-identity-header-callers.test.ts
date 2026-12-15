import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

/**
 * Only code that runs under `/dash` may load a person from the verified
 * dashboard identity header (#413).
 *
 * The Worker adds that header only for `/dash` and `/dash/*`, and removes it
 * from every other request (`dashboard-identity-availability.ts`). So
 * `loadHumanAccessRequestContext`, which reads only that header outside
 * development, always fails for an `/api/*` route. An API route must load the
 * person with `loadHumanIdentityRequestContext`, which checks the Cloudflare
 * Access assertion itself.
 *
 * This test follows every import from each entry point that does not run
 * under `/dash`: each route, page and layout file below `app/` outside
 * `app/dash`, and the custom Worker. It fails when any module it reaches,
 * other than the module that defines the loader, names the loader.
 */

const siteRoot = resolve(import.meta.dirname, "..");
const headerLoader = "loadHumanAccessRequestContext";
const definingModule = "src/human-access-runtime.ts";
const entryPointName =
  /^(route\.ts|page\.tsx|page\.ts|layout\.tsx|global-not-found\.tsx)$/u;

function listEntryPoints(root: string, directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      if (relative(root, path) === "app/dash") continue;
      found.push(...listEntryPoints(root, path));
    } else if (entryPointName.test(name)) {
      found.push(path);
    }
  }
  return found;
}

function resolveLocalImport(
  root: string,
  fromFile: string,
  specifier: string,
) {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = join(root, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    // A package. Packages cannot import this application's modules.
    return null;
  }
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (
      /\.tsx?$/u.test(candidate) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      return candidate;
    }
  }
  // A built file such as `.open-next/worker.js`, or a style sheet. Neither is
  // source that can call the loader.
  return null;
}

const importSpecifier =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu;

function modulesReachableFrom(root: string, entryPoints: string[]) {
  /** Each reached module, with the module that first imported it. */
  const reachedFrom = new Map<string, string | null>();
  const queue = entryPoints.map((path) => {
    reachedFrom.set(path, null);
    return path;
  });
  while (queue.length > 0) {
    const file = queue.shift()!;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(importSpecifier)) {
      const target = resolveLocalImport(root, file, match[1]!);
      if (target === null || reachedFrom.has(target)) continue;
      reachedFrom.set(target, file);
      queue.push(target);
    }
  }
  return reachedFrom;
}

function importChain(
  root: string,
  reachedFrom: Map<string, string | null>,
  file: string,
): string {
  const chain = [relative(root, file)];
  let parent = reachedFrom.get(file) ?? null;
  while (parent !== null) {
    chain.unshift(relative(root, parent));
    parent = reachedFrom.get(parent) ?? null;
  }
  return chain.join(" -> ");
}

function headerLoaderUsersOutsideDash(root: string) {
  const entryPoints = [
    ...listEntryPoints(root, join(root, "app")),
    join(root, "custom-worker.ts"),
  ].filter((path) => existsSync(path));
  const reachedFrom = modulesReachableFrom(root, entryPoints);
  return [...reachedFrom.keys()]
    .filter((file) => relative(root, file) !== definingModule)
    .filter((file) =>
      new RegExp(`\\b${headerLoader}\\b`, "u").test(
        readFileSync(file, "utf8"),
      ),
    )
    .map((file) => importChain(root, reachedFrom, file))
    .sort();
}

describe("the verified dashboard identity header", () => {
  it("is read only by code that runs under /dash", () => {
    expect(headerLoaderUsersOutsideDash(siteRoot)).toEqual([]);
  });

  it("follows imports from every API route, so the check cannot pass by reaching nothing", () => {
    const entryPoints = listEntryPoints(siteRoot, join(siteRoot, "app")).map((path) =>
      relative(siteRoot, path),
    );
    expect(entryPoints).toContain("app/api/foundry-cms/campaigns/route.ts");
    expect(entryPoints).toContain("app/api/foundry-cms/subscribers/route.ts");
    expect(entryPoints).not.toContain("app/dash/campaigns/page.tsx");
    const reached = [
      ...modulesReachableFrom(siteRoot, [
        join(siteRoot, "app/api/foundry-cms/revisions/route.ts"),
      ]).keys(),
    ].map((path) => relative(siteRoot, path));
    expect(reached).toContain(definingModule);
  });

  describe("in a small fixture site", () => {
    const fixtureRoots: string[] = [];
    afterEach(() => {
      for (const root of fixtureRoots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
      }
    });

    /** A site with the given files, and the module that defines the loader. */
    function fixtureSite(files: Readonly<Record<string, string>>) {
      const root = mkdtempSync(join(tmpdir(), "foundry-413-guard-"));
      fixtureRoots.push(root);
      const all: Record<string, string> = {
        [definingModule]: `export async function ${headerLoader}() {}\n`,
        "src/dashboard-request-contexts.ts":
          `import { ${headerLoader} } from "./human-access-runtime";\n` +
          `export const load = () => ${headerLoader}();\n`,
        "app/dash/campaigns/page.tsx":
          'import { load } from "@/src/dashboard-request-contexts";\n' +
          "export default load;\n",
        ...files,
      };
      for (const [path, source] of Object.entries(all)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), source);
      }
      return root;
    }

    it("passes when only a /dash page reaches the loader", () => {
      const root = fixtureSite({
        "app/api/thing/route.ts":
          'import "../../../src/human-access-runtime";\n' +
          "export const GET = () => null;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([]);
    });

    it("fails on a namespace import of the runtime", () => {
      const root = fixtureSite({
        "src/thing-runtime.ts":
          'import * as H from "./human-access-runtime";\n' +
          `export const load = () => H.${headerLoader}();\n`,
        "app/api/thing/route.ts":
          'import { load } from "../../../src/thing-runtime";\n' +
          "export const GET = load;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        "app/api/thing/route.ts -> src/thing-runtime.ts",
      ]);
    });

    it("fails on an aliased import of the loader", () => {
      const root = fixtureSite({
        "src/thing-runtime.ts":
          `import { ${headerLoader} as loadPerson } from "@/src/human-access-runtime";\n` +
          "export const load = () => loadPerson();\n",
        "app/api/thing/route.ts":
          'export const GET = async () => (await import("@/src/thing-runtime")).load();\n',
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        "app/api/thing/route.ts -> src/thing-runtime.ts",
      ]);
    });

    it("fails when an API route imports the /dash request contexts", () => {
      const root = fixtureSite({
        "app/api/thing/route.ts":
          'import { load } from "../../../src/dashboard-request-contexts";\n' +
          "export const GET = load;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        "app/api/thing/route.ts -> src/dashboard-request-contexts.ts",
      ]);
    });
  });
});
