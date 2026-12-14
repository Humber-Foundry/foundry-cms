#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const schemaVersion = "foundry.graphify-index/v1";
const maximumQueryBudget = 3_000;
const defaultQueryBudget = 1_200;
const remoteRefreshLeaseMs = 4 * 60 * 60 * 1_000;
const recentSnapshotRetention = 20;
const snapshotGcGraceMs = 24 * 60 * 60 * 1_000;
const refreshLockRef = "refs/graphify/refresh-lock";
const maximumRefreshLockRetries = 20;
const maximumUnchangedLockFailures = 3;

function fail(message) {
  throw new Error(message);
}

function runGit(repositoryRoot, arguments_, options = {}) {
  return execFileSync("git", arguments_, {
    cwd: repositoryRoot,
    encoding: options.binary ? null : "utf8",
    input: options.input,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function gitText(repositoryRoot, ...arguments_) {
  return runGit(repositoryRoot, arguments_).trim();
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalRepositoryPath(path) {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Preserve an unusual literal percent sequence rather than rejecting it.
  }
  return decoded
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .replace(/\.git$/iu, "");
}

function canonicalLocalRepositoryIdentity(path, repositoryRoot) {
  const absolute = resolve(repositoryRoot, path);
  try {
    return `local:${realpathSync(absolute)}`;
  } catch {
    return `local:${absolute}`;
  }
}

function canonicalRepositoryIdentity(remote, repositoryRoot) {
  const value = remote.trim();
  if (/^[a-z]:[\\/]/iu.test(value)) {
    return canonicalLocalRepositoryIdentity(value, repositoryRoot);
  }
  try {
    const url = new URL(value);
    if (url.protocol === "file:") {
      return canonicalLocalRepositoryIdentity(
        fileURLToPath(url),
        repositoryRoot,
      );
    }
    if (url.hostname) {
      const host = url.hostname.toLowerCase();
      const port =
        url.protocol === "ssh:" && url.port === "22"
          ? ""
          : url.port
            ? `:${url.port}`
            : "";
      return `remote:${host}${port}/${canonicalRepositoryPath(url.pathname)}`;
    }
  } catch {
    // Fall through for SCP-like and local-path remotes.
  }
  const scpLike = value.match(
    /^(?:[^@\s/]+@)?(\[[^\]]+\]|[^:/\s]+):(.+)$/u,
  );
  if (scpLike) {
    return (
      `remote:${scpLike[1].toLowerCase()}/` +
      canonicalRepositoryPath(scpLike[2])
    );
  }
  return canonicalLocalRepositoryIdentity(value, repositoryRoot);
}

function repositoryContext() {
  // Git prints these paths without escaping, and a path can hold a line
  // break. So each path is read in its own Git process (#356).
  const repositoryRoot = gitText(process.cwd(), "rev-parse", "--show-toplevel");
  const commonGitDirectory = gitText(
    repositoryRoot,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  const cacheRoot = process.env.GRAPHIFY_INDEX_CACHE_DIR
    ? resolve(process.env.GRAPHIFY_INDEX_CACHE_DIR)
    : join(commonGitDirectory, "graphify-index");
  return {
    repositoryRoot,
    cacheRoot,
    repository: canonicalRepositoryIdentity(
      gitText(repositoryRoot, "remote", "get-url", "origin"),
      repositoryRoot,
    ),
  };
}

// Reads HEAD and origin/main now, in one Git process.
function readHeads(repositoryRoot) {
  const [head, originMain] = gitText(
    repositoryRoot,
    "rev-parse",
    "HEAD",
    "refs/remotes/origin/main",
  ).split("\n");
  return { head, originMain };
}

// The context with the HEAD and origin/main that refresh and status use.
function repositoryContextWithHeads() {
  const context = repositoryContext();
  return { ...context, ...readHeads(context.repositoryRoot) };
}

function snapshotDirectory(cacheRoot, commitSha) {
  return join(cacheRoot, "snapshots", commitSha);
}

function graphPath(snapshotRoot) {
  return join(snapshotRoot, "graphify-out", "graph.json");
}

// A full commit ID always names the same commit, tree, and files. So a run
// reads each of them from Git once (#356). A name such as HEAD can move, so
// it is never cached.
const commitReads = new Map();
const commitIdPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

function readCommitOnce(repositoryRoot, commitSha, kind, read) {
  if (!commitIdPattern.test(commitSha)) return read();
  const key = `${repositoryRoot}\0${commitSha}\0${kind}`;
  if (!commitReads.has(key)) commitReads.set(key, read());
  return commitReads.get(key);
}

// The commit's full file list from "git ls-tree -r -z --full-tree", as bytes.
function commitTreeListing(repositoryRoot, commitSha) {
  return readCommitOnce(repositoryRoot, commitSha, "ls-tree", () =>
    runGit(
      repositoryRoot,
      ["ls-tree", "-r", "-z", "--full-tree", commitSha],
      { binary: true },
    ),
  );
}

function commitTreeId(repositoryRoot, commitSha) {
  return readCommitOnce(repositoryRoot, commitSha, "tree", () =>
    gitText(repositoryRoot, "rev-parse", `${commitSha}^{tree}`),
  );
}

function manifestHash(repositoryRoot, commitSha) {
  return sha256(commitTreeListing(repositoryRoot, commitSha));
}

// Each record of the listing is "<mode> <type> <object>\t<path>".
function trackedPaths(repositoryRoot, commitSha) {
  return new Set(
    splitNullDelimited(
      commitTreeListing(repositoryRoot, commitSha).toString("utf8"),
    ).map((record) => {
      const tab = record.indexOf("\t");
      if (tab === -1) fail("Could not parse the pinned commit tree.");
      return record.slice(tab + 1);
    }),
  );
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    fail(`${label} is missing or invalid: ${path}`);
  }
}

function validateGraph(graph, path) {
  if (
    typeof graph !== "object" ||
    graph === null ||
    !Array.isArray(graph.nodes) ||
    graph.nodes.length === 0 ||
    (!Array.isArray(graph.links) && !Array.isArray(graph.edges))
  ) {
    fail(
      `Graphify produced an invalid or empty graph: ${path}. ` +
        "If AST extraction reported a permission error, rerun the refresh outside the sandbox.",
    );
  }
}

function validateSnapshot(
  context,
  commitSha,
  metadata,
  graphBytes,
  graph,
  graphFile,
) {
  if (
    metadata.schemaVersion !== schemaVersion ||
    metadata.ref !== "refs/remotes/origin/main" ||
    metadata.scope !== "code" ||
    metadata.sourcePathFormat !== "repository-relative" ||
    metadata.commitSha !== commitSha ||
    metadata.treeSha !== commitTreeId(context.repositoryRoot, commitSha) ||
    metadata.repository !== context.repository ||
    metadata.sourceManifestSha256 !==
      manifestHash(context.repositoryRoot, commitSha) ||
    metadata.graphSha256 !== sha256(graphBytes)
  ) {
    fail(`Graph snapshot integrity check failed for ${commitSha}`);
  }
  validateGraph(graph, graphFile);
  const tracked = trackedPaths(context.repositoryRoot, commitSha);
  for (const item of [
    ...graph.nodes,
    ...(graph.links ?? graph.edges),
  ]) {
    if (!item.source_file) continue;
    const source = repositoryRelativeSource(item.source_file);
    if (source === null || !tracked.has(source)) {
      fail(
        `Graph snapshot source path does not match ${commitSha}: ` +
          item.source_file,
      );
    }
  }
}

function verifySnapshot(context, commitSha) {
  const root = snapshotDirectory(context.cacheRoot, commitSha);
  const metadata = readJson(join(root, "metadata.json"), "Graph metadata");
  const graphFile = graphPath(root);
  const graphBytes = readFileSync(graphFile);
  const graph = readJson(graphFile, "Graph snapshot");
  validateSnapshot(
    context,
    commitSha,
    metadata,
    graphBytes,
    graph,
    graphFile,
  );
  return { root, metadata, graph };
}

function currentRefreshLock(repositoryRoot) {
  let oid;
  try {
    oid = gitText(
      repositoryRoot,
      "rev-parse",
      "--verify",
      "--quiet",
      refreshLockRef,
    );
  } catch {
    return null;
  }
  // owner is null when Git cannot read the owner blob or the blob is not
  // valid JSON.
  try {
    const owner = JSON.parse(
      runGit(repositoryRoot, ["cat-file", "blob", oid]),
    );
    return { oid, owner };
  } catch {
    return { oid, owner: null };
  }
}

// Returns the time the lock owner started, in milliseconds, or null when the
// owner cannot be read or has no valid start time. The only valid form is
// the one this script writes: the output of Date.prototype.toISOString.
// Date.parse also accepts loose forms such as "1" or "2026-12-14", so they
// are refused here.
function refreshLockStartTime(owner) {
  const value = owner?.startedAt;
  if (typeof value !== "string") return null;
  const startedAt = Date.parse(value);
  if (!Number.isFinite(startedAt)) return null;
  return new Date(startedAt).toISOString() === value ? startedAt : null;
}

function writeLockOwner(repositoryRoot, owner) {
  return runGit(
    repositoryRoot,
    ["hash-object", "-w", "--stdin"],
    { input: JSON.stringify(owner) },
  ).trim();
}

function zeroObjectId(repositoryRoot) {
  const length =
    gitText(repositoryRoot, "rev-parse", "--show-object-format") ===
    "sha256"
      ? 64
      : 40;
  return "0".repeat(length);
}

function compareAndSwapRefreshLock(
  repositoryRoot,
  newOid,
  expectedOid,
) {
  const result = spawnSync(
    "git",
    [
      "update-ref",
      refreshLockRef,
      newOid,
      expectedOid ?? zeroObjectId(repositoryRoot),
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
    },
  );
  return {
    updated: !result.error && result.status === 0,
    error:
      result.error?.message ||
      result.stderr?.trim() ||
      `git update-ref exited with status ${result.status}`,
  };
}

function acquireRefreshLock(repositoryRoot) {
  const ownerToken = randomUUID();
  let owner = {
    pid: process.pid,
    hostname: hostname(),
    token: ownerToken,
    startedAt: new Date().toISOString(),
    renewal: randomUUID(),
  };
  let ownerOid = writeLockOwner(repositoryRoot, owner);
  let failedAttempts = 0;
  let unchangedFailures = 0;
  // After a failed compare-and-swap, this refresher reads the lock ref again.
  // If another refresher changed the ref, this refresher tries again, up to
  // maximumRefreshLockRetries tries in total.
  // If the ref did not change, Git could not update it. A stale ref .lock
  // file causes this, and then no try can succeed. Each try also waits for
  // Git's ref lock timeout (100 ms by default). So this refresher fails
  // closed after maximumUnchangedLockFailures consecutive unchanged
  // failures (#340). A changed ref starts that count again.
  // Remaining risk: another refresher can hold Git's ref .lock for longer
  // than maximumUnchangedLockFailures ref lock timeouts before it writes.
  // This refresher then fails closed with "Could not atomically reclaim"
  // or "Could not atomically acquire". That is safe, because no refresh
  // runs twice.
  // Counts a failed compare-and-swap. Returns true when this refresher must
  // fail closed.
  const failureLimitReached = (expectedOid) => {
    failedAttempts += 1;
    const lockRefUnchanged =
      (currentRefreshLock(repositoryRoot)?.oid ?? null) === expectedOid;
    unchangedFailures = lockRefUnchanged ? unchangedFailures + 1 : 0;
    return (
      unchangedFailures >= maximumUnchangedLockFailures ||
      failedAttempts >= maximumRefreshLockRetries
    );
  };
  while (true) {
    const existing = currentRefreshLock(repositoryRoot);
    if (existing === null) {
      const acquisition = compareAndSwapRefreshLock(
        repositoryRoot,
        ownerOid,
        null,
      );
      if (acquisition.updated) {
        break;
      }
      if (failureLimitReached(null)) {
        fail(
          "Could not atomically acquire the Graphify refresh lock: " +
            acquisition.error,
        );
      }
      continue;
    }
    // Without a start time, this refresher cannot tell whether the lease is
    // still active. So it never takes the lock over.
    const startedAt = refreshLockStartTime(existing.owner);
    if (startedAt === null) {
      fail(
        `The Graphify refresh lock ${refreshLockRef} has an unreadable owner. ` +
          "The owner cannot be read, or it has no valid start time. " +
          "Another refresh may still hold the lock. " +
          "Remove the lock by hand only after you check that no Graphify refresh runs: " +
          `git update-ref -d ${refreshLockRef}`,
      );
    }
    const age = Date.now() - startedAt;
    const leaseActive = age >= -60_000 && age < remoteRefreshLeaseMs;
    if (leaseActive) {
      fail("Another Graphify refresh is already running.");
    }
    const takeover = compareAndSwapRefreshLock(
      repositoryRoot,
      ownerOid,
      existing.oid,
    );
    if (takeover.updated) {
      break;
    }
    if (failureLimitReached(existing.oid)) {
      fail(
        "Could not atomically reclaim the Graphify refresh lock: " +
          takeover.error,
      );
    }
  }
  const renew = () => {
    const current = currentRefreshLock(repositoryRoot);
    if (current?.oid !== ownerOid) {
      fail("Graphify refresh lock ownership was lost before publication.");
    }
    owner = {
      ...owner,
      startedAt: new Date().toISOString(),
      renewal: randomUUID(),
    };
    const renewedOid = writeLockOwner(repositoryRoot, owner);
    const renewal = compareAndSwapRefreshLock(
      repositoryRoot,
      renewedOid,
      ownerOid,
    );
    if (!renewal.updated) {
      fail(
        "Could not renew the Graphify refresh lock before publication: " +
          renewal.error,
      );
    }
    ownerOid = renewedOid;
  };
  const release = () => {
    if (currentRefreshLock(repositoryRoot)?.oid !== ownerOid) {
      return;
    }
    const result = spawnSync(
      "git",
      ["update-ref", "-d", refreshLockRef, ownerOid],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
    if (result.error || result.status !== 0) {
      fail(
        "Could not release the Graphify refresh lock: " +
          (result.error?.message ||
            result.stderr?.trim() ||
            `git update-ref exited with status ${result.status}`),
      );
    }
  };
  return { renew, release };
}

function graphifyExecutable() {
  return process.env.GRAPHIFY_BIN || "graphify";
}

function isIncompleteExtractionDiagnostic(line) {
  const warning = line.match(/(?:^|\]\s*)warning:\s*(.*)$/iu);
  if (warning) {
    return /^(?:worker failed for|skipped |could not read |could not scan |failed to parse |\d+ source file\(s\) produced zero nodes)|classified as code but graphify has no AST extractor|contributed nothing to the graph because a dependency is missing|\bresolution failed(?:,\s*skipping)?/iu.test(
      warning[1],
    );
  }
  return /^(?:[a-z][a-z0-9_-]*|cross-file import|java (?:cross-file import|type-reference)|c# (?:cross-file import|type-reference)) resolution failed,\s*skipping:/iu.test(
    line,
  );
}

function runGraphify(arguments_, options = {}) {
  const result = spawnSync(graphifyExecutable(), arguments_, {
    cwd: options.cwd,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    fail(`Graphify could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      [
        `Graphify exited with status ${result.status}.`,
        result.stdout?.trim(),
        result.stderr?.trim(),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (options.rejectExtractionFailures) {
    const extractionFailures = (result.stderr ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter(isIncompleteExtractionDiagnostic);
    if (extractionFailures.length > 0) {
      fail(
        "Graphify extraction reported incomplete results, so no snapshot was published:\n" +
          extractionFailures.join("\n"),
      );
    }
  }
  return result.stdout ?? "";
}

function graphifyVersion(context) {
  const result = spawnSync(graphifyExecutable(), ["--version"], {
    cwd: context.repositoryRoot,
    encoding: "utf8",
    env: process.env,
  });
  if (result.error || result.status !== 0) {
    fail("Graphify is not installed or did not report its version.");
  }
  return result.stdout.trim();
}

function assertRefreshWorktree(context) {
  const { head, originMain } = readHeads(context.repositoryRoot);
  if (head !== context.head || originMain !== context.head) {
    fail(
      "Graph snapshots can only be refreshed at the exact origin/main commit.",
    );
  }
  if (
    gitText(
      context.repositoryRoot,
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
    ) !== ""
  ) {
    fail("Graph snapshots require a clean main worktree.");
  }
}

function materializeCommitTree(context, destination) {
  mkdirSync(destination, { recursive: true });
  const listing = commitTreeListing(context.repositoryRoot, context.head);
  const entries = splitNullDelimited(listing.toString("utf8")).map(
    (record) => {
      const match = record.match(
        /^(\d+) (blob|commit) ([0-9a-f]+)\t(.+)$/su,
      );
      if (!match) {
        fail("Could not parse the pinned commit tree.");
      }
      const [, mode, type, objectId, path] = match;
      if (
        type !== "blob" ||
        !["100644", "100755", "120000"].includes(mode)
      ) {
        fail(
          `Pinned tree contains unsupported entry ${path} (${mode} ${type}).`,
        );
      }
      const target = join(destination, path);
      const relativeTarget = relative(destination, target);
      if (
        relativeTarget === ".." ||
        relativeTarget.startsWith(`..${sep}`) ||
        isAbsolute(relativeTarget)
      ) {
        fail(`Pinned tree contains an unsafe path: ${path}`);
      }
      mkdirSync(dirname(target), { recursive: true });
      return { mode, objectId, path, target };
    },
  );
  if (entries.length === 0) return;
  const batch = runGit(context.repositoryRoot, ["cat-file", "--batch"], {
    binary: true,
    input: Buffer.from(
      `${entries.map((entry) => entry.objectId).join("\n")}\n`,
    ),
  });
  let cursor = 0;
  for (const { mode, objectId, path, target } of entries) {
    const headerEnd = batch.indexOf(0x0a, cursor);
    if (headerEnd === -1) {
      fail(`Could not read pinned blob for ${path}.`);
    }
    const [returnedId, type, sizeText] = batch
      .subarray(cursor, headerEnd)
      .toString("ascii")
      .split(" ");
    const size = Number.parseInt(sizeText, 10);
    const bytesStart = headerEnd + 1;
    const bytesEnd = bytesStart + size;
    if (
      returnedId !== objectId ||
      type !== "blob" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      bytesEnd >= batch.length ||
      batch[bytesEnd] !== 0x0a
    ) {
      fail(`Could not read pinned blob for ${path}.`);
    }
    const bytes = batch.subarray(bytesStart, bytesEnd);
    cursor = bytesEnd + 1;
    if (mode === "120000") {
      symlinkSync(bytes.toString("utf8"), target);
    } else {
      writeFileSync(target, bytes);
      chmodSync(target, mode === "100755" ? 0o755 : 0o644);
    }
  }
}

function normalizeGraphSources(graph, sourceRoot, tracked) {
  for (const item of [
    ...graph.nodes,
    ...(graph.links ?? graph.edges),
  ]) {
    if (!item.source_file) continue;
    const source = repositoryRelativeSource(item.source_file, sourceRoot);
    if (source === null || !tracked.has(source)) {
      fail(
        `Graphify emitted a source path outside the pinned tree: ` +
          item.source_file,
      );
    }
    item.source_file = source;
  }
}

function activeWorktreeBases(context) {
  const records = runGit(context.repositoryRoot, [
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ])
    .split("\0\0")
    .filter(Boolean);
  const bases = new Set([context.originMain]);
  for (const record of records) {
    if (record.split("\0").some((line) => line.startsWith("prunable "))) {
      continue;
    }
    const head = record
      .split("\0")
      .find((line) => line.startsWith("HEAD "))
      ?.slice("HEAD ".length);
    if (!head) continue;
    try {
      bases.add(
        gitText(
          context.repositoryRoot,
          "merge-base",
          head,
          "refs/remotes/origin/main",
        ),
      );
    } catch {
      // A concurrently removed worktree cannot require its base snapshot.
    }
  }
  return bases;
}

function garbageCollectSnapshots(context) {
  const snapshotsRoot = join(context.cacheRoot, "snapshots");
  if (!existsSync(snapshotsRoot)) return;
  const snapshots = readdirSync(snapshotsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      let generatedAt = Number.NEGATIVE_INFINITY;
      try {
        generatedAt = Date.parse(
          JSON.parse(
            readFileSync(
              join(snapshotsRoot, entry.name, "metadata.json"),
              "utf8",
            ),
          ).generatedAt,
        );
      } catch {
        // Invalid abandoned snapshots sort behind valid published snapshots.
      }
      return {
        commitSha: entry.name,
        generatedAt: Number.isFinite(generatedAt)
          ? generatedAt
          : Number.NEGATIVE_INFINITY,
      };
    })
    .sort(
      (left, right) =>
        right.generatedAt - left.generatedAt ||
        right.commitSha.localeCompare(left.commitSha),
    );
  const retained = activeWorktreeBases(context);
  for (const snapshot of snapshots.slice(0, recentSnapshotRetention)) {
    retained.add(snapshot.commitSha);
  }
  const candidatesPath = join(context.cacheRoot, "gc-candidates.json");
  let previousCandidates = {};
  try {
    const stored = JSON.parse(readFileSync(candidatesPath, "utf8"));
    if (
      stored.schemaVersion === schemaVersion &&
      typeof stored.candidates === "object" &&
      stored.candidates !== null
    ) {
      previousCandidates = stored.candidates;
    }
  } catch {
    // Missing or invalid advisory GC state starts a fresh grace period.
  }
  const now = Date.now();
  const candidates = {};
  for (const snapshot of snapshots) {
    if (retained.has(snapshot.commitSha)) continue;
    const firstSeenInactive = Date.parse(
      previousCandidates[snapshot.commitSha],
    );
    if (
      !Number.isFinite(firstSeenInactive) ||
      now - firstSeenInactive < snapshotGcGraceMs
    ) {
      candidates[snapshot.commitSha] = Number.isFinite(firstSeenInactive)
        ? previousCandidates[snapshot.commitSha]
        : new Date(now).toISOString();
      continue;
    }
    if (activeWorktreeBases(context).has(snapshot.commitSha)) {
      continue;
    }
    rmSync(join(snapshotsRoot, snapshot.commitSha), {
      recursive: true,
      force: true,
    });
  }
  const candidatesStaging = `${candidatesPath}.${process.pid}.${randomUUID()}`;
  writeFileSync(
    candidatesStaging,
    `${JSON.stringify(
      { schemaVersion, updatedAt: new Date(now).toISOString(), candidates },
      null,
      2,
    )}\n`,
  );
  renameSync(candidatesStaging, candidatesPath);
}

function refresh() {
  const context = repositoryContextWithHeads();
  assertRefreshWorktree(context);

  const existing = snapshotDirectory(context.cacheRoot, context.head);
  const refreshLock = acquireRefreshLock(context.repositoryRoot);
  const staging = join(
    context.cacheRoot,
    "staging",
    `${context.head}-${process.pid}-${randomUUID()}`,
  );
  let sourceRoot;
  try {
    sourceRoot = realpathSync(
      mkdtempSync(join(tmpdir(), "foundry-graphify-source-")),
    );
    if (existsSync(existing)) {
      verifySnapshot(context, context.head);
      refreshLock.renew();
      garbageCollectSnapshots(context);
      console.log(`Graph snapshot already exists: ${context.head}`);
      return;
    }
    mkdirSync(dirname(staging), { recursive: true });
    materializeCommitTree(context, sourceRoot);
    runGraphify(
      [
        "extract",
        sourceRoot,
        "--code-only",
        "--no-cluster",
        "--out",
        staging,
      ],
      { cwd: sourceRoot, rejectExtractionFailures: true },
    );
    const stagedGraphPath = graphPath(staging);
    const graph = readJson(stagedGraphPath, "Staged Graphify graph");
    validateGraph(graph, stagedGraphPath);
    normalizeGraphSources(
      graph,
      sourceRoot,
      trackedPaths(context.repositoryRoot, context.head),
    );
    const graphBytes = Buffer.from(`${JSON.stringify(graph)}\n`);
    writeFileSync(stagedGraphPath, graphBytes);
    const metadata = {
      schemaVersion,
      repository: context.repository,
      ref: "refs/remotes/origin/main",
      commitSha: context.head,
      treeSha: commitTreeId(context.repositoryRoot, context.head),
      graphifyVersion: graphifyVersion(context),
      generatedAt: new Date().toISOString(),
      sourcePathFormat: "repository-relative",
      sourceManifestSha256: manifestHash(
        context.repositoryRoot,
        context.head,
      ),
      graphSha256: sha256(graphBytes),
      scope: "code",
    };
    assertRefreshWorktree(context);
    validateSnapshot(
      context,
      context.head,
      metadata,
      graphBytes,
      graph,
      stagedGraphPath,
    );
    writeFileSync(
      join(staging, "metadata.json"),
      `${JSON.stringify(metadata, null, 2)}\n`,
    );
    mkdirSync(dirname(existing), { recursive: true });
    refreshLock.renew();
    renameSync(staging, existing);

    const pointer = join(context.cacheRoot, "current.json");
    const pointerStaging = `${pointer}.${process.pid}.${randomUUID()}`;
    writeFileSync(
      pointerStaging,
      `${JSON.stringify(
        { commitSha: context.head, generatedAt: metadata.generatedAt },
        null,
        2,
      )}\n`,
    );
    refreshLock.renew();
    renameSync(pointerStaging, pointer);
    refreshLock.renew();
    garbageCollectSnapshots(context);
    console.log(`Published immutable Graphify snapshot: ${context.head}`);
  } finally {
    try {
      try {
        rmSync(staging, { recursive: true, force: true });
      } finally {
        if (sourceRoot) {
          rmSync(sourceRoot, { recursive: true, force: true });
        }
      }
    } finally {
      refreshLock.release();
    }
  }
}

function splitNullDelimited(value) {
  return value.split("\0").filter(Boolean);
}

// Reads the paths the branch changed since baseSha: committed, staged,
// unstaged, deleted, and untracked paths, and ignore-rule files that Git's
// normal untracked listing hides. "added" holds the paths among them that
// are new: added in a commit, in the index, or untracked. Each Git listing
// runs once and gives both sets (#356).
function readBranchChanges(context, baseSha) {
  const changed = new Set();
  const added = new Set();
  // Committed since the base, unstaged, and staged changes.
  for (const [before, after] of [
    [[], [`${baseSha}...HEAD`]],
    [[], []],
    [["--cached"], []],
  ]) {
    const fields = splitNullDelimited(
      runGit(context.repositoryRoot, [
        "diff",
        ...before,
        "--no-renames",
        "--name-status",
        "-z",
        "--diff-filter=ACDMRTUXB",
        ...after,
      ]),
    );
    if (fields.length % 2 !== 0) {
      fail("Could not parse the branch changes that Git listed.");
    }
    for (let index = 0; index < fields.length; index += 2) {
      const [status, path] = [fields[index], fields[index + 1]];
      changed.add(path);
      if (status === "A") added.add(path);
    }
  }
  for (const path of splitNullDelimited(
    runGit(context.repositoryRoot, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]),
  )) {
    changed.add(path);
    added.add(path);
  }
  for (const path of splitNullDelimited(
    runGit(context.repositoryRoot, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
      "--",
      ":(glob)**/.gitignore",
      ":(glob)**/.graphifyignore",
    ]),
  )) {
    changed.add(path);
  }
  return { changed, added };
}

function assertBranchIgnoreRulesMatchSnapshot(changed) {
  const ignoreRuleChanges = [...changed]
    .filter((path) =>
      /(^|\/)\.(?:gitignore|graphifyignore)$/u.test(path),
    )
    .sort();
  if (ignoreRuleChanges.length === 0) return;
  fail(
    "Graph snapshot is unavailable because branch ignore rules changed: " +
      `${ignoreRuleChanges.join(", ")}. Inspect source directly until ` +
      "those rules are merged and Foreman publishes the matching snapshot.",
  );
}

function relationshipInvalidators({ changed, added }, graph) {
  const invalidators = new Set(added);
  const indexedSources = new Set(
    [...graph.nodes, ...(graph.links ?? graph.edges)]
      .map((item) =>
        item.source_file
          ? repositoryRelativeSource(item.source_file)
          : null,
      )
      .filter(Boolean),
  );
  const configurationPattern =
    /(?:\.jsonc?$|(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|nx\.json|turbo\.json|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|\.gitignore|\.graphifyignore)$)/u;
  for (const path of changed) {
    if (indexedSources.has(path) || configurationPattern.test(path)) {
      invalidators.add(path);
    }
  }
  return invalidators;
}

function portablePath(path) {
  return normalize(path).split(sep).join("/");
}

function repositoryRelativeSource(sourceFile, sourceRoot = null) {
  if (typeof sourceFile !== "string" || sourceFile === "") return null;
  if (!isAbsolute(sourceFile)) {
    const normalized = portablePath(sourceFile).replace(/^\.\//u, "");
    return normalized.startsWith("../") ? null : normalized;
  }
  if (sourceRoot === null) return null;
  const candidate = portablePath(relative(sourceRoot, sourceFile));
  return candidate === ".." || candidate.startsWith("../") ? null : candidate;
}

function edgeEndpointId(endpoint) {
  return typeof endpoint === "object" && endpoint !== null
    ? endpoint.id
    : endpoint;
}

function filterGraph(graph, changed, omitRelationships = false) {
  const removed = new Set();
  const nodes = graph.nodes.filter((node) => {
    if (!node.source_file) return true;
    const source = repositoryRelativeSource(node.source_file);
    const keep = source !== null && !changed.has(source);
    if (!keep) removed.add(node.id);
    return keep;
  });
  const edgeKey = Array.isArray(graph.links) ? "links" : "edges";
  const edges = omitRelationships ? [] : graph[edgeKey].filter((edge) => {
    const sourceFile = edge.source_file
      ? repositoryRelativeSource(edge.source_file)
      : null;
    return (
      (!edge.source_file ||
        (sourceFile !== null && !changed.has(sourceFile))) &&
      !removed.has(edgeEndpointId(edge.source)) &&
      !removed.has(edgeEndpointId(edge.target))
    );
  });
  return { ...graph, nodes, [edgeKey]: edges };
}

function parseQuery(arguments_) {
  const question = arguments_[0];
  if (!question || question.startsWith("--")) {
    fail(
      'Usage: npm run graphify:query -- "question" [--dfs] [--budget N]',
    );
  }
  let budget = defaultQueryBudget;
  let useDfs = false;
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--dfs") {
      useDfs = true;
    } else if (argument === "--budget") {
      budget = Number.parseInt(arguments_[index + 1] ?? "", 10);
      index += 1;
    } else {
      fail(`Unknown graph query option: ${argument}`);
    }
  }
  if (
    !Number.isInteger(budget) ||
    budget < 100 ||
    budget > maximumQueryBudget
  ) {
    fail(`Graph query budget must be between 100 and ${maximumQueryBudget}.`);
  }
  return { question, budget, useDfs };
}

function captureQueryState(context) {
  const head = gitText(context.repositoryRoot, "rev-parse", "HEAD");
  const baseSha = gitText(
    context.repositoryRoot,
    "merge-base",
    "HEAD",
    "refs/remotes/origin/main",
  );
  return { head, baseSha, ...readBranchChanges(context, baseSha) };
}

function samePaths(left, right) {
  return (
    left.size === right.size &&
    [...left].every((path) => right.has(path))
  );
}

function assertQueryStateUnchanged(initial, current) {
  if (
    initial.head !== current.head ||
    initial.baseSha !== current.baseSha ||
    !samePaths(initial.changed, current.changed) ||
    !samePaths(initial.invalidators, current.invalidators)
  ) {
    fail(
      "Repository state changed while Graphify was querying. " +
        "No query output was emitted; rerun against the current source state.",
    );
  }
}

function branchSnapshot(context, baseSha) {
  const root = snapshotDirectory(context.cacheRoot, baseSha);
  if (!existsSync(root)) {
    fail(
      `No immutable Graphify snapshot exists for branch base ${baseSha}. ` +
        "Inspect source directly until Foreman publishes that exact snapshot.",
    );
  }
  return { baseSha, ...verifySnapshot(context, baseSha) };
}

function query(arguments_) {
  const parsed = parseQuery(arguments_);
  const context = repositoryContext();
  const initialState = captureQueryState(context);
  const snapshot = branchSnapshot(context, initialState.baseSha);
  const changed = initialState.changed;
  assertBranchIgnoreRulesMatchSnapshot(changed);
  const invalidators = relationshipInvalidators(initialState, snapshot.graph);
  initialState.invalidators = invalidators;
  const filtered = filterGraph(
    snapshot.graph,
    changed,
    invalidators.size > 0,
  );
  const temporaryDirectory = mkdtempSync(
    join(tmpdir(), "foundry-graphify-query-"),
  );
  const filteredGraphPath = join(temporaryDirectory, "graph.json");
  try {
    writeFileSync(filteredGraphPath, JSON.stringify(filtered));
    const graphifyArguments = [
      "query",
      parsed.question,
      "--budget",
      String(parsed.budget),
      "--graph",
      filteredGraphPath,
    ];
    if (parsed.useDfs) graphifyArguments.push("--dfs");
    const graphifyOutput = runGraphify(graphifyArguments, {
      cwd: context.repositoryRoot,
    });
    const finalState = captureQueryState(context);
    finalState.invalidators = relationshipInvalidators(
      finalState,
      snapshot.graph,
    );
    assertQueryStateUnchanged(initialState, finalState);
    assertBranchIgnoreRulesMatchSnapshot(finalState.changed);

    console.log(`Graph base: ${snapshot.baseSha}`);
    console.log(`Branch head: ${initialState.head}`);
    console.log(`Graph scope: ${snapshot.metadata.scope}`);
    console.log(`Branch-modified files excluded: ${changed.size}`);
    for (const path of [...changed].sort().slice(0, 20)) {
      console.log(`  ${path}`);
    }
    if (changed.size > 20) {
      console.log(`  ... ${changed.size - 20} more`);
    }
    if (invalidators.size > 0) {
      console.log(
        "Graph relationships excluded: branch changes can affect module resolution.",
      );
      for (const path of [...invalidators].sort().slice(0, 20)) {
        console.log(`  ${path}`);
      }
      if (invalidators.size > 20) {
        console.log(`  ... ${invalidators.size - 20} more`);
      }
    }
    process.stdout.write(
      graphifyOutput,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function status() {
  const context = repositoryContextWithHeads();
  const baseSha = gitText(
    context.repositoryRoot,
    "merge-base",
    "HEAD",
    "refs/remotes/origin/main",
  );
  console.log(`Branch head: ${context.head}`);
  console.log(`Origin main: ${context.originMain}`);
  console.log(`Graph base: ${baseSha}`);
  const root = snapshotDirectory(context.cacheRoot, baseSha);
  if (!existsSync(root)) {
    console.log("Graph snapshot: unavailable; inspect source directly.");
    process.exitCode = 2;
    return;
  }
  const snapshot = verifySnapshot(context, baseSha);
  const { changed } = readBranchChanges(context, baseSha);
  assertBranchIgnoreRulesMatchSnapshot(changed);
  const availableGraphifyVersion = graphifyVersion(context);
  console.log(`Graphify executable: ${availableGraphifyVersion}`);
  console.log(`Graph snapshot: verified (${snapshot.metadata.scope})`);
  console.log(
    `Branch-modified files excluded on query: ${changed.size}`,
  );
}

function main() {
  const [command, ...arguments_] = process.argv.slice(2);
  if (command === "refresh") {
    refresh();
  } else if (command === "query") {
    query(arguments_);
  } else if (command === "status") {
    status();
  } else {
    fail(
      "Usage: node scripts/graphify-index.mjs <refresh|status|query> [...args]",
    );
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
