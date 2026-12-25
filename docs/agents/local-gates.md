# Local checks before a push

Product CI (`.github/workflows/product-ci.yml`) runs its checks in three
parallel jobs. A final job, `verify-reference-installation`, passes only when
each of the three jobs succeeded. A pull request must not be the first place a
CI step runs. Before an agent pushes a branch for review, it runs the local
checks below at the branch head.

When `product-ci.yml` changes, update this document in the same pull request.
Every CI check step must be in one of the two lists below. The setup steps
(check out, set up Node.js, `npm ci`, and install the Playwright Chromium
runtime) prepare the CI machine and are not checks.

## Local checks, in this order

These need no browser:

1. `npm run typecheck`
2. `npm test`
3. MCP conformance evidence:
   `node scripts/run-tests-with-evidence.mjs <json file>`, then
   `node scripts/verify-mcp-conformance.mjs <json file>`
4. `npm run verify:site-validator`
5. `npm run verify:mcp-validators`
6. `npm run verify:mcp:inspector`
7. `npm run build`
8. `npm run verify:bundle` (after `build`)
9. `npm run build:worker`
10. `npm run verify:worker-boundary` (after `build:worker`)
11. `npm run verify:worker` (after `build:worker`)

These start browsers:

12. `npm run test:browser`
13. `npm run verify:whole-path`

Rules for the browser checks:

- Run `npm run build:worker` immediately before `verify:whole-path`. The
  whole-path scripts use `--reuse-build`, so they test whatever Worker build is
  in the worktree. An old build gives false results.
- Do not run `npm run build` and a dev-server browser check at the same time in
  one worktree. They share the `.next` folder.
