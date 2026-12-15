import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

// Folders that hold scripts which can start the reference-site dev server.
const scannedDirectories = ["scripts", "apps/reference-site/scripts"];
const scriptExtensions = [".mjs", ".js", ".cjs", ".ts", ".mts"];

// Node and execa functions that start a child process.
const processStarters = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
  "execa",
  "execaSync",
  "execaCommand",
  "execaCommandSync",
]);
// A "dev" word after one of these words runs the npm "dev" script.
const scriptRunnerWords = new Set(["run", "run-script", "npm", "pnpm", "yarn", "bun"]);

const cacheVariable = "FOUNDRY_BROWSER_TEST_DEV_CACHE";

function nameOf(node) {
  if (!node) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return undefined;
}

// Follows an identifier one step, to the value of the one variable in the
// same file with that name. Two variables with the same name give no value.
function resolveOneStep(node, declarations) {
  if (node && ts.isIdentifier(node)) {
    const found = declarations.get(node.text);
    return found && found.length === 1 ? found[0] : undefined;
  }
  return node;
}

function textsOf(node, declarations) {
  const value = resolveOneStep(node, declarations);
  if (!value) return [];
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    return [value.text];
  }
  if (ts.isTemplateExpression(value)) {
    return [value.head.text, ...value.templateSpans.map((span) => span.literal.text)];
  }
  if (ts.isArrayLiteralExpression(value)) {
    return value.elements.flatMap((element) => textsOf(element, declarations));
  }
  return [];
}

function startsDevServer(words) {
  return words.some((word, index) => {
    if (word !== "dev" || index === 0) return false;
    const before = words[index - 1];
    return /(^|\/)next(\.js)?$/.test(before) || scriptRunnerWords.has(before);
  });
}

function propertyNamed(objectLiteral, name) {
  return objectLiteral.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      nameOf(property.name) === name,
  );
}

// True when the env object sets the variable to "off" and no later spread
// can replace that value.
function envTurnsCacheOff(envNode, declarations) {
  const env = resolveOneStep(envNode, declarations);
  if (!env || !ts.isObjectLiteralExpression(env)) return false;
  const setting = propertyNamed(env, cacheVariable);
  if (!setting || !ts.isPropertyAssignment(setting)) return false;
  const value = resolveOneStep(setting.initializer, declarations);
  if (!value || !ts.isStringLiteralLike(value) || value.text !== "off") return false;
  const later = env.properties.slice(env.properties.indexOf(setting) + 1);
  return !later.some((property) => ts.isSpreadAssignment(property));
}

function callTurnsCacheOff(call, words, declarations) {
  // A shell command can set the variable in front of the command.
  if (words.includes(`${cacheVariable}=off`)) return true;
  return call.arguments.some((argument) => {
    const options = resolveOneStep(argument, declarations);
    if (!options || !ts.isObjectLiteralExpression(options)) return false;
    const env = propertyNamed(options, "env");
    if (!env) return false;
    const envValue = ts.isShorthandPropertyAssignment(env) ? env.name : env.initializer;
    return envTurnsCacheOff(envValue, declarations);
  });
}

// Returns every call in the source that starts the dev server, with whether
// that call turns the Turbopack dev cache off. Comments are not part of the
// syntax tree, so a commented-out setting does not count.
function devServerStarts(fileName, sourceText) {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  const declarations = new Map();
  const calls = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const list = declarations.get(node.name.text) ?? [];
      list.push(node.initializer);
      declarations.set(node.name.text, list);
    }
    if (ts.isCallExpression(node) && processStarters.has(nameOf(node.expression))) {
      calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return calls.flatMap((call) => {
    const words = call.arguments
      .flatMap((argument) => textsOf(argument, declarations))
      .flatMap((text) => text.split(/\s+/).filter(Boolean));
    if (!startsDevServer(words)) return [];
    const { line } = source.getLineAndCharacterOfPosition(call.getStart());
    return [
      {
        where: `${fileName}:${line + 1}`,
        cacheOff: callTurnsCacheOff(call, words, declarations),
      },
    ];
  });
}

function scannedFiles() {
  return scannedDirectories.flatMap((directory) =>
    readdirSync(join(repositoryRoot, directory), { recursive: true })
      .filter((name) => !name.split(/[\\/]/).includes("node_modules"))
      .filter((name) => scriptExtensions.some((extension) => name.endsWith(extension)))
      .map((name) => join(directory, name)),
  );
}

