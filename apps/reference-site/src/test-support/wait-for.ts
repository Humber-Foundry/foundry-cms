import { TestRunner } from "vitest";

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
 * The budget applies only while the test body runs. Vitest marks the test
 * "pass" or "fail" when its body ends, and before it runs the afterEach
 * hooks. So a wait in an afterEach hook has the 10 s limit only. For
 * example, a wait in the cleanup after a slow, failed test does not end at
 * once because the budget is used. So it does not add a second error.
 *
 * Limits of the budget:
 * - It is measured from the test's start, which is before its beforeEach
 *   hooks. Vitest starts the test's own limit after those hooks. So the
 *   budget can end a little early, never late.
 * - Vitest keeps the first attempt's start time for a retry or a repeat. So
 *   the budget applies only to the first attempt. A retry or a repeat has
 *   the 10 s limit only.
 * - After an `expect.soft` failure, the test is already marked "fail". Its
 *   later waits have the 10 s limit only.
 *
 * The pause between tries uses `setTimeout`. A test that fakes `setTimeout`
 * must move the fake clock, or the wait does not end.
 *
 * This reads the running test from Vitest (checked on Vitest 4.1.10). The
 * unit tests in wait-for.test.ts show that the budget applies.
 */
export async function waitFor(check: () => boolean, what: string): Promise<void> {
  const start = performance.now();
  const waitEnd = start + waitLimitMs;
  const budget = testBudget(start);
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

/**
 * The end of the running test's budget, on the `performance.now` clock. It
 * is undefined outside the body of a test's first attempt, or when the test
 * has no time limit.
 */
function testBudget(waitStart: number): { end: number; testLimitMs: number } | undefined {
  const test = TestRunner.getCurrentTest();
  const result = test?.result;
  if (
    test === undefined ||
    result?.state !== "run" ||
    result.startTime === undefined ||
    (result.retryCount ?? 0) > 0 ||
    (result.repeatCount ?? 0) > 0
  ) {
    return undefined;
  }
  // Vitest sets no limit for a timeout of 0 or less, or of Infinity.
  if (!(test.timeout > 0 && Number.isFinite(test.timeout))) return undefined;
  // The test's start time is on the `Date.now` clock.
  const budgetLeft = result.startTime + test.timeout - budgetMarginMs - Date.now();
  return { end: waitStart + budgetLeft, testLimitMs: test.timeout };
}