- On a shared machine, run only one browser suite at a time.
- The browser scripts start `next dev` only through
  `startBrowserTestDevServer` in `scripts/lib/browser-test-dev-server.mjs`. It
  sets `FOUNDRY_BROWSER_TEST_DEV_CACHE=off`, which turns off the Turbopack dev
  cache, so every server starts with no saved cache (#404). Plain
  `npm run dev` does not set it and keeps the cache.
- `test:browser` fails if the run writes the Turbopack dev cache (#455).

## Heavy-run queue on a shared machine

Run only one heavy run on the machine at a time, across all worktrees and
agents.

- Heavy: `npm test`, the MCP evidence gate, any build, release checks,
  `npm ci`, browser runs, timing runs, the full comparison set, and counts of
  repeated runs.
- Typecheck: `npm run typecheck` runs only when no browser run and no
  `npm test` run is active on the machine.
- A single unit test file runs only when no heavy run is active.

Before a heavy run, ask the coordinating agent for the heavy turn. Wait until
the coordinating agent gives it. While you wait, only read and edit. When the
heavy run ends, give the turn back and report the results.

A reviewer only reads. A review may go on during a browser turn when load1 is
below 10. It does not wait for the whole turn. The only exception is a turn
that measures speed.

### Checks before a run

- Ask for a heavy turn only when the typecheck of the exact candidate commit
  is clean. Name that commit in the request. The turn then starts with a
  typecheck only if the head changed after that check.
- Before a heavy run, check the machine three times, one minute apart. Each
  check must show load1 below 12, at least 3 GB of free and inactive memory,
  and at least 15 GB free on the disk that holds the worktree.
- Before a typecheck alone, one check of load1 below 12 is enough.
- A check is its own step. Send each check alone and read its result. Start
  the run only in a later step, after the checks are clean. Never send a check
  and the run it allows in the same batch of parallel calls.
- During a heavy turn, log load1, free and inactive memory, and the CPU of the
  file-system event process every 30 seconds. Report the highest values. When
  load1 is above 12, also log the 8 busiest processes with
  `ps -Ao pid,pcpu,comm -r | sed -n 2,9p`.

### What ends a turn

Only these things end a turn at once:

- a failed typecheck;
- a time-out;
- less than 2 GB of free and inactive memory;
- less than 5 GB free on the disk.

A failed or timed-out run during a time when the disk was full is not a
result. A pass in that time is a result.

When the typecheck at the start of a turn fails, give the turn back at once.
The next ticket in the queue goes. Then the builder gets one short slot
between two heavy turns for the typecheck only. It runs the typecheck again in
that slot until it is clean. Only then does it get its heavy turn.

Stop a background job only by its task id or by a process id that you
checked. Never stop a process by a name pattern, for example with `pkill`.

### Reruns

- A rerun, local or in CI, needs the coordinating agent's word first. A run on
  a changed commit is not a rerun.
- A test that times out while load1 is above 12 is not a result. Run that
  file again when the load is down, and report both runs.
- When the same test times out again, stop. Do not run it again. Open a ticket
  with both runs and the process list.
- When a different test times out, stop and report the process list.
- A unit test file can stop before any product check because of a fault in
  its own fixture or types. Then the builder corrects the test, runs that file
  again with the coordinating agent's word, and reports the cause. It is a
  stop for the maintainers when an assert must change, when product code must
  change, or when the same file stops a second time.

### New tests: fail first

- Before each turn, list every new test as "must fail at <check>" or as
  "guard". Then compare the result with that list line by line.
- Run new browser tests in a short heavy turn before the first outside
  review: first on the old product code, then on the candidate. Run the
  candidate first when it has never run.
- Each new test must fail on the old code at the check that names the
  behaviour. Name that check for each test. A test timeout is never the
  failing point.
- A crash on the old code counts as the failing point only when the crash is
  part of the fault that the ticket repairs. The test must still fail at a
  named check, for example "the editor is still on the page".
- On the old code, a crash can leave a browser command open, and the next
  test can hang in its setup. Compare that time-out with the same test in the
  other language. If the other language fails at the named check, the pull
  request says which test has no old-code proof, and why.
- A time-out on the candidate is always a stop. Report it with the numbers.
- A new test that fails on the old code at a setup step is a fault in the
  test. The turn goes on with the candidate step for all tests and the existing
  files. The faulty test is corrected and its two steps run again later.
- A new test that passes on the old code does not end the turn. Report it.
  Before the outside review, name it as a guard, correct it, or remove it. A
  guard holds behaviour that already existed, and the pull request says so.
- In a comparison test, a case where the new code and the reference differ is
  a real result. Do not change the case or the reference to make them agree.
  Report the case, both results, and which one is right.

### Existing browser files

- When a ticket changes what a screen shows or refuses, its browser turn also
  runs the existing browser files of that screen. These are the
  `*.browser.test.tsx` files and the `scripts/verify-*-browser.mjs` files that
  open the screen. In CI, `test:browser:run` stops at the first failed
  script, so a later script does not run.
- In the full gates, run `test:browser` directly after the typecheck and
  before `npm test`, when it needs no build. All the checks still run.
- When a ticket changes exported behaviour in `packages/*`, its unit run
  includes all unit files of every package that imports the changed function,
  and the app unit files that import it. Find them with a search. Name the
  count in the report.

### After a merge of main

- Merge `origin/main` into the ticket branch before the full gates start.
  Name the main commit in the gate report.
- If main moves during the gates, compare the changed files. Run the gates
  again only if main changed code or tests that the ticket uses or runs with.
  Otherwise Product CI on the pull request covers it.
- After each merge of main, make the list of the existing browser files of the
  changed screen again, because main can bring new files.
- When the pull request changes a sentence that the Owner reads, search the
  whole repository for the old sentence with `git grep`.
- Do both before the local checks count as complete.

### Merging two pull requests

- Two open pull requests can share no file, and neither uses what the other
  changes. Then the second one merges without another merge of main and
  without a second CI run, if its own CI is green.
- Check both file lists once more just before the second merge.
- After the second merge, watch the Product CI run on main. If it fails, no
  other pull request merges until the maintainers decide. Do not repair main
  without their word.
- Each merge report gives the result of the main CI run of the merge before
  it.

### Line caps and estimates

- A line cap counts added product code lines. It does not count comment lines
  or blank lines.
- Do not remove a comment that gives a reason in order to meet a cap. Keep
  comments short and useful.
- Up to 5 % over a cap is not a stop. Name the count in the report and go on.
  More than 5 % over a cap is a stop. Product behaviour that nobody decided is
  also a stop.
- Count a plan's line estimate with the lines wrapped at the file's own line
  limit. Also count the layout: JSX with one attribute per line, and the CSS
  rules.

### Vitest

- Put the path first and `--update` last. `-u <path>` runs the whole suite.
- A scratch Vitest config for a diagnostic run sets `include` as a
  replacement of the repository's list. It never merges with that list.
- After the start, read the first output lines. When more files run than you
  named, stop the run by its task id.

### Comparison sets and generated cases

- When a pull request adds cases or a table to the merge comparison, run the
  full comparison set (`MERGE_COMPARISON=full`) once at that commit. Do not
  wait for the end.
- A generated test set never drops a case without a message. It throws, or it
  asserts the exact list of the cases that it leaves out.
- A coverage assert names the expected cases exactly. A minimum count, for
  example with `toBeGreaterThan`, is not enough.

### Timing runs

- A timing script ends in about one minute. It prints each row as soon as it
  is measured.
- It has a time budget of about 60 seconds, which an environment variable can
  raise. When the budget is used up, it prints "not measured" for the rows
  that are left, and ends. Its test limit stays short, about 180 seconds.
- Measure a slow case once. Repeat only cases that take less than 1 second,
  and take the median.
- Take the times with the profiler off. Take a profile in a separate run.

### Commits and public text

- A commit message has no review labels. Do not rewrite older commits that
  have them.
- Code, tests, docs and pull request bodies have no private labels.

If a generated-file check fails (`verify:site-validator` or
`verify:mcp-validators`), run its generator (`npm run generate:validator
--workspace @humber-foundry/site-definition` or `npm run
generate:mcp-validators`) and commit the generated files.

## CI-only steps

- `npm run release:prepare` and `npm run release:verify`.
  `release:prepare` refuses to run when the worktree has any untracked file.
  `release:verify` installs the foundation packages from the public npm
  registry into a temporary folder, so it needs network access and several GB
  of free disk. Exception: when a pull request changes any `package.json` or
  `package-lock.json`, run both locally in a clean, detached temporary worktree
  at the branch head, then remove that worktree.
- `npm run verify:integrity`. It needs a repository secret and the GitHub event
  context, so it runs only in CI.
