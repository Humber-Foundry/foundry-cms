// `TestRunner.setTestFn` from "vitest" is `getFn` by mistake in Vitest
// 4.1.10, so it cannot put in a test's body. This uses Vitest's own `setFn`.
// "vitest/suite" exports the same function, but prints a warning that the
// import is deprecated.
import { setFn } from "@vitest/runner";
import { TestRunner, type RunnerTestCase } from "vitest";

const waitLimitMs = 10_000;
const budgetMarginMs = 1_500;
const pauseMs = 20;

/**
 * Waits until `check` passes, and fails with an error that names `what`
 * (#509).
 *
 * The wait ends by the clock, not by a count of tries. Under load, one try
 * can take about 57 ms in place of 20 ms, so a count of tries could run past
 * the test's own limit. Then the test ends with "Test timed out", and the
 * error that names the wait never shows.
 *
 * Two limits apply, and the first one reached ends the wait:
 * - one wait has 10 s;
 * - while the test body runs, all its waits end 1.5 s before the test's own
 *   limit. This is the test's budget. So a failed wait reports its name
 *   before the test limit, even after slow steps earlier in the test.
 *
 * The budget is measured from the start of the test body, as Vitest
 * measures the test's own limit. It needs `markTestBody` in a beforeEach
 * hook (the browser tests get it from browser-test-setup.ts). A wait in a
 * beforeEach or an afterEach hook has the 10 s limit only. So the time of
 * the hooks does not use the body's budget, and a wait in the cleanup after
 * a slow, failed test does not end at once and add a second error. A retry
 * or a repeat gets its own budget, from its own body start.
 *
 * The pause between tries uses `setTimeout`. A test that fakes `setTimeout`
 * must move the fake clock, or the wait does not end.
 */
export async function waitFor(check: () => boolean, what: string): Promise<void> {
  const start = performance.now();
  const waitEnd = start + waitLimitMs;
  const budget = bodyBudget();
  const useBudget = budget !== undefined && budget.end < waitEnd;
  const end = useBudget ? budget.end : waitEnd;
  const endedBy = useBudget
    ? `the test's budget: its ${budget.testLimitMs} ms limit less ${budgetMarginMs} ms`
    : `the limit of ${waitLimitMs} ms for one wait`;
  for (let tries = 1; ; tries += 1) {
    if (check()) return;
    const now = performance.now();
    if (now >= end) {
      throw new Error(
        `timed out waiting for ${what}: ${Math.round(now - start)} ms, ${tries} ${tries === 1 ? "try" : "tries"} (${endedBy})`,
      );
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, pauseMs));
  }
}

/** A test body, as Vitest stores it. */
type TestBody = ReturnType<typeof TestRunner.getTestFn>;

/** The test body that runs now, and when it started on the `performance.now` clock. */
let runningBody: { test: RunnerTestCase; start: number } | undefined;

/** Each test's own body, kept while `markTestBody` has put a wrapper in its place. */
const ownBodies = new WeakMap<RunnerTestCase, TestBody>();

/**
 * Marks the start and the end of the running test's body, so that `waitFor`
 * can measure the budget from the body's start. Call it in a beforeEach
 * hook, in any order with the other hooks.
 *
 * Vitest reads a test's body after its beforeEach hooks, and starts the
 * test's own limit inside the body (checked on Vitest 4.1.10). So this puts
 * a wrapper in place of the body. The wrapper notes the start, runs the
 * body, and then puts the body back. When a later beforeEach hook fails, the
 * body does not run and the wrapper stays. Then the next attempt finds the
 * wrapper and uses it again, and does not wrap it twice.
 *
 * If a Vitest version stops calling the body this way, the wrapper does not
 * run, and waits have the 10 s limit only. The unit tests of the budget then
 * fail.
 */
export function markTestBody(): void {
  const test = TestRunner.getCurrentTest();
  if (test === undefined || ownBodies.has(test)) return;
  const body: TestBody | undefined = TestRunner.getTestFn(test);
  if (body === undefined) return;
  ownBodies.set(test, body);
  setFn(test, async () => {
    runningBody = { test, start: performance.now() };
    try {
      await body();
    } finally {
      runningBody = undefined;
      ownBodies.delete(test);
      setFn(test, body);
    }
  });
}

/**
 * The end of the running test body's budget, on the `performance.now`
 * clock. It is undefined outside a test body, or when the test has no time
 * limit.
 */
function bodyBudget(): { end: number; testLimitMs: number } | undefined {
  const test = TestRunner.getCurrentTest();
  if (test === undefined || runningBody?.test !== test) return undefined;
  // Vitest sets no limit for a timeout of 0 or less, or of Infinity.
  if (!(test.timeout > 0 && Number.isFinite(test.timeout))) return undefined;
  return { end: runningBody.start + test.timeout - budgetMarginMs, testLimitMs: test.timeout };
}
