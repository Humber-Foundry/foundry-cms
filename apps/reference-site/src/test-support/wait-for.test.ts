import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { waitFor } from "./wait-for";

/**
 * `waitFor` ends by the clock, not by a count of tries (#509). Each case uses
 * a fake clock, so no case takes real time. The fake clock moves
 * `setTimeout`, `performance.now` and `Date` together.
 *
 * Under load, one try took about 57 ms in the browser run: the 20 ms pause
 * plus about 37 ms of other work. To copy that cost, a check here moves the
 * fake clock 37 ms each time it runs.
 */

const fakeClock: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
};

/** The fake time that a check takes on each try under load. */
const checkCostMs = 37;

/** One slow try: the 20 ms pause and the check's cost. */
const slowTryMs = 20 + checkCostMs; // 20 ms: the wait's pause between tries

/** A check that never passes, and that costs `checkCostMs` of fake time on each try. */
function slowCheckThatCannotPass(): () => boolean {
  return () => {
    vi.advanceTimersByTime(checkCostMs);
    return false;
  };
}

/** How a wait ended, and the fake time it used. */
type WaitResult = { error: Error | undefined; ms: number };

/** Runs the wait on the fake clock, and returns how it ended and the fake time it used. */
async function runWait(
  check: () => boolean,
  what: string,
): Promise<WaitResult> {
  const start = performance.now();
  let error: Error | undefined;
  const done = waitFor(check, what).catch((caught: unknown) => {
    error = caught as Error;
  });
  await vi.runAllTimersAsync();
  await done;
  return { error, ms: performance.now() - start };
}

describe("waitFor in a test body (#509)", () => {
  beforeEach(() => {
    vi.useFakeTimers(fakeClock);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends a check that cannot pass with the named error, the time and the tries, within one slow try after 10 s", async () => {
    const { error, ms } = await runWait(slowCheckThatCannotPass(), "the impossible thing");

    expect(error?.message).toMatch(
      /^timed out waiting for the impossible thing: \d+ ms, \d+ (?:try|tries) \(the limit of 10000 ms for one wait\)$/u,
    );
    expect(ms).toBeGreaterThanOrEqual(10_000);
    expect(ms).toBeLessThanOrEqual(10_000 + slowTryMs);
  }, 15_000);

  it("lets a check that passes after 9.9 s pass", async () => {
    const start = performance.now();
    const { error } = await runWait(() => performance.now() - start >= 9_900, "the late thing");

    expect(error).toBeUndefined();
  }, 15_000);

  it("returns at once, with no pause, when the check passes on the first try", async () => {
    let tries = 0;
    const { error, ms } = await runWait(() => {
      tries += 1;
      return true;
    }, "the ready thing");

    expect(error).toBeUndefined();
    expect(tries).toBe(1);
    expect(ms).toBe(0);
  }, 15_000);

  it("ends a wait that starts 8 s into a 15 s test at the test's budget, 1.5 s before its limit, and says so", async () => {
    vi.advanceTimersByTime(8_000);
    const { error, ms } = await runWait(slowCheckThatCannotPass(), "the thing after the setup");

    expect(error?.message).toMatch(
      /^timed out waiting for the thing after the setup: \d+ ms, \d+ (?:try|tries) \(the test's budget: its 15000 ms limit less 1500 ms\)$/u,
    );
    // 15 s - 1.5 s - 8 s, less the real time between the test's start and
    // the fake clock's start. That time is a few ms. The check allows up to
    // 250 ms, for a slow machine.
    expect(ms).toBeGreaterThanOrEqual(5_500 - 250);
    expect(ms).toBeLessThanOrEqual(5_500 + slowTryMs);
  }, 15_000);

  it("takes the budget from the test's own limit, not from a fixed 15 s", async () => {
    vi.advanceTimersByTime(20_000);
    const { error, ms } = await runWait(slowCheckThatCannotPass(), "the thing in a longer test");

    expect(error?.message).toMatch(
      /\(the test's budget: its 30000 ms limit less 1500 ms\)$/u,
    );
    // 30 s - 1.5 s - 20 s.
    expect(ms).toBeGreaterThanOrEqual(8_500 - 250);
    expect(ms).toBeLessThanOrEqual(8_500 + slowTryMs);
  }, 30_000);
});

describe("waitFor in an afterEach hook (#509)", () => {
  afterEach(async () => {
    let hookWait: WaitResult;
    try {
      const start = performance.now();
      hookWait = await runWait(() => performance.now() - start >= 2_000, "the cleanup");
    } finally {
      vi.useRealTimers();
    }
    // The test used all of its budget, but a wait in a hook has the 10 s
    // limit only. So the cleanup still passes, and adds no error.
    expect(hookWait.error).toBeUndefined();
    expect(hookWait.ms).toBeGreaterThanOrEqual(2_000);
  });

  it("gives a wait after the test body the 10 s limit only, even when the test's budget is used", () => {
    vi.useFakeTimers(fakeClock);
    vi.advanceTimersByTime(14_900);
  }, 15_000);
});

describe("waitFor in a retried test (#509)", () => {
  let attempt = 0;

  // The first attempt uses up the budget and fails on purpose. Vitest keeps
  // the first attempt's start time for the retry. The fake clock is not
  // reset between the attempts, so the retry starts 14.9 s after that time.
  it(
    "gives a wait in a retry the 10 s limit only, because the retry keeps the first attempt's start time",
    { retry: 1, timeout: 15_000 },
    async () => {
      attempt += 1;
      if (attempt === 1) {
        vi.useFakeTimers(fakeClock);
        vi.advanceTimersByTime(14_900);
        throw new Error("the first attempt fails on purpose");
      }
      try {
        const start = performance.now();
        const { error, ms } = await runWait(
          () => performance.now() - start >= 2_000,
          "the thing in the retry",
        );

        expect(error).toBeUndefined();
        expect(ms).toBeGreaterThanOrEqual(2_000);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
