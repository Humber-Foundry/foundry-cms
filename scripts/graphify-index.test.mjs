import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const repositoryRoot = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);
const graphifyIndexScript = join(
  repositoryRoot,
  "scripts",
  "graphify-index.mjs",
);
const refreshLockRef = "refs/graphify/refresh-lock";

let emptyRepository;
// The base repository that createRepository copies. It is built once (#468).
let baseTemplate;
// A repository with a published snapshot, and its cache. The query and
// status tests copy it with createRefreshedRepository (#468).
let refreshedTemplate;
// One fake Graphify script for all the tests that do not need their own.
let sharedGraphify;
// The folders that the template helpers make. afterAll removes them.
const templateFolders = [];
// The folders that createRepository and createRefreshedRepository make for
// one test. afterEach removes them, also when the test fails.
const testFolders = [];

// Makes a temporary folder and records it in folders at once, so a later
// failure in the same helper cannot leave it unrecorded.
function makeRecordedFolder(folders, prefix) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

function removeFolders(folders) {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
}

beforeAll(() => {
  baseTemplate = buildBaseTemplate();
  refreshedTemplate = buildRefreshedTemplate();
});

afterEach(() => {
  removeFolders(testFolders);
});

afterAll(() => {
  removeFolders(templateFolders);
  if (emptyRepository !== undefined) {
    rmSync(emptyRepository, { recursive: true, force: true });
  }
});

// Check the path against .graphifyignore alone. The check runs in an empty
// repository, so no .gitignore file and no .git/info/exclude file can match.
function isGraphifyIgnored(path) {
  if (emptyRepository === undefined) {
    emptyRepository = mkdtempSync(
      join(tmpdir(), "foundry-graphify-ignore-check-"),
    );
    git(emptyRepository, "init", "--quiet");
  }
  return (
    spawnSync(
      "git",
      [
        "-c",
        `core.excludesFile=${join(repositoryRoot, ".graphifyignore")}`,
        "check-ignore",
        "--no-index",
        "--quiet",
        path,
      ],
      { cwd: emptyRepository },
    ).status === 0
  );
}

// A Site Definition JSON file has both version keys at the top level.
function isSiteDefinitionJson(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(join(repositoryRoot, path), "utf8"));
  } catch {
    return false;
  }
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "definitionVersion" in value &&
    "schemaVersion" in value
  );
}

function git(repository, ...arguments_) {
  return execFileSync("git", arguments_, {
    cwd: repository,
    encoding: "utf8",
  }).trim();
}

function commitAll(repository, message) {
  git(repository, "add", ".");
  git(repository, "commit", "-m", message);
  return git(repository, "rev-parse", "HEAD");
}

function writeBlob(repository, content) {
  return execFileSync(
    "git",
    ["hash-object", "-w", "--stdin"],
    {
      cwd: repository,
      encoding: "utf8",
      input: content,
    },
  ).trim();
}

function writeLockOwner(repository, owner) {
  return writeBlob(repository, JSON.stringify(owner));
}

function setRefreshLock(repository, owner) {
  const oid = writeLockOwner(repository, owner);
  git(repository, "update-ref", refreshLockRef, oid);
  return oid;
}

function getRefreshLock(repository) {
  try {
    return git(repository, "rev-parse", "--verify", "--quiet", refreshLockRef);
  } catch {
    return null;
  }
}

// Counts the Git processes that tried to update the refresh lock ref. The
// trace file comes from GIT_TRACE2_EVENT, which every Git process that the
// refresh starts writes to.
function countRefreshLockUpdates(traceFile) {
  return readFileSync(traceFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter(
      (event) =>
        event.event === "start" &&
        event.argv?.[1] === "update-ref" &&
        event.argv.includes(refreshLockRef),
    ).length;
}

function createTraceFile() {
  return join(
    mkdtempSync(join(tmpdir(), "foundry-graphify-trace-")),
    "trace.json",
  );
}

// Counts the Git processes in a GIT_TRACE2_EVENT trace file, by their
// arguments. Commit IDs show as <commit>, so the same read of the same
// commit has one key.
function countGitCommands(traceFile) {
  const counts = new Map();
  for (const line of readFileSync(traceFile, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    const event = JSON.parse(line);
    if (event.event !== "start") continue;
    const command = event.argv
      .slice(1)
      .join(" ")
      .replace(/\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/gu, "<commit>");
    counts.set(command, (counts.get(command) ?? 0) + 1);
  }
  return counts;
}

function totalCount(counts) {
  return [...counts.values()].reduce((sum, count) => sum + count, 0);
}

// Controls this refresher's updates of the refresh lock ref. Git runs the
// reference-transaction hook for every ref update. The hook counts the
// lock ref updates that reach Git's "prepared" state. actions[n] says what
// happens to prepared update n + 1 of this refresher:
// - null: Git makes the update as usual.
// - { fail: true }: the hook stops the update. The lock ref does not change.
// - { fail: true, write: oid }: the hook stops the update. When Git reports
//   it as aborted, the hook writes oid to the lock ref, as another refresher
//   would.
// Tries after the last action, such as the release, are not changed.
// The hook's own update sets FOUNDRY_LOCK_HOOK_NESTED, so the hook does not
// count it as a try. The hook uses only shell builtins, so each run starts
// no process other than the shell (#468). It reads all of its input, so Git
// gets no SIGPIPE. The hook needs Git 2.28 or later.
// The returned env adds core.hooksPath after any GIT_CONFIG_* entries that
// the test process already has, so a global core.hooksPath cannot hide the
// hook and no inherited entry is lost.
function installLockUpdateHook(actions) {
  const hooks = mkdtempSync(join(tmpdir(), "foundry-graphify-hooks-"));
  const state = mkdtempSync(join(tmpdir(), "foundry-graphify-hook-state-"));
  if (actions.some((action) => action?.write && !action.fail)) {
    throw new Error("A lock update hook action can write only after it fails.");
  }
  const preparedUpdates = join(state, "prepared-updates");
  const stops = actions
    .map((action, index) => (action?.fail ? `    ${index + 1}) exit 1 ;;` : ""))
    .filter(Boolean)
    .join("\n");
  const writes = actions
    .map((action, index) =>
      action?.write
        ? `    ${index + 1}) FOUNDRY_LOCK_HOOK_NESTED=1 git update-ref ${refreshLockRef} ${action.write} ;;`
        : "",
    )
    .filter(Boolean)
    .join("\n");
  const hook = join(hooks, "reference-transaction");
  writeFileSync(
    hook,
    `#!/bin/sh
if [ -n "$FOUNDRY_LOCK_HOOK_NESTED" ]; then
  exit 0
fi
lock_update=
while read -r line || [ -n "$line" ]; do
  case "$line" in
    *" ${refreshLockRef}") lock_update=1 ;;
  esac
done
if [ -z "$lock_update" ]; then
  exit 0
fi
count=
if [ -f "${preparedUpdates}" ]; then
  read -r count < "${preparedUpdates}"
fi
if [ "$1" = prepared ]; then
  try=$(( \${count:-0} + 1 ))
  echo "$try" > "${preparedUpdates}"
  case "$try" in
${stops}
  esac
fi
if [ "$1" = aborted ]; then
  case "$count" in
${writes}
  esac
fi
exit 0
`,
  );
  chmodSync(hook, 0o755);
  const inheritedCount = Number(process.env.GIT_CONFIG_COUNT ?? "0");
  return {
    env: {
      GIT_CONFIG_COUNT: String(inheritedCount + 1),
      [`GIT_CONFIG_KEY_${inheritedCount}`]: "core.hooksPath",
      [`GIT_CONFIG_VALUE_${inheritedCount}`]: hooks,
    },
    preparedUpdates: () =>
      existsSync(preparedUpdates)
        ? Number(readFileSync(preparedUpdates, "utf8"))
        : 0,
  };
}

function expiredOwner() {
  return {
    pid: 999_999,
    hostname: hostname(),
    startedAt: new Date(0).toISOString(),
  };
}

function liveOwner() {
  return {
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
  };
}

// Holds a stale Git lock file on the refresh lock ref, the way a Git
// process that crashed during an update leaves one.
function writeStaleRefLock(root) {
  const lockPath = resolve(
    root,
    git(root, "rev-parse", "--git-path", `${refreshLockRef}.lock`),
  );
  mkdirSync(resolve(lockPath, ".."), { recursive: true });
  writeFileSync(lockPath, "simulated stale Git ref lock\n");
}

// Builds the base repository: two source files in one commit on main, with
// origin/main at that commit.
function buildBaseTemplate() {
  const root = makeRecordedFolder(
    templateFolders,
    "foundry-graphify-template-",
  );
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "stable.ts"), "export const stable = true;\n");
  writeFileSync(join(root, "src", "changed.ts"), "export const changed = 1;\n");
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Graphify Test");
  git(root, "config", "user.email", "graphify@example.test");
  git(root, "remote", "add", "origin", ".");
  const main = commitAll(root, "initial");
  git(root, "update-ref", "refs/remotes/origin/main", main);
  return { root, main };
}