// A dev server that starts on a saved Turbopack dev cache can hang at
// "Compiling /" (#404). Each browser script turns the cache off in the env of
// its own dev server, so a script run alone is covered too.
describe("scripts that start the dev server", () => {
  it("each set FOUNDRY_BROWSER_TEST_DEV_CACHE=off in that server's env", () => {
    const starts = scannedFiles().flatMap((file) =>
      devServerStarts(
        relative(repositoryRoot, join(repositoryRoot, file)),
        readFileSync(join(repositoryRoot, file), "utf8"),
      ),
    );
    // The scan must find the known scripts, or it proves nothing.
    expect(starts.length).toBeGreaterThanOrEqual(15);

    const missing = starts.filter((start) => !start.cacheOff).map((start) => start.where);
    expect(missing).toEqual([]);
  });
});

describe("devServerStarts", () => {
  const check = (sourceText) => devServerStarts("example.mjs", sourceText);

  it.each([
    ['spawn("npm", ["run", "dev"], { cwd: root })'],
    ['spawn("npm", ["run", "dev", "--workspace", "@humber-foundry/reference-site"])'],
    ['spawn("npm", ["--workspace", "@humber-foundry/reference-site", "run", "dev"])'],
    ['childProcess.spawn("pnpm", ["dev"])'],
    ['execFile("npx", ["next", "dev", "--port", "3001"])'],
    ['fork("node_modules/next/dist/bin/next", ["dev"])'],
    ['exec("npm run dev -- --port 3001")'],
    ["execSync(`cd ${root} && next dev --port ${port}`)"],
    ['const args = ["run", "dev"];\nspawn("npm", args, {})'],
  ])("finds a dev server start: %s", (sourceText) => {
    expect(check(sourceText).map((start) => start.cacheOff)).toEqual([false]);
  });

  it.each([
    ['spawn("npm", ["run", "build"])'],
    ['spawn("node", ["scripts/dev-tools.mjs"])'],
    ['const text = "npm run dev";'],
  ])("finds no dev server start: %s", (sourceText) => {
    expect(check(sourceText)).toEqual([]);
  });

  it.each([
    ['spawn("npm", ["run", "dev"], { env: { ...process.env, FOUNDRY_BROWSER_TEST_DEV_CACHE: "off" } })'],
    ['const env = { ...process.env, FOUNDRY_BROWSER_TEST_DEV_CACHE: "off" };\nspawn("npm", ["run", "dev"], { env })'],
    ['const options = { env: { FOUNDRY_BROWSER_TEST_DEV_CACHE: "off" } };\nspawn("npm", ["run", "dev"], options)'],
    ['exec("FOUNDRY_BROWSER_TEST_DEV_CACHE=off npm run dev")'],
  ])("accepts the setting in the server's env: %s", (sourceText) => {
    expect(check(sourceText).map((start) => start.cacheOff)).toEqual([true]);
  });

  it.each([
    ['spawn("npm", ["run", "dev"], {\n  env: {\n    ...process.env,\n    // FOUNDRY_BROWSER_TEST_DEV_CACHE: "off",\n  },\n})'],
    ['spawn("npm", ["run", "dev"], {\n  env: {\n    ...process.env,\n    /* FOUNDRY_BROWSER_TEST_DEV_CACHE: "off", */\n  },\n})'],
    ['const other = { FOUNDRY_BROWSER_TEST_DEV_CACHE: "off" };\nspawn("npm", ["run", "dev"], { env: { ...process.env } })'],
    ['spawn("npm", ["run", "dev"], { FOUNDRY_BROWSER_TEST_DEV_CACHE: "off", env: process.env })'],
    ['spawn("npm", ["run", "dev"], { env: { FOUNDRY_BROWSER_TEST_DEV_CACHE: "off", ...process.env } })'],
    ['spawn("npm", ["run", "dev"], { env: { ...process.env, FOUNDRY_BROWSER_TEST_DEV_CACHE: "on" } })'],
  ])("refuses a setting that does not reach the server: %s", (sourceText) => {
    expect(check(sourceText).map((start) => start.cacheOff)).toEqual([false]);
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
