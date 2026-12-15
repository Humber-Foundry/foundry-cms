import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { scriptsThatRun } from "./script-invocations.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

// A verify script that no package.json script and no Product CI step starts
// runs only when a person remembers it. The dashboard time-zone fault (#390)
// got past CI for this reason (#416).
//
// A scripts/verify-*.mjs file can stay out of package.json and CI only if it
// is on this list, with a written reason. Keep the list short.
const verifyScriptsNotStartedOnPurpose = new Map([
  // ["scripts/verify-example.mjs", "Why no npm script or CI step starts it."],
]);

function readRepositoryScript(path) {
  const file = join(repositoryRoot, path);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

function repositoryScriptsStarted() {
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
  it("are each started by a package.json script or a Product CI step, or listed with a reason", () => {
    const started = repositoryScriptsStarted();
    const notStarted = repositoryVerifyScripts().filter(
      (path) =>
        !started.has(path) && !verifyScriptsNotStartedOnPurpose.has(path),
    );
    expect(notStarted).toEqual([]);
  });

  it("are listed as not started only when they exist, are not started, and have a reason", () => {
    const started = repositoryScriptsStarted();
    const paths = repositoryVerifyScripts();
    for (const [path, reason] of verifyScriptsNotStartedOnPurpose) {
      expect(paths, `${path} is listed but does not exist`).toContain(path);
      expect(started.has(path), `${path} is listed but is started`).toBe(false);
      expect(reason.trim(), `${path} has no reason`).not.toBe("");
    }
  });
});