// Gives a test its own copy of the base repository, at root. A copy starts no
// Git process, so it costs much less than a new repository (#468).
// When the test gives root, afterEach removes root but not its parent.
function createRepository(root) {
  if (root === undefined) {
    return copyBaseTemplate(
      makeRecordedFolder(testFolders, "foundry-graphify-repo-"),
    );
  }
  testFolders.push(root);
  return copyBaseTemplate(root);
}

function copyBaseTemplate(root) {
  cpSync(baseTemplate.root, root, { recursive: true });
  return { root, main: baseTemplate.main };
}

// Builds a repository with a published snapshot, for the query and status
// tests. The tests that read a snapshot but do not test the refresh copy it,
// so each of them does not run its own refresh (#468).
// - The base commit also holds the files that some of these tests change:
//   src/unindexed.txt, tsconfig.json and config/aliases.json. A test that
//   does not change one of these files gets the same result as without it.
// - origin is a host URL. With origin ".", the repository identity in the
//   snapshot is the repository path, and a copy at another path does not
//   match it. The local-path identity has its own tests, which keep their
//   own refresh.
function buildRefreshedTemplate() {
  const { root } = copyBaseTemplate(
    makeRecordedFolder(templateFolders, "foundry-graphify-template-"),
  );
  writeFileSync(join(root, "src", "unindexed.txt"), "initial\n");
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["src/*"] } } }),
  );
  mkdirSync(join(root, "config"));
  writeFileSync(
    join(root, "config", "aliases.json"),
    JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["src/*"] } } }),
  );
  const main = commitAll(root, "add query test sources");
  git(root, "update-ref", "refs/remotes/origin/main", main);
  git(
    root,
    "remote",
    "set-url",
    "origin",
    "https://example.test/foundry/cms.git",
  );
  const cache = makeRecordedFolder(templateFolders, "foundry-graphify-cache-");
  const graph = writeFakeGraph(
    root,
    makeRecordedFolder(templateFolders, "foundry-fake-graph-"),
  );
  const refreshed = runIndex(root, ["refresh"], { cache, graph });
  if (refreshed.status !== 0) {
    throw new Error(`The template refresh failed:\n${refreshed.output}`);
  }
  return { root, main, cache };
}

// Gives a test its own copy of the refreshed repository and of its cache.
function createRefreshedRepository() {
  const root = makeRecordedFolder(testFolders, "foundry-graphify-repo-");
  cpSync(refreshedTemplate.root, root, { recursive: true });
  const cache = makeRecordedFolder(testFolders, "foundry-graphify-cache-");
  cpSync(refreshedTemplate.cache, cache, { recursive: true });
  return {
    root,
    main: refreshedTemplate.main,
    cache,
    graphify: sharedFakeGraphify(),
    graph: writeFakeGraph(
      root,
      makeRecordedFolder(testFolders, "foundry-fake-graph-"),
    ),
  };
}

// afterAll removes the shared script's folder.
function sharedFakeGraphify() {
  sharedGraphify ??= createFakeGraphify(
    makeRecordedFolder(templateFolders, "foundry-fake-graphify-"),
  );
  return sharedGraphify;
}

