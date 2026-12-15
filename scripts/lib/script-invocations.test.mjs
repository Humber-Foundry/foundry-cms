import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { scriptsThatRun } from "./script-invocations.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

// A verify script that nothing runs is run only when a person remembers it.
// The dashboard time-zone fault (#390) got past CI for this reason (#416).
//
// A scripts/verify-*.mjs file can stay out of package.json and CI only if it
// is on this list, with a written reason. Keep the list short.
const verifyScriptsNotRunOnPurpose = new Map([
  // ["scripts/verify-example.mjs", "Why no npm script or CI step runs it."],
]);

function readRepositoryScript(path) {
  const file = join(repositoryRoot, path);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

function repositoryScriptsThatRun() {
  const packageJson = JSON.parse(
    readFileSync(join(repositoryRoot, "package.json"), "utf8"),
  );
  return scriptsThatRun({
    packageScripts: packageJson.scripts,
    workflowTexts: [
      readFileSync(
        join(repositoryRoot, ".github/workflows/product-ci.yml"),
        "utf8",
      ),
    ],
    readScript: readRepositoryScript,
  });
}

function repositoryVerifyScripts() {
  return readdirSync(join(repositoryRoot, "scripts"))
    .filter((name) => /^verify-.+\.mjs$/.test(name))
    .map((name) => `scripts/${name}`)
    .sort();
}

describe("scripts/verify-*.mjs in this repository", () => {
  it("are each run by package.json or Product CI, or listed with a reason", () => {
    const run = repositoryScriptsThatRun();
    const notRun = repositoryVerifyScripts().filter(
      (path) => !run.has(path) && !verifyScriptsNotRunOnPurpose.has(path),
    );
    expect(notRun).toEqual([]);
  });

  it("are listed as not run only when they exist, are not run, and have a reason", () => {
    const run = repositoryScriptsThatRun();
    const paths = repositoryVerifyScripts();
    for (const [path, reason] of verifyScriptsNotRunOnPurpose) {
      expect(paths, `${path} is listed but does not exist`).toContain(path);
      expect(run.has(path), `${path} is listed but is run`).toBe(false);
      expect(reason.trim(), `${path} has no reason`).not.toBe("");
    }
  });

  it("counts a verify script that another run script starts", () => {
    // verify:mcp:conformance runs scripts/run-mcp-conformance.mjs, which
    // starts scripts/verify-mcp-conformance.mjs with a path in a string.
    const run = scriptsThatRun({
      packageScripts: {
        "verify:mcp:conformance": "node scripts/run-mcp-conformance.mjs",
      },
      workflowTexts: [],
      readScript: readRepositoryScript,
    });
    expect(run.has("scripts/verify-mcp-conformance.mjs")).toBe(true);
  });
});

describe("scriptsThatRun", () => {
  const scripts = {
    "scripts/verify-a.mjs": "console.log('a');\n",
    "scripts/verify-b.mjs": "console.log('b');\n",
    "scripts/run-c.mjs": [
      "// This comment names scripts/verify-b.mjs and does not start it.",
      '/* "scripts/verify-b.mjs" in a block comment does not start it. */',
      'spawn(process.execPath, ["scripts/verify-a.mjs"]);',
    ].join("\n"),
  };
  const readScript = (path) => scripts[path];

  function run({ packageScripts = {}, workflow = "" }) {
    return scriptsThatRun({
      packageScripts,
      workflowTexts: [workflow],
      readScript,
    });
  }

  it("does not count a script named only in a workflow comment", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      # - run: node scripts/verify-a.mjs",
      "      # run: node scripts/verify-a.mjs",
      "      - name: Other step  # node scripts/verify-a.mjs",
      "        run: npm test # node scripts/verify-a.mjs",
    ].join("\n");
    expect(run({ workflow }).has("scripts/verify-a.mjs")).toBe(false);
  });

  it("counts a script in a one-line workflow run value", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - name: A",
      "        run: node scripts/verify-a.mjs /tmp/report.json",
    ].join("\n");
    expect(run({ workflow }).has("scripts/verify-a.mjs")).toBe(true);
  });

  it("counts a script in a block workflow run value, but not in a shell comment", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - run: |",
      "          # node scripts/verify-b.mjs",
      "          npm ci",
      "          node scripts/verify-a.mjs",
      "      - name: next",
    ].join("\n");
    const result = run({ workflow });
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  it("counts a script in a package.json scripts value", () => {
    const result = run({
      packageScripts: {
        check: "vitest run && node ./scripts/verify-a.mjs --reuse-build",
      },
    });
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  it("counts a script that a run script starts, but not one it names in a comment", () => {
    const result = run({ packageScripts: { c: "node scripts/run-c.mjs" } });
    expect(result.has("scripts/run-c.mjs")).toBe(true);
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  it("does not count a script that only a script nobody runs starts", () => {
    expect(run({}).has("scripts/verify-a.mjs")).toBe(false);
  });
});