describe("scriptsThatRun", () => {
  const scripts = {
    "scripts/verify-a.mjs": "console.log('a');\n",
    "scripts/verify-b.mjs": "console.log('b');\n",
    "scripts/run-c.mjs": [
      'import { spawnSync } from "node:child_process";',
      "// This comment names scripts/verify-b.mjs and does not start it.",
      '/* "scripts/verify-b.mjs" in a block comment does not start it. */',
      'spawnSync(process.execPath, ["scripts/verify-a.mjs"]);',
    ].join("\n"),
    "scripts/run-d.mjs": [
      'import { fork } from "node:child_process";',
      'console.log("scripts/verify-a.mjs");',
      'const path = "scripts/verify-b.mjs";',
      'fork("scripts/verify-b.mjs");',
    ].join("\n"),
    "scripts/run-e.mjs": [
      'import { spawnSync } from "node:child_process";',
      'import { join } from "node:path";',
      'spawnSync(process.execPath, [join(process.cwd(), "scripts/verify-a.mjs")]);',
    ].join("\n"),
  };
  const readScript = (path) => scripts[path];

  function started({ packageScripts = {}, workflow = "" }) {
    return scriptsThatRun({
      packageScripts,
      workflowTexts: [workflow],
      readScript,
    });
  }

  function startedByPackageScript(command) {
    return started({ packageScripts: { check: command } });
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
    expect(started({ workflow }).has("scripts/verify-a.mjs")).toBe(false);
  });

  it("counts a script in a one-line workflow run value", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - name: A",
      "        run: node scripts/verify-a.mjs /tmp/report.json",
    ].join("\n");
    expect(started({ workflow }).has("scripts/verify-a.mjs")).toBe(true);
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
    const result = started({ workflow });
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  it("counts a script in a package.json scripts value", () => {
    const result = startedByPackageScript(
      "vitest run && CI=1 node --no-warnings ./scripts/verify-a.mjs --reuse-build",
    );
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  // Codex #416 round 1, finding 1.
  it("does not count a script that another command only prints", () => {
    for (const command of [
      "echo node scripts/verify-a.mjs",
      "printf '%s' node scripts/verify-a.mjs",
      "npm test | grep node scripts/verify-a.mjs",
    ]) {
      expect(
        startedByPackageScript(command).has("scripts/verify-a.mjs"),
        command,
      ).toBe(false);
    }
  });

  // Codex #416 round 1, finding 1.
  it("does not count a script after a chain that starts with false", () => {
    for (const command of [
      "false && node scripts/verify-a.mjs",
      "false; node scripts/verify-a.mjs",
    ]) {
      expect(
        startedByPackageScript(command).has("scripts/verify-a.mjs"),
        command,
      ).toBe(false);
    }
  });

  // Codex #416 round 1, finding 4.
  it("does not count a path that only starts with the script name", () => {
    for (const command of [
      "node scripts/verify-a.mjs.backup",
      "node scripts/verify-a.mjsx",
      "node scripts/verify-a.mjs-old",
    ]) {
      expect(
        startedByPackageScript(command).has("scripts/verify-a.mjs"),
        command,
      ).toBe(false);
    }
  });

  // Codex #416 round 1, finding 3.
  it("does not count a script in a workflow step that never runs", () => {
    for (const condition of ["false", "${{ false }}", "'${{ false }}'"]) {
      const workflow = [
        "jobs:",
        "  check:",
        "    steps:",
        "      - name: Off",
        `        if: ${condition}`,
        "        run: node scripts/verify-a.mjs",
        "      - name: On",
        "        run: node scripts/verify-b.mjs",
      ].join("\n");
      const result = started({ workflow });
      expect(result.has("scripts/verify-a.mjs"), condition).toBe(false);
      expect(result.has("scripts/verify-b.mjs"), condition).toBe(true);
    }
  });

  it("counts a script in a workflow step with any other condition", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - if: github.event_name == 'pull_request'",
      "        run: node scripts/verify-a.mjs",
    ].join("\n");
    expect(started({ workflow }).has("scripts/verify-a.mjs")).toBe(true);
  });

  it("counts a script that a started script passes to a child process, but not one it names in a comment", () => {
    const result = startedByPackageScript("node scripts/run-c.mjs");
    expect(result.has("scripts/run-c.mjs")).toBe(true);
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  // Codex #416 round 1, finding 2.
  it("counts a path in a started script only when it is a child process argument", () => {
    const result = startedByPackageScript("node scripts/run-d.mjs");
    expect(result.has("scripts/verify-a.mjs")).toBe(false);
    expect(result.has("scripts/verify-b.mjs")).toBe(true);
  });

  it("does not count a path built by another call inside a child process argument", () => {
    // scripts/run-mcp-conformance.mjs passes join(root, "scripts/...") in
    // this way. The rule stays narrow; that verify script is started by a
    // Product CI step instead.
    const result = startedByPackageScript("node scripts/run-e.mjs");
    expect(result.has("scripts/verify-a.mjs")).toBe(false);
  });

  // Codex #416 round 2, finding 1.
  it("counts a child process path only when node runs it as its script", () => {
    const wrapper = (call) =>
      scriptsThatRun({
        packageScripts: { check: "node scripts/run-f.mjs" },
        workflowTexts: [],
        readScript: (path) =>
          path === "scripts/run-f.mjs"
            ? `import cp from "node:child_process";\n${call};\n`
            : scripts[path],
      }).has("scripts/verify-a.mjs");
    for (const call of [
      'cp.spawnSync("git", ["diff", "--", "scripts/verify-a.mjs"])',
      'cp.execFileSync("node", ["scripts/verify-b.mjs", "scripts/verify-a.mjs"])',
      'cp.spawn(process.execPath, ["--check", "scripts/verify-a.mjs"])',
      'cp.fork("scripts/verify-b.mjs", ["scripts/verify-a.mjs"])',
    ]) {
      expect(wrapper(call), call).toBe(false);
    }
    for (const call of [
      'cp.spawnSync("node", ["--no-warnings", "scripts/verify-a.mjs"])',
      'cp.execFile(process.execPath, ["scripts/verify-a.mjs", "--reuse-build"])',
      'cp.fork("scripts/verify-a.mjs", ["--reuse-build"])',
    ]) {
      expect(wrapper(call), call).toBe(true);
    }
  });

  // Codex #416 round 2, finding 2.
  it("does not split a command inside shell quotes", () => {
    for (const command of [
      'echo "npm test && node scripts/verify-a.mjs && npm run build"',
      "echo 'npm test; node scripts/verify-a.mjs | cat'",
    ]) {
      expect(
        startedByPackageScript(command).has("scripts/verify-a.mjs"),
        command,
      ).toBe(false);
    }
    expect(
      startedByPackageScript(
        'echo "a && b" && node "scripts/verify-a.mjs"',
      ).has("scripts/verify-a.mjs"),
    ).toBe(true);
  });

  // Codex #416 round 2, finding 3.
  it("does not count a node run that only checks, evaluates or prints", () => {
    for (const command of [
      "node --check scripts/verify-a.mjs",
      "node -c scripts/verify-a.mjs",
      'node -e "1" scripts/verify-a.mjs',
      "node --print=1 scripts/verify-a.mjs",
      "node --version scripts/verify-a.mjs",
    ]) {
      expect(
        startedByPackageScript(command).has("scripts/verify-a.mjs"),
        command,
      ).toBe(false);
    }
    const result = startedByPackageScript(
      "node --import scripts/verify-b.mjs -r ./setup.cjs scripts/verify-a.mjs",
    );
    expect(result.has("scripts/verify-a.mjs")).toBe(true);
    expect(result.has("scripts/verify-b.mjs")).toBe(false);
  });

  // Codex #416 round 2, finding 4.
  it("counts a node command continued on the next line with a backslash", () => {
    const workflow = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - run: |",
      "          node \\",
      "            scripts/verify-a.mjs \\",
      "            --reuse-build",
    ].join("\n");
    expect(started({ workflow }).has("scripts/verify-a.mjs")).toBe(true);
  });

  it("does not count a script that only a script nobody starts passes on", () => {
    expect(started({}).has("scripts/verify-a.mjs")).toBe(false);
  });
});