function createFakeGraphify(
  folder = mkdtempSync(join(tmpdir(), "foundry-fake-graphify-")),
) {
  const executable = join(folder, "fake-graphify.mjs");
  writeFileSync(
    executable,
    `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("graphify 9.9.9-test");
  process.exit(0);
}
if (args[0] === "extract") {
  const delay = Number(process.env.GRAPHIFY_FAKE_DELAY_MS ?? "0");
  if (delay > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
  }
  if (process.env.GRAPHIFY_FAKE_REPLACE_LOCK === "1") {
    const replacement = execFileSync(
      "git",
      ["hash-object", "-w", "--stdin"],
      {
        cwd: process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT,
        encoding: "utf8",
        input: JSON.stringify({
          pid: process.pid,
          hostname: "replacement-owner",
          token: "replacement-owner",
          startedAt: new Date().toISOString(),
        }),
      },
    ).trim();
    execFileSync(
      "git",
      ["update-ref", "${refreshLockRef}", replacement],
      { cwd: process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT },
    );
  }
  const sourceRoot = args[1];
  const expectedSources = JSON.parse(
    process.env.GRAPHIFY_FAKE_EXPECTED_SOURCES ?? "{}",
  );
  for (const [path, expectation] of Object.entries(expectedSources)) {
    if (expectation.symlink !== undefined) {
      if (
        !lstatSync(join(sourceRoot, path)).isSymbolicLink() ||
        readlinkSync(join(sourceRoot, path)) !== expectation.symlink
      ) {
        console.error(\`source symlink differs from commit tree: \${path}\`);
        process.exit(3);
      }
      continue;
    }
    const actual = readFileSync(join(sourceRoot, path)).toString("base64");
    const expectedBase64 =
      typeof expectation === "string" ? expectation : expectation.base64;
    const executable = (lstatSync(join(sourceRoot, path)).mode & 0o111) !== 0;
    if (
      actual !== expectedBase64 ||
      (expectation.executable !== undefined &&
        executable !== expectation.executable)
    ) {
      console.error(\`source bytes differ from commit tree: \${path}\`);
      process.exit(3);
    }
  }
  const output = args[args.indexOf("--out") + 1];
  const graphDirectory = join(output, "graphify-out");
  mkdirSync(graphDirectory, { recursive: true });
  const graph = JSON.parse(
    readFileSync(process.env.GRAPHIFY_FAKE_GRAPH, "utf8"),
  );
  for (const item of [
    ...(graph.nodes ?? []),
    ...(graph.links ?? graph.edges ?? []),
  ]) {
    if (item.source_file?.startsWith(process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT)) {
      item.source_file =
        sourceRoot +
        item.source_file.slice(
          process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT.length,
        );
    }
  }
  writeFileSync(
    join(graphDirectory, "graph.json"),
    JSON.stringify(graph),
  );
  if (process.env.GRAPHIFY_FAKE_WARNING === "1") {
    console.error("  warning: worker failed for src/changed.ts: simulated failure");
  }
  if (process.env.GRAPHIFY_FAKE_WARNING === "zero-nodes") {
    console.error(
      "  warning: 1 source file(s) produced zero nodes and are absent from the graph: changed.ts.",
    );
  }
  if (process.env.GRAPHIFY_FAKE_WARNING === "scan-failure") {
    console.error(
      "[graphify] WARNING: could not scan src/private (permission denied); its files are missing from this run's enumeration.",
    );
  }
  if (process.env.GRAPHIFY_FAKE_WARNING === "resolver-failure") {
    console.error(
      "typescript_member_calls resolution failed, skipping: simulated failure",
    );
  }
  if (process.env.GRAPHIFY_FAKE_WARNING === "non-warning-resolution") {
    console.error(
      "Graphify status: resolution failed during an earlier attempt; recovered.",
    );
  }
  if (process.env.GRAPHIFY_FAKE_MUTATE_REPOSITORY === "1") {
    writeFileSync(
      join(
        process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT,
        "src",
        "stable.ts",
      ),
      "export const stable = false;\\n",
    );
  }
  process.exit(0);
}
if (args[0] === "query") {
  const graph = JSON.parse(
    readFileSync(args[args.indexOf("--graph") + 1], "utf8"),
  );
  for (const node of graph.nodes ?? []) {
    console.log(\`NODE \${node.label} [src=\${node.source_file ?? ""}]\`);
  }
  for (const edge of graph.links ?? graph.edges ?? []) {
    console.log(\`EDGE \${edge.source} -> \${edge.target}\`);
  }
  const mutation = process.env.GRAPHIFY_FAKE_QUERY_MUTATION;
  const repository = process.env.GRAPHIFY_FAKE_REPOSITORY_ROOT;
  if (mutation === "worktree") {
    writeFileSync(
      join(repository, "src", "stable.ts"),
      "export const stable = 'concurrent';\\n",
    );
  } else if (mutation === "ignore") {
    writeFileSync(join(repository, ".gitignore"), "/src/stable.ts\\n");
  } else if (mutation === "head") {
    execFileSync(
      "git",
      ["commit", "--allow-empty", "-m", "concurrent query change"],
      { cwd: repository },
    );
  } else if (mutation === "merge-base") {
    execFileSync(
      "git",
      ["update-ref", "refs/remotes/origin/main", "HEAD"],
      { cwd: repository },
    );
  } else if (mutation === "relationships") {
    execFileSync("git", ["rm", "--cached", "src/unindexed.txt"], {
      cwd: repository,
    });
  }
  process.exit(0);
}
console.error("unexpected fake graphify invocation", args);
process.exit(2);
`,
  );
  chmodSync(executable, 0o755);
  return executable;
}

function writeFakeGraph(
  repository,
  folder = mkdtempSync(join(tmpdir(), "foundry-fake-graph-")),
) {
  const canonicalRepository = git(repository, "rev-parse", "--show-toplevel");
  const graph = join(folder, "graph.json");
  writeFileSync(
    graph,
    JSON.stringify({
      directed: true,
      multigraph: false,
      graph: {},
      nodes: [
        {
          id: "stable",
          label: "Stable",
          source_file: join(canonicalRepository, "src", "stable.ts"),
          source_location: "L1",
        },
        {
          id: "changed",
          label: "Changed",
          source_file: join(canonicalRepository, "src", "changed.ts"),
          source_location: "L1",
        },
      ],
      links: [
        {
          source: "stable",
          target: "changed",
          relation: "imports",
          source_file: join(canonicalRepository, "src", "stable.ts"),
        },
        {
          source: "stable",
          target: "external",
          relation: "imports",
          source_file: join(canonicalRepository, "src", "stable.ts"),
        },
      ],
    }),
  );
  return graph;
}

