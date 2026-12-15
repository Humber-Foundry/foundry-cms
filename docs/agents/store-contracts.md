# Store contract suites

The application tests use the in-memory stores. Production uses the D1
stores. A store contract suite runs the same cases against both, so an
in-memory store cannot accept a write that D1 refuses (#389, #429).

## Where the suites live

`apps/reference-site/src/store-contracts/`, one file per store interface:

- `content-revision-store.contract.test.ts`
- `content-publication-store.contract.test.ts`
- `blog-post-operations-store.contract.test.ts`
- `campaign-store.contract.test.ts`
- `campaign-bulk-state-store.contract.test.ts`
- `subscriber-ledger-store.contract.test.ts`

Each file runs its cases with `describe.each` over two store factories: the
in-memory store and the D1 store. The D1 factory uses the D1 test setup
(`test-support/migrated-test-database.ts`), which restores the migrated
baseline before each case.

## The rule

- A new store write, or a new rule in a store write, gets a case in the
  shared suite of that store.
- When a shared case fails on the in-memory store and passes on D1, fix the
  in-memory store. Do not weaken the case or skip a store.
- Keep a case in the D1 store test file only when it checks D1 itself: rows,
  SQL, triggers, races, or migrations.

## Local socket limit

Each suite file starts a local D1 runtime. On a shared machine, many D1 test
runs at once can use up the local sockets and fail with `EADDRNOTAVAIL`. That
is not a product fault. Run the suite again when the machine is less busy. Do
not add retries to the tests.
