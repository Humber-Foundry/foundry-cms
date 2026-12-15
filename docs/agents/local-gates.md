# Local checks before a push

Product CI (`.github/workflows/product-ci.yml`) runs one job,
`verify-reference-installation`. A pull request must not be the first place a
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
