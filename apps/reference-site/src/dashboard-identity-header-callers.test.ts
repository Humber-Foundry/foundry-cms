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
 * under `/dash`:
 *
 * - every module file below `app/` outside `app/dash` (routes, pages,
 *   layouts, not-found and error files, metadata routes, and any other file
 *   Next.js can load), except test files;
 * - the middleware, proxy and instrumentation files; and
 * - the custom Worker.
 *
 * It follows imports into the workspace packages (`packages/*`, `apps/*`)
 * through their `package.json` exports. It skips only packages installed
 * from the registry. It fails when any module it reaches, other than the
 * module that defines the loader, names the loader.
 */

const siteRoot = resolve(import.meta.dirname, "..");
const repositoryRoot = resolve(siteRoot, "../..");
const siteDirectory = "apps/reference-site";
const headerLoader = "loadHumanAccessRequestContext";
const definingModule = "src/human-access-runtime.ts";
const moduleFile = /\.(ts|tsx|js|jsx|mjs)$/u;
const testFile = /\.test\.(ts|tsx|js|jsx|mjs)$/u;
const frameworkEntryFile =
  /^(middleware|proxy|instrumentation|instrumentation-client)\.(ts|js|mjs)$/u;
/** Built output and installed packages. Neither is this repository's source. */
const notSource = /[/\\](node_modules|\.next[^/\\]*|\.open-next)[/\\]/u;

function listEntryPoints(root: string, directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      if (relative(root, path) === "app/dash") continue;
      found.push(...listEntryPoints(root, path));
    } else if (moduleFile.test(name) && !testFile.test(name)) {
      found.push(path);
    }
  }
  return found;
}

/** Each workspace package's name, with its folder and its exports. */
function workspacePackages(repository: string) {
  const packages = new Map<
    string,
    { directory: string; exports: Record<string, string> }
  >();
  for (const group of ["packages", "apps"]) {
    const groupDirectory = join(repository, group);
    if (!existsSync(groupDirectory)) continue;
    for (const name of readdirSync(groupDirectory)) {
      const manifestPath = join(groupDirectory, name, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        name?: string;
        main?: string;
        exports?: string | Record<string, unknown>;
      };
      if (typeof manifest.name !== "string") continue;
      const exports: Record<string, string> = {};
      if (typeof manifest.exports === "string") {
        exports["."] = manifest.exports;
      } else if (manifest.exports !== undefined) {
        for (const [subpath, target] of Object.entries(manifest.exports)) {
          if (typeof target === "string") exports[subpath] = target;
        }
      } else if (typeof manifest.main === "string") {
        exports["."] = manifest.main;
      }
      packages.set(manifest.name, {
        directory: join(groupDirectory, name),
        exports,
      });
    }
  }
  return packages;
}

const packagesByRepository = new Map<
  string,
  ReturnType<typeof workspacePackages>
>();

function workspacePackageModule(repository: string, specifier: string) {
  let packages = packagesByRepository.get(repository);
  if (packages === undefined) {
    packages = workspacePackages(repository);
    packagesByRepository.set(repository, packages);
  }
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0]!;
  const found = packages.get(name);
  if (found === undefined) return undefined;
  const subpath = `.${specifier.slice(name.length)}`;
  const target = found.exports[subpath];
  if (target === undefined) {
    // A workspace import the guard cannot follow must not pass unseen.
    throw new Error(`workspace_import_unresolved:${specifier}`);
  }
  return join(found.directory, target);
}
function resolveLocalImport(
  repository: string,
  fromFile: string,
  specifier: string,
) {
  const root = join(repository, siteDirectory);
  let base: string;
  if (specifier.startsWith("@/")) {
    base = join(root, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    const packageModule = workspacePackageModule(repository, specifier);
    // A package installed from the registry. It cannot import this
    // repository's modules.
    if (packageModule === undefined) return null;
    base = packageModule;
  }
  // TypeScript source may import `./x.js` for the file `./x.ts`.
  const withoutJs = base.replace(/\.(js|mjs)$/u, "");
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${withoutJs}.ts`,
    `${withoutJs}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (
      moduleFile.test(candidate) &&
      !notSource.test(candidate) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      return candidate;
    }
  }
  // Built output such as `.open-next/worker.js`, a style sheet, or a JSON
  // file. None is source that can call the loader.
  return null;
}

const importSpecifier =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu;

