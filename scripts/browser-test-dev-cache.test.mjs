import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { shellCommands } from "./lib/script-invocations.mjs";

// The scan guards against honest omission, not deliberate evasion. The
// control is the one helper, which sets the setting last.
//
// Known limits. The scan does not follow:
// - a child-process function re-exported from another module;
// - a require function made with createRequire();
// - callers of an allowed wrapper, such as run() in scripts/lib/worker-harness.mjs.
// Follow-up #455 checks the result instead: test:browser fails if a run
// creates or changes a Turbopack dev cache file.

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

// The one file that may start the dev server (#404).
const helperFile = "scripts/lib/browser-test-dev-server.mjs";

// Folders that hold scripts which can start the reference-site dev server.
const scannedDirectories = ["scripts", "apps/reference-site/scripts"];
const scriptExtensions = [".mjs", ".js", ".cjs", ".ts", ".mts", ".cts"];

const processModules = new Set(["node:child_process", "child_process", "execa"]);
const processFunctions = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);

// Calls that the scan cannot read. Each was checked by hand, and none of them
// starts the dev server. Each key is "<file>: <call>(<first argument>)", with
// the exact number of such calls in that file, so a new call fails the test.
const allowedUnresolvedCalls = new Map([
  [
    "scripts/graphify-index.mjs: spawnSync(graphifyExecutable())",
    { count: 2, reason: "Runs the graphify program, from GRAPHIFY_BIN or `graphify`." },
  ],
  [
    "scripts/prepare-foundation-release.mjs: execFileSync(commandName)",
    { count: 1, reason: "command() wrapper; its callers run `git` and `npm pack`." },
  ],
  [
    "scripts/publish-foundation-release.mjs: execFileSync(name)",
    {
      count: 1,
      reason:
        "command() wrapper; its callers run `npm view`, `npm install`, `npm publish`, `npm audit signatures` and `gh`.",
    },
  ],
  [
    "scripts/verify-foundation-release.mjs: execFileSync(name)",
    {
      count: 2,
      reason:
        "command() wrappers; callers run npm install/build/typecheck/smoke, the scaffold bin and an npm install relock.",
    },
  ],
  [
    "scripts/verify-worker-harness-cleanup.mjs: spawn(process.execPath)",
    { count: 1, reason: "node --eval of the fixed harness clean-up check from childCheck()." },
  ],
  [
    "scripts/lib/worker-harness.mjs: spawn(command)",
    {
      count: 1,
      reason:
        "run() wrapper; its callers run `npm run build`, `build:worker`, `npx wrangler d1` (migrations and execute) and `npx wrangler deploy`.",
    },
  ],
  [
    "apps/reference-site/scripts/deploy-exact-production.test.mjs: spawn(process.execPath)",
    { count: 1, reason: "node -e of a fixed stand-in process that fetches one URL." },
  ],
  [
    "apps/reference-site/scripts/restore-public-form-backup.ts: spawn(executable)",
    { count: 1, reason: "Runs wrangler, from FOUNDRY_FORM_RECOVERY_WRANGLER_EXECUTABLE." },
  ],
  [
    "apps/reference-site/scripts/sync-foundation-release.test.mjs: spawnSync(process.execPath)",
    { count: 1, reason: "node runs sync-foundation-release.mjs; the path is set in a test hook." },
  ],
  [
    'apps/reference-site/scripts/sync-foundation-release.test.mjs: spawnSync("sh")',
    { count: 1, reason: "runNpm(); its callers pass `npm install` command lines." },
  ],
]);

// Programs that can start `next dev` when one of their words is "dev".
const devCapablePrograms = new Set(["npm", "npx", "pnpm", "yarn", "bun", "bunx", "next"]);
const shellPrograms = new Set(["sh", "bash", "zsh", "dash"]);
const nextBinary = /(^|\/)next(\.js)?$/;
const assignment = /^[A-Za-z_]\w*=/;
const pathBuilders = new Set([
  "join",
  "resolve",
  "path.join",
  "path.resolve",
  "posix.join",
  "fileURLToPath",
  "URL",
]);
// npm runs the package script named right after one of these words.
const npmRunWords = new Set(["run", "run-script", "rum", "urn"]);
// With one of these, node runs code from the command line, not a file.
const nodeCodeFlags = new Set(["-e", "--eval", "-p", "--print"]);
// These node flags take their value as the next word.
const nodeFlagsWithValue = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--input-type",
]);

