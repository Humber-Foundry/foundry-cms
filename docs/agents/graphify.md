# Commit-pinned Graphify navigation

Graphify provides a compact structural map for initial code navigation. It is
optional, code-only, and non-authoritative. Agents still read `CONTEXT.md`,
relevant ADRs, current source, generated artifacts, and executable tests.

## Why snapshots are immutable

Foundry work uses simultaneous Git worktrees. A single mutable "latest" graph
would let one branch silently change the context another branch consumes.
Instead, every graph is stored under the exact `main` commit it represents:

```text
<git-common-dir>/graphify-index/
├── current.json
└── snapshots/
    └── <40-character-main-sha>/
        ├── metadata.json
        └── graphify-out/
            └── graph.json
```

All worktrees share Git's common directory, but snapshot directories are
content-addressed and never updated in place. `current.json` is informational;
queries never trust it when selecting a graph.

Snapshot metadata binds the graph to:

- a canonical credential-free repository identity;
- the exact commit and tree;
- the tracked-file manifest hash;
- the Graphify version;
- the graph content hash; and
- the repository-relative source-path format.

Repository credentials are never written to snapshot metadata. Equivalent
HTTPS, SSH, SCP-like, local-path, and file-URL remotes normalize to the same
identity, so credential rotation or a transport-only remote change does not
invalidate an otherwise matching snapshot.

## Foreman refresh

After a verified merge:

1. Fetch `origin/main`.
2. Use a clean worktree whose `HEAD` exactly equals `origin/main`.
3. Run:

   ```bash
   npm run graphify:refresh
   ```

The refresh acquires an ownership-aware shared lock with Git's atomic
compare-and-swap ref update, materializes every blob from the pinned tree
without applying `.gitattributes` archive transformations, performs code-only
extraction, validates the result, rechecks the publishing worktree, and
atomically publishes the commit-addressed snapshot. Every indexed source path
is checked against the pinned tree and rewritten repository-relative, so query
output remains usable after the temporary source tree is removed. It refuses
feature commits and dirty worktrees.
If the same snapshot already exists, it verifies that snapshot while still
applying cache retention rather than rebuilding it. Each refresh retains the 20
most recent snapshots plus the merge-base snapshot of every active,
non-prunable worktree. Overflow snapshots must remain inactive across refreshes
and a 24-hour grace period, followed by a fresh active-worktree check, before
removal; this bounds the shared cache without deleting a base after one racy
observation. Every refresh owner receives a four-hour lock lease. Atomic
ownership swaps serialize simultaneous stale-lock reclaimers, while the bounded
lease prevents a crashed process, reused PID, renamed machine, or vanished
shared-storage host from blocking AFK refreshes forever. The owner atomically
renews and verifies its lease immediately before snapshot publication, pointer
updates, and garbage collection; an expired owner that has been replaced is
fenced from every shared mutation. A lock whose owner cannot be read, or has
no valid start time, is never reclaimed. The refresh fails closed with the
message "The Graphify refresh lock refs/graphify/refresh-lock has an unreadable
owner." When that message appears:

1. Check that no Graphify refresh is running on any machine that shares this
   repository.
2. Remove the lock by hand: `git update-ref -d refs/graphify/refresh-lock`.
3. Run `npm run graphify:refresh` again.

Graphify's AST workers may be denied by an agent sandbox even when its process
exits successfully. The wrapper rejects an empty graph and rejects extraction
diagnostics that prove skipped files, failed workers, missing extractors or
dependencies, or incomplete relationship resolution. A source that legitimately
produces no graph nodes must be excluded explicitly in `.graphifyignore`.
Foundry's Site Definition JSON is data, not code. Published files and test
fixtures are both Site Definition JSON. Prefer an exact path for each file. Use
a pattern only if it cannot hide a file that produces graph nodes. The
reference site's `src/__fixtures__/` folder holds only test data, such as golden
files, so `.graphifyignore` excludes the whole folder (#394). A test in
`scripts/graphify-index.test.mjs` fails when `.graphifyignore` does not exclude
a tracked Site Definition JSON file. If the refresh reports an AST permission
error, incomplete result, or empty graph, rerun the same command with approved
local execution; never publish or rely on the incomplete result.

Do not install Graphify's generic post-commit hook in this repository. It runs
independently in each worktree and does not enforce this commit-pinned
publication protocol.

## Agent queries

Check availability before broad exploration:

```bash
npm run graphify:status
```

Status verifies both the exact snapshot and that the configured Graphify
executable can start. A verified snapshot is not reported as available when the
query executable is missing.

Query through the repository wrapper:

```bash
npm run graphify:query -- "publication reconciliation" --budget 1200
npm run graphify:query -- "publication reconciliation" --dfs --budget 1200
```

The wrapper:

1. computes the worktree's merge base with local `origin/main`;
2. requires the immutable snapshot for that exact commit;
3. verifies every metadata and content hash;
4. finds committed, staged, unstaged, deleted, and untracked branch paths,
   including ignore-rule files hidden by Git's normal untracked listing;
5. fails closed when any `.gitignore` or `.graphifyignore` differs from the
   snapshot, because branch rules could hide existing nodes or reveal files the
   snapshot never indexed;
6. removes graph nodes and edges sourced from other changed paths;
7. removes all relationships when a new file, an indexed source change, or a
   resolver-consumed configuration change could invalidate relationships
   sourced from otherwise unchanged files; and
8. runs a budget-capped Graphify query against a temporary filtered graph; and
9. revalidates HEAD, merge base, ignore rules, changed paths, and
   relationship-invalidating Git classifications before emitting output,
   failing closed if repository state changed during the query.

Every result begins with the graph base, branch head, scope, and number of
branch-modified files excluded. When all relationships are excluded, the result
also identifies the invalidating paths. Inspect excluded files directly.

If a branch integrates a newer `main`, its merge base changes immediately.
Until Foreman publishes the matching snapshot, queries fail closed with a
source-inspection fallback. An older snapshot is never substituted.

## Operational boundary

- The wrapper does not fetch remotes. Foreman fetches before creating or
  updating worktrees.
- The graph indexes code only. Documentation remains a required direct read.
- Query output is a navigation hint, not proof that behavior is implemented.
- Never place credentials, environment files, generated secrets, or runtime
  data in the indexed corpus.
- Never copy snapshot data into a feature branch or commit it to the
  repository.