function modulesReachableFrom(repository: string, entryPoints: string[]) {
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
      const target = resolveLocalImport(repository, file, match[1]!);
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

function siteEntryPoints(repository: string) {
  const root = join(repository, siteDirectory);
  const frameworkEntries = [root, join(root, "src")]
    .filter((directory) => existsSync(directory))
    .flatMap((directory) =>
      readdirSync(directory)
        .filter((name) => frameworkEntryFile.test(name))
        .map((name) => join(directory, name)),
    );
  return [
    ...listEntryPoints(root, join(root, "app")),
    ...frameworkEntries,
    join(root, "custom-worker.ts"),
  ].filter((path) => existsSync(path));
}

function headerLoaderUsersOutsideDash(repository: string) {
  const root = join(repository, siteDirectory);
  const reachedFrom = modulesReachableFrom(
    repository,
    siteEntryPoints(repository),
  );
  return [...reachedFrom.keys()]
    .filter((file) => relative(root, file) !== definingModule)
    .filter((file) =>
      new RegExp(`\\b${headerLoader}\\b`, "u").test(
        readFileSync(file, "utf8"),
      ),
    )
    .map((file) => importChain(repository, reachedFrom, file))
    .sort();
}

describe("the verified dashboard identity header", () => {
  it("is read only by code that runs under /dash", () => {
    expect(headerLoaderUsersOutsideDash(repositoryRoot)).toEqual([]);
  });

  it("follows imports from every entry point outside /dash, so the check cannot pass by reaching nothing", () => {
    const entryPoints = siteEntryPoints(repositoryRoot).map((path) =>
      relative(siteRoot, path),
    );
    expect(entryPoints).toContain("app/api/foundry-cms/campaigns/route.ts");
    expect(entryPoints).toContain("app/api/foundry-cms/subscribers/route.ts");
    expect(entryPoints).toContain("app/newsletter/unsubscribe/route.ts");
    expect(entryPoints).toContain("app/global-not-found.tsx");
    expect(entryPoints).toContain("custom-worker.ts");
    expect(
      entryPoints.filter((path) => path.endsWith("/not-found.tsx")),
    ).not.toEqual([]);
    expect(entryPoints.filter((path) => path.startsWith("app/dash"))).toEqual(
      [],
    );
    expect(entryPoints.filter((path) => testFile.test(path))).toEqual([]);
    const reached = [
      ...modulesReachableFrom(repositoryRoot, [
        join(siteRoot, "app/api/foundry-cms/revisions/route.ts"),
      ]).keys(),
    ].map((path) => relative(repositoryRoot, path));
    expect(reached).toContain(`${siteDirectory}/${definingModule}`);
    // The workspace packages are followed too.
    expect(reached).toContain("packages/application/src/index.ts");
  });

  describe("in a small fixture site", () => {
    const fixtureRoots: string[] = [];
    afterEach(() => {
      for (const root of fixtureRoots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
      }
    });

    /**
     * A repository with the site at `apps/reference-site`. `files` are site
     * files; `repositoryFiles` are paths from the repository root.
     */
    function fixtureSite(
      files: Readonly<Record<string, string>>,
      repositoryFiles: Readonly<Record<string, string>> = {},
    ) {
      const root = mkdtempSync(join(tmpdir(), "foundry-413-guard-"));
      fixtureRoots.push(root);
      const site: Record<string, string> = {
        [definingModule]: `export async function ${headerLoader}() {}\n`,
        "src/dashboard-request-contexts.ts":
          `import { ${headerLoader} } from "./human-access-runtime";\n` +
          `export const load = () => ${headerLoader}();\n`,
        "app/dash/campaigns/page.tsx":
          'import { load } from "@/src/dashboard-request-contexts";\n' +
          "export default load;\n",
        ...files,
      };
      const all: Record<string, string> = { ...repositoryFiles };
      for (const [path, source] of Object.entries(site)) {
        all[`${siteDirectory}/${path}`] = source;
      }
      for (const [path, source] of Object.entries(all)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), source);
      }
      return root;
    }
    const at = (chain: string) =>
      chain
        .split(" -> ")
        .map((path) =>
          path.startsWith("packages/") ? path : `${siteDirectory}/${path}`,
        )
        .join(" -> ");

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
        at("app/api/thing/route.ts -> src/thing-runtime.ts"),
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
        at("app/api/thing/route.ts -> src/thing-runtime.ts"),
      ]);
    });

    it("fails when an API route imports the /dash request contexts", () => {
      const root = fixtureSite({
        "app/api/thing/route.ts":
          'import { load } from "../../../src/dashboard-request-contexts";\n' +
          "export const GET = load;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        at("app/api/thing/route.ts -> src/dashboard-request-contexts.ts"),
      ]);
    });

    it("fails when a not-found file outside /dash reaches the loader", () => {
      const root = fixtureSite({
        "app/%5F%5Ffoundry/not-found.tsx":
          'import { load } from "@/src/dashboard-request-contexts";\n' +
          "export default load;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        at(
          "app/%5F%5Ffoundry/not-found.tsx -> src/dashboard-request-contexts.ts",
        ),
      ]);
    });

    it("fails when the middleware reaches the loader", () => {
      const root = fixtureSite({
        "middleware.ts":
          'import { load } from "./src/dashboard-request-contexts";\n' +
          "export const middleware = load;\n",
      });
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        at("middleware.ts -> src/dashboard-request-contexts.ts"),
      ]);
    });

    it("fails when a workspace package re-exports the loader to an API route", () => {
      const root = fixtureSite(
        {
          "app/api/thing/route.ts":
            'import { load } from "@humber-foundry/helpers/people";\n' +
            "export const GET = load;\n",
        },
        {
          "packages/helpers/package.json": JSON.stringify({
            name: "@humber-foundry/helpers",
            exports: { ".": "./src/index.ts", "./people": "./src/people.ts" },
          }),
          "packages/helpers/src/people.ts":
            `export { ${headerLoader} as load } from "../../../${siteDirectory}/src/human-access-runtime";\n`,
        },
      );
      expect(headerLoaderUsersOutsideDash(root)).toEqual([
        at("app/api/thing/route.ts -> packages/helpers/src/people.ts"),
      ]);
    });
  });
});