function runIndex(repository, arguments_, options = {}) {
  const cache =
    options.cache ?? mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
  const graphify = options.graphify ?? sharedFakeGraphify();
  const graph = options.graph ?? writeFakeGraph(repository);
  try {
    return {
      status: 0,
      output: execFileSync(
        process.execPath,
        [graphifyIndexScript, ...arguments_],
        {
          cwd: repository,
          encoding: "utf8",
          env: {
            ...process.env,
            GRAPHIFY_BIN: graphify,
            GRAPHIFY_FAKE_GRAPH: graph,
            GRAPHIFY_FAKE_REPOSITORY_ROOT: git(
              repository,
              "rev-parse",
              "--show-toplevel",
            ),
            GRAPHIFY_FAKE_MUTATE_REPOSITORY: options.mutateRepository
              ? "1"
              : "0",
            GRAPHIFY_FAKE_WARNING:
              typeof options.warning === "string"
                ? options.warning
                : options.warning
                  ? "1"
                  : "0",
            GRAPHIFY_FAKE_DELAY_MS: String(options.delayMs ?? 0),
            GRAPHIFY_FAKE_REPLACE_LOCK: options.replaceLock ? "1" : "0",
            GRAPHIFY_FAKE_EXPECTED_SOURCES: JSON.stringify(
              options.expectedSources ?? {},
            ),
            GRAPHIFY_FAKE_QUERY_MUTATION:
              options.queryMutation ?? "",
            GRAPHIFY_INDEX_CACHE_DIR: cache,
            ...options.env,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
      cache,
    };
  } catch (error) {
    return {
      status: error.status,
      output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
      cache,
    };
  }
}

function runIndexAsync(repository, arguments_, options) {
  return new Promise((resolveResult) => {
    const child = spawn(
      process.execPath,
      [graphifyIndexScript, ...arguments_],
      {
        cwd: repository,
        env: {
          ...process.env,
          GRAPHIFY_BIN: options.graphify,
          GRAPHIFY_FAKE_GRAPH: options.graph,
          GRAPHIFY_FAKE_REPOSITORY_ROOT: git(
            repository,
            "rev-parse",
            "--show-toplevel",
          ),
          GRAPHIFY_FAKE_MUTATE_REPOSITORY: "0",
          GRAPHIFY_FAKE_WARNING: "0",
          GRAPHIFY_FAKE_DELAY_MS: String(options.delayMs ?? 0),
          GRAPHIFY_FAKE_REPLACE_LOCK: "0",
          GRAPHIFY_FAKE_EXPECTED_SOURCES: "{}",
          GRAPHIFY_FAKE_QUERY_MUTATION:
            options.queryMutation ?? "",
          GRAPHIFY_INDEX_CACHE_DIR: options.cache,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("close", (status) => {
      resolveResult({ status, output });
    });
  });
}

describe("commit-pinned Graphify index", () => {
  it("excludes installation-owned editorial data without excluding installation source", () => {
    expect(
      isGraphifyIgnored("apps/reference-site/foundry/published-site.json"),
    ).toBe(true);
    expect(
      isGraphifyIgnored("apps/reference-site/foundry/site-definition.ts"),
    ).toBe(false);
  });

  it("excludes every tracked Site Definition JSON file from code extraction", () => {
    // Graphify gets no nodes from Site Definition JSON. One such file that is
    // not ignored stops every refresh.
    const siteDefinitions = execFileSync(
      "git",
      ["ls-files", "-z", "--", "*.json"],
      { cwd: repositoryRoot, encoding: "utf8" },
    )
      .split("\0")
      .filter((path) => path.length > 0)
      .filter(isSiteDefinitionJson);

    expect(siteDefinitions.length).toBeGreaterThan(0);
    expect(siteDefinitions.filter((path) => !isGraphifyIgnored(path))).toEqual(
      [],
    );
  });

  it("excludes the data-only MCP evidence manifest from code extraction", () => {
    const ignoredPaths = readFileSync(
      join(repositoryRoot, ".graphifyignore"),
      "utf8",
    )
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    expect(ignoredPaths).toContain(
      "/docs/mcp/evidence/conformance-manifest.json",
    );
  });

  it("publishes an immutable snapshot for the exact current main commit", () => {
    const { root, main } = createRepository();
    const result = runIndex(root, ["refresh"]);

    expect(result.status, result.output).toBe(0);
    const metadataPath = join(
      result.cache,
      "snapshots",
      main,
      "metadata.json",
    );
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    expect(metadata).toMatchObject({
      schemaVersion: "foundry.graphify-index/v1",
      commitSha: main,
      graphifyVersion: "graphify 9.9.9-test",
      scope: "code",
    });
    const graph = JSON.parse(
      readFileSync(
        join(result.cache, "snapshots", main, "graphify-out", "graph.json"),
        "utf8",
      ),
    );
    expect(graph.nodes).toContainEqual(
      expect.objectContaining({
        id: "stable",
        source_file: "src/stable.ts",
      }),
    );
  });

  it("extracts exact commit-tree bytes despite export attributes", () => {
    const { root } = createRepository();
    writeFileSync(
      join(root, ".gitattributes"),
      "src/stable.ts export-subst\nsrc/changed.ts export-ignore\n",
    );
    writeFileSync(
      join(root, "src", "stable.ts"),
      "export const commit = '$Format:%H$';\n",
    );
    writeFileSync(
      join(root, "src", "changed.ts"),
      "export const exportIgnored = true;\n",
    );
    writeFileSync(join(root, "src", "tool.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(root, "src", "tool.sh"), 0o755);
    symlinkSync("stable.ts", join(root, "src", "stable-link"));
    const main = commitAll(root, "add export attributes");
    git(root, "update-ref", "refs/remotes/origin/main", main);

    const result = runIndex(root, ["refresh"], {
      expectedSources: {
        "src/stable.ts": execFileSync(
          "git",
          ["show", `${main}:src/stable.ts`],
          { cwd: root },
        ).toString("base64"),
        "src/changed.ts": execFileSync(
          "git",
          ["show", `${main}:src/changed.ts`],
          { cwd: root },
        ).toString("base64"),
        "src/tool.sh": {
          base64: execFileSync(
            "git",
            ["show", `${main}:src/tool.sh`],
            { cwd: root },
          ).toString("base64"),
          executable: true,
        },
        "src/stable-link": { symlink: "stable.ts" },
      },
    });

    expect(result.status, result.output).toBe(0);
  });

  it("stores a credential-free repository identity across remote credential rotation", () => {
    const { root, main } = createRepository();
    git(
      root,
      "remote",
      "set-url",
      "origin",
      "https://automation:initial-secret@example.test/foundry/cms.git",
    );

    const result = runIndex(root, ["refresh"]);
    expect(result.status, result.output).toBe(0);
    const metadata = JSON.parse(
      readFileSync(
        join(result.cache, "snapshots", main, "metadata.json"),
        "utf8",
      ),
    );
    expect(metadata.repository).toBe(
      "remote:example.test/foundry/cms",
    );
    expect(JSON.stringify(metadata)).not.toContain("initial-secret");

    git(
      root,
      "remote",
      "set-url",
      "origin",
      "git@example.test:foundry/cms.git",
    );
    const scpStatus = runIndex(root, ["status"], { cache: result.cache });

    expect(scpStatus.status, scpStatus.output).toBe(0);
    expect(scpStatus.output).toContain("Graph snapshot: verified (code)");

    git(
      root,
      "remote",
      "set-url",
      "origin",
      "ssh://git@example.test:22/foundry/cms.git",
    );
    const sshStatus = runIndex(root, ["status"], { cache: result.cache });

    expect(sshStatus.status, sshStatus.output).toBe(0);
    expect(sshStatus.output).toContain("Graph snapshot: verified (code)");
  });

  it("treats local-path and file URL remotes as the same repository", () => {
    const { root } = createRepository();
    const result = runIndex(root, ["refresh"]);
    expect(result.status, result.output).toBe(0);

    git(
      root,
      "remote",
      "set-url",
      "origin",
      pathToFileURL(root).href,
    );
    const status = runIndex(root, ["status"], { cache: result.cache });

    expect(status.status, status.output).toBe(0);
    expect(status.output).toContain("Graph snapshot: verified (code)");
  });

  it("uses the branch merge-base snapshot and excludes branch-modified files", () => {
    const { root, main, cache, graphify, graph } =
      createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "changed.ts"), "export const changed = 2;\n");
    commitAll(root, "change indexed source");

    const result = runIndex(root, ["query", "stable changed"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(`Graph base: ${main}`);
    expect(result.output).toContain("Branch-modified files excluded: 1");
    expect(result.output).toContain("NODE Stable");
    expect(result.output).not.toContain("NODE Changed");
  });

  it.each([
    "worktree",
    "ignore",
    "head",
    "merge-base",
    "relationships",
  ])(
    "emits no query output when %s state changes during Graphify",
    (queryMutation) => {
      // The base commit holds src/unindexed.txt for the relationships row.
      const { root, cache, graphify, graph } = createRefreshedRepository();
      git(root, "checkout", "-b", "feature");
      if (queryMutation === "merge-base") {
        writeFileSync(
          join(root, "src", "feature.ts"),
          "export const feature = true;\n",
        );
        commitAll(root, "feature commit");
      } else if (queryMutation === "relationships") {
        writeFileSync(join(root, "src", "unindexed.txt"), "modified\n");
      }

      const result = runIndex(root, ["query", "stable"], {
        cache,
        graphify,
        graph,
        queryMutation,
      });

      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        "Repository state changed while Graphify was querying",
      );
      expect(result.output).not.toContain("Graph base:");
      expect(result.output).not.toContain("NODE Stable");
    },
  );

  it("reads each Git state once per check in one refresh and one query (#356)", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const graphify = createFakeGraphify();
    const graph = writeFakeGraph(root);
    const refreshTrace = createTraceFile();
    const refreshed = runIndex(root, ["refresh"], {
      cache,
      graphify,
      graph,
      env: { GIT_TRACE2_EVENT: refreshTrace },
    });
    expect(refreshed.status, refreshed.output).toBe(0);
    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "changed.ts"), "export const changed = 2;\n");
    commitAll(root, "change indexed source");
    const queryTrace = createTraceFile();
    const queried = runIndex(root, ["query", "stable changed"], {
      cache,
      graphify,
      graph,
      env: { GIT_TRACE2_EVENT: queryTrace },
    });
    expect(queried.status, queried.output).toBe(0);
    expect(queried.output).toContain("Branch-modified files excluded: 1");

    // A commit never changes, so the refresh reads each commit's file list
    // and tree once.
    const refresh = countGitCommands(refreshTrace);
    const commitReads = [...refresh].filter(([command]) =>
      /^(?:ls-tree|rev-parse <commit>\^\{tree\})/u.test(command),
    );
    expect(commitReads.length).toBeGreaterThan(0);
    for (const [command, count] of commitReads) {
      expect(count, command).toBe(1);
    }

    // The query reads the branch state once before Graphify runs and once
    // after, to fail closed when the state changed. No read runs more often.
    const query = countGitCommands(queryTrace);
    for (const [command, count] of query) {
      expect(count, command).toBeLessThanOrEqual(2);
    }
    for (const command of [
      "rev-parse HEAD",
      "merge-base HEAD refs/remotes/origin/main",
      "ls-files --others --exclude-standard -z",
    ]) {
      expect(query.get(command), command).toBe(2);
    }

    // Before #356, the refresh started 40 Git processes and the query 31.
    // After #356, the refresh starts 32 and the query 19. A change may lower
    // these counts, but never raise them.
    expect(totalCount(refresh)).toBeLessThanOrEqual(32);
    expect(totalCount(query)).toBeLessThanOrEqual(19);
  });

  it("works in a repository whose root path holds a line break (#356)", () => {
    // Git prints the root and common directory paths without escaping, so
    // each path is read in its own Git process.
    const { root, main } = createRepository(
      join(mkdtempSync(join(tmpdir(), "foundry-graphify-parent-")), "repo\nroot"),
    );
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const graphify = createFakeGraphify();
    const graph = writeFakeGraph(root);
    const refreshed = runIndex(root, ["refresh"], { cache, graphify, graph });
    expect(refreshed.status, refreshed.output).toBe(0);

    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "changed.ts"), "export const changed = 2;\n");
    commitAll(root, "change indexed source");
    const queried = runIndex(root, ["query", "stable changed"], {
      cache,
      graphify,
      graph,
    });
    expect(queried.status, queried.output).toBe(0);
    expect(queried.output).toContain(`Graph base: ${main}`);
    expect(queried.output).toContain("Branch-modified files excluded: 1");

    const status = runIndex(root, ["status"], { cache, graphify, graph });
    expect(status.status, status.output).toBe(0);
    expect(status.output).toContain("Graph snapshot: verified (code)");
  });

  it("excludes staged and unstaged files before querying", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "stable.ts"), "export const stable = false;\n");
    writeFileSync(join(root, "src", "changed.ts"), "export const changed = 2;\n");
    git(root, "add", "src/changed.ts");

    const result = runIndex(root, ["query", "stable changed"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Branch-modified files excluded: 2");
    expect(result.output).not.toContain("NODE Stable");
    expect(result.output).not.toContain("NODE Changed");
  });

  it("excludes both sides of committed and staged renames", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    git(root, "mv", "src/stable.ts", "src/stable-renamed.ts");
    commitAll(root, "rename stable source");
    git(root, "mv", "src/changed.ts", "src/changed-renamed.ts");

    const result = runIndex(root, ["query", "stable changed"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Branch-modified files excluded: 4");
    expect(result.output).not.toContain("NODE Stable");
    expect(result.output).not.toContain("NODE Changed");
  });

  it("drops all relationships when branch changes can affect module resolution", () => {
    // The base commit holds tsconfig.json with the "src/*" path.
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["other/*"] } } }),
    );

    const result = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Graph relationships excluded");
    expect(result.output).toContain("NODE Stable");
    expect(result.output).not.toContain("EDGE stable -> changed");
  });

  it.each([".graphifyignore", "src/.gitignore"])(
    "fails closed when branch ignore rules differ at %s",
    (ignorePath) => {
      const { root, cache, graphify, graph } = createRefreshedRepository();

      git(root, "checkout", "-b", "feature");
      writeFileSync(join(root, ignorePath), "/stable.ts\n");

      const query = runIndex(root, ["query", "stable"], {
        cache,
        graphify,
        graph,
      });
      const status = runIndex(root, ["status"], {
        cache,
        graphify,
        graph,
      });

      expect(query.status).not.toBe(0);
      expect(query.output).toContain(
        "Graph snapshot is unavailable because branch ignore rules changed",
      );
      expect(status.status).not.toBe(0);
      expect(status.output).toContain(
        "Graph snapshot is unavailable because branch ignore rules changed",
      );
    },
  );

  it("fails closed when an untracked ignore file hides itself", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(
      join(root, ".gitignore"),
      ".gitignore\n.graphifyignore\n",
    );
    writeFileSync(join(root, ".graphifyignore"), "/src/stable.ts\n");
    expect(git(root, "status", "--porcelain")).toBe("");

    const query = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });
    const status = runIndex(root, ["status"], {
      cache,
      graphify,
      graph,
    });

    expect(query.status).not.toBe(0);
    expect(query.output).toContain(".gitignore");
    expect(query.output).toContain(".graphifyignore");
    expect(status.status).not.toBe(0);
    expect(status.output).toContain(
      "Graph snapshot is unavailable because branch ignore rules changed",
    );
  });

  it("reports status unavailable when the Graphify executable cannot start", () => {
    const { root, cache } = createRefreshedRepository();

    const status = runIndex(root, ["status"], {
      cache,
      env: { GRAPHIFY_BIN: "/definitely/missing/graphify" },
    });

    expect(status.status).not.toBe(0);
    expect(status.output).toContain(
      "Graphify is not installed or did not report its version",
    );
    expect(status.output).not.toContain("Graph snapshot: verified");
  });

  it("drops all relationships when an added file can become a resolution target", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "new-target.ts"), "export const target = 1;\n");

    const result = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Graph relationships excluded");
    expect(result.output).toContain("src/new-target.ts");
    expect(result.output).not.toContain("EDGE stable -> changed");
  });

  it("drops all relationships when an extended JSON config changes", () => {
    // The base commit holds config/aliases.json with the "src/*" path.
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(
      join(root, "config", "aliases.json"),
      JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["other/*"] } } }),
    );

    const result = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Graph relationships excluded");
    expect(result.output).toContain("config/aliases.json");
    expect(result.output).not.toContain("EDGE stable -> external");
  });

  it("drops unrelated relationships when only an indexed source changes", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "changed.ts"), "export const changed = 2;\n");

    const result = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Graph relationships excluded");
    expect(result.output).toContain("src/changed.ts");
    expect(result.output).not.toContain("EDGE stable -> external");
  });

  it("fails closed when a branch has integrated main without a matching snapshot", () => {
    const { root, cache, graphify, graph } = createRefreshedRepository();

    git(root, "checkout", "-b", "feature");
    git(root, "checkout", "main");
    writeFileSync(join(root, "src", "new-main.ts"), "export const main = 2;\n");
    const newMain = commitAll(root, "advance main");
    git(root, "update-ref", "refs/remotes/origin/main", newMain);
    git(root, "checkout", "feature");
    git(root, "merge", "--no-edit", "main");

    const result = runIndex(root, ["query", "stable"], {
      cache,
      graphify,
      graph,
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      `No immutable Graphify snapshot exists for branch base ${newMain}`,
    );
  });

  it("rejects a snapshot whose graph no longer matches its metadata hash", () => {
    const { root, main, cache } = createRefreshedRepository();
    writeFileSync(
      join(
        cache,
        "snapshots",
        main,
        "graphify-out",
        "graph.json",
      ),
      '{"nodes":[],"links":[]}',
    );

    const query = runIndex(root, ["query", "stable"], { cache });

    expect(query.status).not.toBe(0);
    expect(query.output).toContain("Graph snapshot integrity check failed");
  });

  it("rejects snapshot source-path metadata that is not repository-relative", () => {
    const { root, main, cache } = createRefreshedRepository();
    const metadataPath = join(
      cache,
      "snapshots",
      main,
      "metadata.json",
    );
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
    metadata.sourcePathFormat = "absolute";
    writeFileSync(metadataPath, JSON.stringify(metadata));

    const query = runIndex(root, ["query", "stable"], { cache });

    expect(query.status).not.toBe(0);
    expect(query.output).toContain("Graph snapshot integrity check failed");
  });

  it("rejects a successful extractor process that emits an empty graph", () => {
    const { root } = createRepository();
    const emptyGraph = join(
      mkdtempSync(join(tmpdir(), "foundry-empty-graph-")),
      "graph.json",
    );
    writeFileSync(
      emptyGraph,
      JSON.stringify({
        directed: true,
        multigraph: false,
        graph: {},
        nodes: [],
        links: [],
      }),
    );

    const result = runIndex(root, ["refresh"], { graph: emptyGraph });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graphify produced an invalid or empty graph",
    );
  });

  it("rejects a successful extractor process that reports partial extraction", () => {
    const { root, main } = createRepository();
    const result = runIndex(root, ["refresh"], { warning: true });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graphify extraction reported incomplete results",
    );
    expect(result.output).toContain("warning: worker failed");
    expect(
      existsSync(join(result.cache, "snapshots", main)),
    ).toBe(false);
  });

  it("rejects a successful extractor process that reports zero-node sources", () => {
    const { root, main } = createRepository();
    const result = runIndex(root, ["refresh"], {
      warning: "zero-nodes",
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graphify extraction reported incomplete results",
    );
    expect(result.output).toContain("produced zero nodes");
    expect(
      existsSync(join(result.cache, "snapshots", main)),
    ).toBe(false);
  });

  it.each([
    ["an incomplete directory scan", "scan-failure"],
    ["a failed registered resolver", "resolver-failure"],
  ])("rejects %s reported by Graphify", (_label, warning) => {
    const { root, main } = createRepository();

    const result = runIndex(root, ["refresh"], { warning });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graphify extraction reported incomplete results",
    );
    expect(
      existsSync(join(result.cache, "snapshots", main)),
    ).toBe(false);
  });

  it("accepts non-warning stderr that describes a recovered resolution failure", () => {
    const { root } = createRepository();

    const result = runIndex(root, ["refresh"], {
      warning: "non-warning-resolution",
    });

    expect(result.status, result.output).toBe(0);
  });

  it("retains active and recent snapshots while pruning older cache entries", () => {
    const { root, main } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const snapshots = join(cache, "snapshots");
    mkdirSync(snapshots, { recursive: true });
    for (let index = 0; index < 24; index += 1) {
      const commitSha = index.toString(16).padStart(40, "0");
      const directory = join(snapshots, commitSha);
      mkdirSync(directory);
      writeFileSync(
        join(directory, "metadata.json"),
        JSON.stringify({
          generatedAt: new Date(index * 1_000).toISOString(),
        }),
      );
    }
    writeFileSync(
      join(cache, "gc-candidates.json"),
      JSON.stringify({
        schemaVersion: "foundry.graphify-index/v1",
        candidates: Object.fromEntries(
          Array.from({ length: 24 }, (_, index) => [
            index.toString(16).padStart(40, "0"),
            new Date(0).toISOString(),
          ]),
        ),
      }),
    );

    const result = runIndex(root, ["refresh"], { cache });

    expect(result.status, result.output).toBe(0);
    const retained = readdirSync(snapshots);
    expect(retained).toContain(main);
    expect(retained.length).toBe(20);
    expect(retained).not.toContain("0".repeat(40));
  });

  it("marks inactive overflow snapshots before deleting them on a later refresh", () => {
    const { root, main } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const snapshots = join(cache, "snapshots");
    mkdirSync(snapshots, { recursive: true });
    for (let index = 0; index < 24; index += 1) {
      const directory = join(
        snapshots,
        index.toString(16).padStart(40, "0"),
      );
      mkdirSync(directory);
      writeFileSync(
        join(directory, "metadata.json"),
        JSON.stringify({
          generatedAt: new Date(index * 1_000).toISOString(),
        }),
      );
    }

    const result = runIndex(root, ["refresh"], { cache });

    expect(result.status, result.output).toBe(0);
    expect(readdirSync(snapshots)).toHaveLength(25);
    expect(readdirSync(snapshots)).toContain(main);
    const gcState = JSON.parse(
      readFileSync(join(cache, "gc-candidates.json"), "utf8"),
    );
    expect(Object.keys(gcState.candidates)).toHaveLength(5);
  });

  it("preserves an older snapshot used as an active worktree merge base", () => {
    const { root, main: oldMain } = createRepository();
    const featureWorktree = mkdtempSync(
      join(tmpdir(), "foundry-graphify-worktree-"),
    );
    git(root, "worktree", "add", "-b", "feature", featureWorktree, oldMain);
    writeFileSync(join(root, "src", "main-only.ts"), "export const main = 2;\n");
    const newMain = commitAll(root, "advance main");
    git(root, "update-ref", "refs/remotes/origin/main", newMain);

    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const snapshots = join(cache, "snapshots");
    mkdirSync(snapshots, { recursive: true });
    const oldSnapshot = join(snapshots, oldMain);
    mkdirSync(oldSnapshot);
    writeFileSync(
      join(oldSnapshot, "metadata.json"),
      JSON.stringify({ generatedAt: new Date(0).toISOString() }),
    );
    for (let index = 1; index <= 24; index += 1) {
      const directory = join(
        snapshots,
        index.toString(16).padStart(40, "0"),
      );
      mkdirSync(directory);
      writeFileSync(
        join(directory, "metadata.json"),
        JSON.stringify({
          generatedAt: new Date(index * 1_000).toISOString(),
        }),
      );
    }
    writeFileSync(
      join(cache, "gc-candidates.json"),
      JSON.stringify({
        schemaVersion: "foundry.graphify-index/v1",
        candidates: {
          [oldMain]: new Date(0).toISOString(),
          ...Object.fromEntries(
            Array.from({ length: 24 }, (_, index) => [
              (index + 1).toString(16).padStart(40, "0"),
              new Date(0).toISOString(),
            ]),
          ),
        },
      }),
    );

    const result = runIndex(root, ["refresh"], { cache });

    expect(result.status, result.output).toBe(0);
    const retained = readdirSync(snapshots);
    expect(retained).toContain(newMain);
    expect(retained).toContain(oldMain);
    expect(retained.length).toBe(21);
  });

  it("refuses to refresh from a feature branch or a dirty main worktree", () => {
    const { root } = createRepository();
    git(root, "checkout", "-b", "feature");
    writeFileSync(join(root, "src", "feature.ts"), "export const feature = true;\n");
    commitAll(root, "advance feature");
    const featureResult = runIndex(root, ["refresh"]);
    expect(featureResult.status).not.toBe(0);
    expect(featureResult.output).toContain(
      "Graph snapshots can only be refreshed at the exact origin/main commit",
    );

    git(root, "checkout", "main");
    writeFileSync(join(root, "src", "stable.ts"), "export const stable = false;\n");
    const dirtyResult = runIndex(root, ["refresh"]);
    expect(dirtyResult.status).not.toBe(0);
    expect(dirtyResult.output).toContain(
      "Graph snapshots require a clean main worktree",
    );
  });

  it("refuses publication if the main worktree changes during extraction", () => {
    const { root, main } = createRepository();
    const result = runIndex(root, ["refresh"], {
      mutateRepository: true,
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graph snapshots require a clean main worktree",
    );
    expect(
      existsSync(join(result.cache, "snapshots", main)),
    ).toBe(false);
  });

  it("reclaims a dead refresh lock but preserves a live owner's lock", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    setRefreshLock(root, {
      pid: 999_999,
      hostname: hostname(),
      startedAt: new Date(0).toISOString(),
    });

    const reclaimed = runIndex(root, ["refresh"], { cache });
    expect(reclaimed.status, reclaimed.output).toBe(0);
    expect(getRefreshLock(root)).toBeNull();

    const liveCache = mkdtempSync(
      join(tmpdir(), "foundry-graphify-cache-"),
    );
    const liveOid = setRefreshLock(root, {
      pid: process.pid,
      hostname: hostname(),
      startedAt: new Date().toISOString(),
    });

    const blocked = runIndex(root, ["refresh"], { cache: liveCache });
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain(
      "Another Graphify refresh is already running",
    );
    expect(getRefreshLock(root)).toBe(liveOid);
  });

  // A lock owner that cannot be read, or has no valid start time, may
  // belong to a live refresh. The refresher must not take the lock over.
  function expectRefreshFailsOnInvalidLockOwner(root, lockOid) {
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));

    const result = runIndex(root, ["refresh"], { cache });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      `The Graphify refresh lock ${refreshLockRef} has an unreadable owner.`,
    );
    expect(result.output).toContain(`git update-ref -d ${refreshLockRef}`);
    expect(getRefreshLock(root)).toBe(lockOid);
  }

  it("fails closed when the refresh lock owner is not valid JSON", () => {
    const { root } = createRepository();
    const lockOid = writeBlob(root, "not JSON");
    git(root, "update-ref", refreshLockRef, lockOid);

    expectRefreshFailsOnInvalidLockOwner(root, lockOid);
  });

  it.each([
    ["no startedAt", { pid: 999_999, hostname: hostname() }],
    [
      "a startedAt that is not a date",
      { pid: 999_999, hostname: hostname(), startedAt: "not a date" },
    ],
    [
      "a number as startedAt",
      { pid: 999_999, hostname: hostname(), startedAt: 0 },
    ],
    ["null as the owner", null],
    // Date.parse accepts these, but the script never writes them. Only the
    // exact form of Date.prototype.toISOString is a valid start time.
    ...["1", "0", "2026-12-14", "Thu Jan 01 1970"].map((startedAt) => [
      `the loose startedAt "${startedAt}"`,
      { pid: 999_999, hostname: hostname(), startedAt },
    ]),
  ])("fails closed when the refresh lock owner has %s", (_case, owner) => {
    const { root } = createRepository();
    const lockOid = setRefreshLock(root, owner);

    expectRefreshFailsOnInvalidLockOwner(root, lockOid);
  });

  // The lock ref points at a commit, not a blob, so "git cat-file blob"
  // fails. This stands in for any failed read of the owner.
  it("fails closed when Git cannot read the refresh lock owner", () => {
    const { root } = createRepository();
    const lockOid = git(root, "rev-parse", "HEAD");
    git(root, "update-ref", refreshLockRef, lockOid);

    expectRefreshFailsOnInvalidLockOwner(root, lockOid);
  });

  it("releases the refresh lock when temporary source setup fails", () => {
    const { root } = createRepository();
    const invalidTemporaryDirectory = join(
      mkdtempSync(join(tmpdir(), "foundry-graphify-invalid-tmp-")),
      "not-a-directory",
    );
    writeFileSync(invalidTemporaryDirectory, "not a directory\n");

    const result = runIndex(root, ["refresh"], {
      env: { TMPDIR: invalidTemporaryDirectory },
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("ENOTDIR");
    expect(getRefreshLock(root)).toBeNull();
  });

  it("releases the refresh lock when temporary source cleanup fails", () => {
    const { root } = createRepository();
    const preload = join(
      mkdtempSync(join(tmpdir(), "foundry-graphify-fs-hook-")),
      "fail-source-cleanup.cjs",
    );
    writeFileSync(
      preload,
      `const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const originalRmSync = fs.rmSync;
fs.rmSync = (path, options) => {
  if (String(path).includes("foundry-graphify-source-")) {
    throw new Error("simulated temporary source cleanup failure");
  }
  return originalRmSync(path, options);
};
syncBuiltinESMExports();
`,
    );

    const result = runIndex(root, ["refresh"], {
      env: {
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${preload}`]
          .filter(Boolean)
          .join(" "),
      },
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "simulated temporary source cleanup failure",
    );
    expect(getRefreshLock(root)).toBeNull();
  });

  it("bounds locks owned by an unverifiable hostname", () => {
    const { root } = createRepository();
    const staleCache = mkdtempSync(
      join(tmpdir(), "foundry-graphify-cache-"),
    );
    setRefreshLock(root, {
      pid: process.pid,
      hostname: `${hostname()}-before-rename`,
      startedAt: new Date(0).toISOString(),
    });

    const reclaimed = runIndex(root, ["refresh"], {
      cache: staleCache,
    });
    expect(reclaimed.status, reclaimed.output).toBe(0);
    expect(getRefreshLock(root)).toBeNull();

    const recentCache = mkdtempSync(
      join(tmpdir(), "foundry-graphify-cache-"),
    );
    const recentOid = setRefreshLock(root, {
      pid: 999_999,
      hostname: `${hostname()}-other`,
      startedAt: new Date().toISOString(),
    });

    const blocked = runIndex(root, ["refresh"], {
      cache: recentCache,
    });
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain(
      "Another Graphify refresh is already running",
    );
    expect(getRefreshLock(root)).toBe(recentOid);
  });

  it("reclaims an expired same-host lock even when its PID exists", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    setRefreshLock(root, {
      pid: process.pid,
      hostname: hostname(),
      startedAt: new Date(0).toISOString(),
    });

    const result = runIndex(root, ["refresh"], { cache });

    expect(result.status, result.output).toBe(0);
    expect(getRefreshLock(root)).toBeNull();
  });

  // No other refresher holds or changed the lock, so trying again cannot
  // help. Each try also waits for Git's ref lock timeout. The refresher
  // stops after maximumUnchangedLockFailures tries, not after
  // maximumRefreshLockRetries tries (#340).
  it("fails closed when Git cannot update the refresh lock ref", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const trace = createTraceFile();
    writeStaleRefLock(root);

    const result = runIndex(root, ["refresh"], {
      cache,
      env: { GIT_TRACE2_EVENT: trace },
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Could not atomically acquire the Graphify refresh lock",
    );
    expect(result.output).toContain("cannot lock ref");
    expect(countRefreshLockUpdates(trace)).toBe(3);
    expect(getRefreshLock(root)).toBeNull();
  });

  it("fails closed when Git cannot update an expired refresh lock ref", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const trace = createTraceFile();
    const expiredOid = setRefreshLock(root, expiredOwner());
    writeStaleRefLock(root);

    const result = runIndex(root, ["refresh"], {
      cache,
      env: { GIT_TRACE2_EVENT: trace },
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Could not atomically reclaim the Graphify refresh lock",
    );
    expect(result.output).toContain("cannot lock ref");
    expect(countRefreshLockUpdates(trace)).toBe(3);
    expect(getRefreshLock(root)).toBe(expiredOid);
  });

  // Another refresher creates the lock between this refresher's read and
  // its compare-and-swap. This refresher must read the lock again and report
  // the other refresh. It must not fail on its lost update.
  it("looks again after another refresher wins the race for a new lock", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const otherOwnerOid = writeLockOwner(root, liveOwner());
    const hook = installLockUpdateHook([{ fail: true, write: otherOwnerOid }]);

    const result = runIndex(root, ["refresh"], { cache, env: hook.env });

    expect(hook.preparedUpdates()).toBe(1);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Another Graphify refresh is already running",
    );
    expect(getRefreshLock(root)).toBe(otherOwnerOid);
  });

  // Another refresher reclaims an expired lock between this refresher's read
  // and its compare-and-swap. This refresher must read the lock again and
  // report the other refresh. It must not fail on its lost update.
  it("looks again after another refresher wins the race for an expired lock", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    setRefreshLock(root, expiredOwner());
    const otherOwnerOid = writeLockOwner(root, liveOwner());
    const hook = installLockUpdateHook([{ fail: true, write: otherOwnerOid }]);

    const result = runIndex(root, ["refresh"], { cache, env: hook.env });

    expect(hook.preparedUpdates()).toBe(1);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Another Graphify refresh is already running",
    );
    expect(getRefreshLock(root)).toBe(otherOwnerOid);
  });

  // Two tries fail with the lock unchanged. The third fails because another
  // refresher replaced the expired lock with a second expired lock. That
  // change starts the count of unchanged failures again, so two more
  // unchanged failures do not stop this refresher. Its sixth try reclaims
  // the lock, and the refresh runs.
  it("counts only consecutive unchanged lock failures", () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    setRefreshLock(root, expiredOwner());
    const secondExpiredOid = writeLockOwner(root, {
      ...expiredOwner(),
      pid: 999_998,
    });
    const hook = installLockUpdateHook([
      { fail: true },
      { fail: true },
      { fail: true, write: secondExpiredOid },
      { fail: true },
      { fail: true },
    ]);

    const result = runIndex(root, ["refresh"], { cache, env: hook.env });

    expect(result.status, result.output).toBe(0);
    expect(hook.preparedUpdates()).toBeGreaterThanOrEqual(6);
    expect(getRefreshLock(root)).toBeNull();
  });

  it("fences a refresher that loses its lock during extraction", () => {
    const { root, main } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));

    const result = runIndex(root, ["refresh"], {
      cache,
      replaceLock: true,
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "Graphify refresh lock ownership was lost before publication",
    );
    expect(
      existsSync(join(cache, "snapshots", main)),
    ).toBe(false);
    expect(getRefreshLock(root)).not.toBeNull();
  });

  it("atomically serializes concurrent stale-lock reclamation", async () => {
    const { root } = createRepository();
    const cache = mkdtempSync(join(tmpdir(), "foundry-graphify-cache-"));
    const graphify = createFakeGraphify();
    const graph = writeFakeGraph(root);
    setRefreshLock(root, {
      pid: 999_999,
      hostname: hostname(),
      startedAt: new Date(0).toISOString(),
    });

    const results = await Promise.all([
      runIndexAsync(root, ["refresh"], {
        cache,
        graphify,
        graph,
        delayMs: 500,
      }),
      runIndexAsync(root, ["refresh"], {
        cache,
        graphify,
        graph,
        delayMs: 500,
      }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([0, 1]);
    expect(
      results.some((result) =>
        result.output.includes("Another Graphify refresh is already running"),
      ),
    ).toBe(true);
    expect(getRefreshLock(root)).toBeNull();
  });
});