function unquote(word) {
  return word.replace(/^(["'])(.*)\1$/, "$2");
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

// One word, or undefined when the scan cannot know it.
function stringValue(node, declarations) {
  const value = resolveOneStep(node, declarations);
  if (!value) return undefined;
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    return value.text;
  }
  if (ts.isPropertyAccessExpression(value) && value.getText() === "process.execPath") {
    return "node";
  }
  // A path built with join, resolve or new URL ends with its last piece,
  // which names the file: join(root, "node_modules/.bin/next") gives
  // "node_modules/.bin/next".
  if (
    (ts.isCallExpression(value) || ts.isNewExpression(value)) &&
    pathBuilders.has(value.expression.getText()) &&
    value.arguments?.length
  ) {
    const pieces = value.arguments;
    const last = value.expression.getText() === "URL" ? pieces[0] : pieces[pieces.length - 1];
    return stringValue(last, declarations);
  }
  return undefined;
}

// The words of an argument array. A word the scan cannot read is undefined.
function arrayWords(node, declarations) {
  const value = resolveOneStep(node, declarations);
  if (!value || !ts.isArrayLiteralExpression(value)) return [undefined];
  return value.elements.map((element) =>
    ts.isSpreadElement(element) ? undefined : stringValue(element, declarations),
  );
}

/**
 * Reads one command: a program and its words. Returns "dev" when it starts
 * the dev server, "unresolved" when the scan cannot tell, or "other". The
 * program is checked before the "dev" word, so `echo npm run dev` is "other".
 */
function classifyCommand(program, words) {
  if (program === undefined) return "unresolved";
  const name = basename(unquote(program)).replace(/\.(cmd|exe)$/, "");
  const rest = words.map((word) => (word === undefined ? undefined : unquote(word)));
  // `env A=1 npm run dev` runs the program after the assignments.
  if (name === "env") {
    const start = rest.findIndex((word) => word === undefined || !assignment.test(word));
    return start === -1 ? "other" : classifyCommand(rest[start], rest.slice(start + 1));
  }
  const known = rest.filter((word) => word !== undefined);
  const someUnknown = known.length < rest.length;
  if (shellPrograms.has(name)) {
    // -c may be joined with other short flags, as in -lc or -ec.
    const flag = rest.findIndex((word) => word !== undefined && /^-[A-Za-z]*c[A-Za-z]*$/.test(word));
    if (flag === -1) return someUnknown ? "unresolved" : "other";
    const script = rest[flag + 1];
    return script === undefined ? "unresolved" : classifyShell(script);
  }
  if (devCapablePrograms.has(name)) {
    if (known.includes("dev")) return "dev";
    // `npm run preview:serve ...` runs that script whatever the later words.
    const run = rest.findIndex((word) => npmRunWords.has(word));
    const script = run === -1 ? undefined : rest[run + 1];
    if (name === "npm" && script !== undefined && !script.startsWith("-")) return "other";
    return someUnknown ? "unresolved" : "other";
  }
  if (name === "node") return classifyNode(rest);
  return "other";
}

// node runs the first word that is not a flag. Only the next binary with a
// "dev" word starts the dev server.
function classifyNode(words) {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined) return "unresolved";
    if (nodeCodeFlags.has(word) || /^--(eval|print)=/.test(word)) return "unresolved";
    if (nodeFlagsWithValue.has(word)) {
      index += 1;
      continue;
    }
    if (word.startsWith("-")) continue;
    if (!nextBinary.test(word)) return "other";
    const rest = words.slice(index + 1);
    if (rest.includes("dev")) return "dev";
    return rest.includes(undefined) ? "unresolved" : "other";
  }
  return "other";
}

// Reads shell text with the shell rules of #416: quotes, `#` comments, and
// `;`, `&&`, `||` and `|` between commands.
function classifyShell(text) {
  const results = shellCommands(text).flatMap((parts) =>
    parts
      .filter((words) => words.length > 0)
      .map((words) => {
        const start = words.findIndex((word) => !assignment.test(word));
        if (start === -1) return "other";
        // A word with $ or a backquote expands at run time, so the scan cannot know it.
        const known = words.map((word) => (/[$`]/.test(word) ? undefined : word));
        return classifyCommand(known[start], known.slice(start + 1));
      }),
  );
  if (results.includes("dev")) return "dev";
  return results.includes("unresolved") ? "unresolved" : "other";
}

function optionsObject(call, declarations) {
  for (const argument of call.arguments.slice(1)) {
    const value = resolveOneStep(argument, declarations);
    if (value && ts.isObjectLiteralExpression(value)) return value;
  }
  return undefined;
}

// Whether the options turn a shell on: true, false, or "unknown" when a
// spread or a computed key could set `shell` without the scan seeing it.
function usesShell(options) {
  if (!options) return false;
  let shell = false;
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) return "unknown";
    const name = property.name;
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))) return "unknown";
    if (name.text !== "shell") continue;
    if (!ts.isPropertyAssignment(property)) return "unknown";
    shell = property.initializer.kind !== ts.SyntaxKind.FalseKeyword;
  }
  return shell;
}

function classifyCall(functionName, call, declarations) {
  const [first, second] = call.arguments;
  if (functionName === "exec" || functionName === "execSync") {
    const text = stringValue(first, declarations);
    return text === undefined ? "unresolved" : classifyShell(text);
  }
  const secondValue = resolveOneStep(second, declarations);
  const argumentWords =
    second === undefined || (secondValue && ts.isObjectLiteralExpression(secondValue))
      ? []
      : arrayWords(second, declarations);
  const program = functionName === "fork" ? "node" : stringValue(first, declarations);
  const words =
    functionName === "fork" ? [stringValue(first, declarations), ...argumentWords] : argumentWords;
  const shell = usesShell(optionsObject(call, declarations));
  if (shell === "unknown") return "unresolved";
  if (shell) {
    if (program === undefined || words.includes(undefined)) return "unresolved";
    return classifyShell([program, ...words].join(" "));
  }
  return classifyCommand(program, words);
}

/**
 * Every child-process call in one source file. Each result has the call's
 * place, its allow-list key and its kind: "dev", "unresolved" or "other".
 * Comments are not part of the syntax tree. These are "unresolved": a use
 * of a child-process function that is not a direct call (for example
 * promisify(execFile)), a require or dynamic import of the module, and any
 * execa call.
 */
function childProcessCalls(fileName, sourceText) {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  const declarations = new Map();
  const namedImports = new Map();
  const namespaceImports = new Set();
  const results = [];
  const record = (node, kind) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    const isCall = ts.isCallExpression(node);
    const calleeText = isCall ? node.expression.getText() : node.getText();
    const firstText = isCall ? (node.arguments[0]?.getText().replace(/\s+/g, " ") ?? "") : "";
    results.push({
      where: `${fileName}:${line + 1}`,
      key: `${fileName}: ${calleeText}(${firstText})`,
      kind,
    });
  };

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const moduleName = statement.moduleSpecifier.text;
    if (!processModules.has(moduleName)) continue;
    const isExeca = moduleName === "execa";
    const clause = statement.importClause;
    if (clause?.name) namespaceImports.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaceImports.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (isExeca || processFunctions.has(imported)) {
          namedImports.set(element.name.text, isExeca ? "execa" : imported);
        }
      }
    }
  }

  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const list = declarations.get(node.name.text) ?? [];
      list.push(node.initializer);
      declarations.set(node.name.text, list);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const inspect = (node) => {
    if (ts.isImportDeclaration(node)) return;
    if (
      ts.isCallExpression(node) &&
      (node.expression.getText() === "require" ||
        node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      processModules.has(node.arguments[0].text)
    ) {
      record(node, "unresolved");
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let functionName;
      if (ts.isIdentifier(callee) && namedImports.has(callee.text)) {
        functionName = namedImports.get(callee.text);
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        namespaceImports.has(callee.expression.text) &&
        processFunctions.has(callee.name.text)
      ) {
        functionName = callee.name.text;
      }
      if (functionName) {
        record(
          node,
          functionName === "execa" ? "unresolved" : classifyCall(functionName, node, declarations),
        );
        node.arguments.forEach(inspect);
        return;
      }
    }
    if (
      ts.isIdentifier(node) &&
      (namedImports.has(node.text) || namespaceImports.has(node.text)) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      record(node, "unresolved");
      return;
    }
    ts.forEachChild(node, inspect);
  };
  inspect(source);
  return results;
}

function scannedFiles() {
  return scannedDirectories.flatMap((directory) =>
    readdirSync(join(repositoryRoot, directory), { recursive: true })
      .filter((name) => !name.split(/[\\/]/).includes("node_modules"))
      .filter((name) => scriptExtensions.some((extension) => name.endsWith(extension)))
      .map((name) => `${directory}/${name.split("\\").join("/")}`),
  );
}

// A dev server that starts on a saved Turbopack dev cache can hang at
// "Compiling /" (#404). scripts/lib/browser-test-dev-server.mjs is the only
// code that may start it, and it always turns that cache off.
describe("child-process calls in the scanned folders", () => {
  const files = scannedFiles();
  const calls = files.flatMap((file) =>
    childProcessCalls(file, readFileSync(join(repositoryRoot, file), "utf8")),
  );
  const inHelper = (call) => call.where.startsWith(`${helperFile}:`);

  it("start the dev server only in the helper", () => {
    // The scan must see the helper's own start, or it proves nothing.
    expect(calls.filter((call) => inHelper(call) && call.kind === "dev")).toHaveLength(1);

    const others = calls
      .filter((call) => !inHelper(call) && call.kind === "dev")
      .map((call) => call.where);
    expect(others).toEqual([]);
  });

  it("can all be read, apart from the allowed list", () => {
    const unresolved = calls
      .filter((call) => call.kind === "unresolved" && !allowedUnresolvedCalls.has(call.key))
      .map((call) => `${call.where} ${call.key}`);
    expect(unresolved).toEqual([]);

    // Each entry must match its exact number of unreadable calls.
    const countMismatches = [...allowedUnresolvedCalls]
      .map(([key, { count }]) => ({
        key,
        expected: count,
        found: calls.filter((call) => call.kind === "unresolved" && call.key === key).length,
      }))
      .filter(({ expected, found }) => expected !== found);
    expect(countMismatches).toEqual([]);
    expect(allowedUnresolvedCalls.size).toBe(10);
  });

  it("include the 15 browser scripts, which use the helper", () => {
    const users = files.filter(
      (file) =>
        file !== helperFile &&
        /\bstartBrowserTestDevServer\(/.test(readFileSync(join(repositoryRoot, file), "utf8")),
    );
    expect(users.length).toBeGreaterThanOrEqual(15);
  });
});

describe("childProcessCalls", () => {
  const kinds = (sourceText) =>
    childProcessCalls("example.mjs", sourceText).map((call) => call.kind);
  const withImport = (body) =>
    `import { spawn, spawnSync, exec, execFile, fork } from "node:child_process";\n${body}`;

  it.each([
    ['spawn("npm", ["run", "dev"], { cwd: root })'],
    ['spawn("npm", ["--workspace", "@humber-foundry/reference-site", "run", "dev"])'],
    ['spawn("pnpm", ["dev"])'],
    ['execFile("npx", ["next", "dev", "--port", "3001"])'],
    ['fork("node_modules/next/dist/bin/next", ["dev"])'],
    ['spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "dev"])'],
    ['exec("npm run dev -- --port 3001")'],
    ["exec(\"npm run 'dev'\")"],
    ['exec(\'npm run "dev"\')'],
    ['exec("npm run dev # FOUNDRY_BROWSER_TEST_DEV_CACHE=off")'],
    ['exec("FOUNDRY_BROWSER_TEST_DEV_CACHE=off npm run dev")'],
    ['spawn("sh", ["-c", "cd app && next dev"])'],
    ['spawn("env", ["A=1", "npm", "run", "dev"])'],
    ['spawn("npm run dev", { shell: true })'],
    ['spawn("bash", ["-lc", "npm run dev"])'],
    ['spawn("sh", ["-ec", "next dev"])'],
    ['spawn("npm run dev", { "shell": true })'],
    ['const args = ["run", "dev"];\nspawn("npm", args, {})'],
    ['spawnSync(process.execPath, [join(root, "node_modules", ".bin", "next"), "dev"])'],
    ['const bin = join(root, "node_modules/.bin/next");\nexecFile(bin, ["dev"])'],
  ])("finds a dev server start: %s", (body) => {
    expect(kinds(withImport(body))).toEqual(["dev"]);
  });

  it("finds a start through a namespace or a renamed import", () => {
    expect(
      kinds('import * as cp from "node:child_process";\ncp.spawn("npm", ["run", "dev"]);'),
    ).toEqual(["dev"]);
    expect(
      kinds('import { spawn as start } from "child_process";\nstart("npm", ["run", "dev"]);'),
    ).toEqual(["dev"]);
  });

  it.each([
    ['spawn("echo", ["npm", "run", "dev"])'],
    ['spawn("npm", ["run", "build"])'],
    ['spawn("git", ["rev-parse", ref])'],
    ['spawnSync(process.execPath, ["scripts/check.mjs"])'],
    ['exec("echo npm run dev")'],
    ['const text = "npm run dev";'],
    ['spawn("npm", ["run", "preview:serve", "--port", String(port)])'],
    ['spawnSync(process.execPath, [join(root, "scripts", "check.mjs"), file])'],
    ['spawn(process.execPath, ["--input-type=module", "scripts/check.mjs", value])'],
  ])("reads a call that does not start the dev server: %s", (body) => {
    const found = kinds(withImport(body));
    expect(found).not.toContain("dev");
    expect(found).not.toContain("unresolved");
  });

  it.each([
    ["function startServer(command, args, options) {\n  return spawn(command, args, options);\n}"],
    ['spawn("npm", scriptArguments)'],
    ['spawn("npm", ["run", scriptName])'],
    ["spawnSync(process.execPath, [script])"],
    ["exec(`npm run ${name}`)"],
    ['spawn("sh", ["-c", command])'],
    ['spawn(process.execPath, ["--eval", code])'],
    ['spawn(process.execPath, ["--eval=process.exit()"])'],
    ['exec("$START_SERVER")'],
    ['exec("npm run $SCRIPT")'],
    ['spawn("npm run dev", { ...shellOptions })'],
    ['spawn("git", ["status"], { ...options })'],
    ['spawn("npm run dev", { [shellKey]: true })'],
    ['spawn("npm", ["run", ...rest])'],
  ])("cannot read the call, so fails closed: %s", (body) => {
    expect(kinds(withImport(body))).toEqual(["unresolved"]);
  });

  it("fails closed on a use that is not a direct call", () => {
    expect(
      kinds('import { execFile } from "node:child_process";\nconst run = promisify(execFile);'),
    ).toEqual(["unresolved"]);
    expect(kinds('const cp = require("node:child_process");')).toEqual(["unresolved"]);
    expect(kinds('import { execa } from "execa";\nexeca("git", ["status"]);')).toEqual([
      "unresolved",
    ]);
  });

  it("ignores a commented-out call and a call that is not from child_process", () => {
    expect(kinds(withImport('// spawn("npm", ["run", "dev"]);'))).toEqual([]);
    expect(kinds('/x/.exec("npm run dev");')).toEqual([]);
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
