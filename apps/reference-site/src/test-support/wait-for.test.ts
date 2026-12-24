import { afterEach, beforeEach, describe, expect, it, TestRunner, vi } from "vitest";

import { markTestBody, waitFor } from "./wait-for";

/**
 * `waitFor` ends by the clock, not by a count of tries (#509). Each case uses
 * a fake clock, so no case takes real time. The fake clock moves
 * `setTimeout`, `performance.now` and `Date` together. Each describe block
 * starts the fake clock in a beforeEach hook, before the test body starts,
 * so the body's start is on the fake clock too.
 *
 * Under load, one try took about 57 ms in the browser run: the 20 ms pause
 * plus about 37 ms of other work. To copy that cost, a check here moves the
 * fake clock 37 ms each time it runs.
 *
 * The cases that expect the test's budget also show that `markTestBody`
 * puts its wrapper in the place where Vitest reads the test body. If it
 * does not, the budget never applies, and those cases fail.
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

/** A check that passes `ms` of fake time after it is made. */
function checkThatPassesAfter(ms: number): () => boolean {
  const start = performance.now();
  return () => performance.now() - start >= ms;
}

/** How a wait ended, and the fake time it used. */
type WaitResult = { error: Error | undefined; ms: number };

/** Runs the wait on the fake clock, and returns how it ended and the fake time it used. */
async function runWait(check: () => boolean, what: string): Promise<WaitResult> {
  const start = performance.now();
  let error: Error | undefined;
  const done = waitFor(check, what).catch((caught: unknown) => {
    error = caught as Error;
  });
  await vi.runAllTimersAsync();
  await done;
  return { error, ms: performance.now() - start };
}

const tenSecondLimit = /\(the limit of 10000 ms for one wait\)$/u;
const budgetOf15s = /\(the test's budget: its 15000 ms limit less 1500 ms\)$/u;

/** Starts the fake clock, unless an earlier attempt of the same test started it. */
function startFakeClock(): void {
  if (!vi.isFakeTimers()) vi.useFakeTimers(fakeClock);
}

describe("waitFor in a test body (#509)", () => {
  beforeEach(markTestBody);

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
    const { error } = await runWait(checkThatPassesAfter(9_900), "the late thing");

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
    // 15 s - 1.5 s - 8 s.
    expect(ms).toBeGreaterThanOrEqual(5_500);
    expect(ms).toBeLessThanOrEqual(5_500 + slowTryMs);
  }, 15_000);

  it("takes the budget from the test's own limit, not from a fixed 15 s", async () => {
    vi.advanceTimersByTime(20_000);
    const { error, ms } = await runWait(slowCheckThatCannotPass(), "the thing in a longer test");

    expect(error?.message).toMatch(/\(the test's budget: its 30000 ms limit less 1500 ms\)$/u);
    // 30 s - 1.5 s - 20 s.
    expect(ms).toBeGreaterThanOrEqual(8_500);
    expect(ms).toBeLessThanOrEqual(8_500 + slowTryMs);
  }, 30_000);
});

describe("waitFor after a slow beforeEach hook (#509)", () => {
  beforeEach(markTestBody);

  beforeEach(() => {
    vi.useFakeTimers(fakeClock);
    // A slow hook. Vitest starts the test's own limit after it.
    vi.advanceTimersByTime(4_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("measures the budget from the body's start, so the hook's 4 s do not end a passing wait", async () => {
    // 9.9 s into the body: 13.9 s after the test started, but 3.6 s before
    // the body's budget ends.
    vi.advanceTimersByTime(9_900);
    const passing = await runWait(checkThatPassesAfter(100), "the thing that comes 100 ms later");

    expect(passing.error).toBeUndefined();

    // A wait that cannot pass ends at the body's budget: 13.5 s after the
    // body's start, so 3.5 s after this wait starts.
    const failing = await runWait(() => false, "the thing that never comes");

    expect(failing.error?.message).toMatch(budgetOf15s);
    expect(failing.ms).toBeGreaterThanOrEqual(3_500);
    expect(failing.ms).toBeLessThanOrEqual(3_500 + 20);
  }, 15_000);
});

describe("waitFor in a beforeEach hook (#509)", () => {
  let hookWait: WaitResult | undefined;

  beforeEach(markTestBody);

  beforeEach(async () => {
    vi.useFakeTimers(fakeClock);
    vi.advanceTimersByTime(8_000);
    hookWait = await runWait(slowCheckThatCannotPass(), "the thing in the hook");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives a wait in a beforeEach hook the 10 s limit only, not the test's budget", () => {
    expect(hookWait?.error?.message).toMatch(tenSecondLimit);
    expect(hookWait?.ms).toBeGreaterThanOrEqual(10_000);
    expect(hookWait?.ms).toBeLessThanOrEqual(10_000 + slowTryMs);
  }, 15_000);
});

describe("waitFor in an afterEach hook (#509)", () => {
  beforeEach(markTestBody);

  afterEach(async () => {
    let hookWait: WaitResult;
    try {
      hookWait = await runWait(checkThatPassesAfter(2_000), "the cleanup");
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

  beforeEach(markTestBody);

  // The fake clock is not started again for the retry. So the retry's body
  // starts 14.9 s after the first attempt's body.
  beforeEach(startFakeClock);

  afterEach(() => {
    if (attempt === 2) vi.useRealTimers();
  });

  it(
    "gives a retry its own budget, measured from the retry's body start",
    { retry: 1, timeout: 15_000 },
    async () => {
      attempt += 1;
      if (attempt === 1) {
        vi.advanceTimersByTime(14_900);
        throw new Error("the first attempt fails on purpose");
      }
      vi.advanceTimersByTime(8_000);
      const { error, ms } = await runWait(() => false, "the thing in the retry");

      expect(error?.message).toMatch(budgetOf15s);
      // 15 s - 1.5 s - 8 s, from the retry's own body start.
      expect(ms).toBeGreaterThanOrEqual(5_500);
      expect(ms).toBeLessThanOrEqual(5_500 + 20);
    },
  );
});

describe("waitFor in a test whose beforeEach hook fails once (#509)", () => {
  let attempt = 0;
  let ownBody: unknown;

  // The hook keeps the test's own body before it puts in the wrapper. On
  // the first attempt it fails after the wrapper is in place, so the body
  // does not run and the wrapper stays for the retry.
  beforeEach(() => {
    attempt += 1;
    startFakeClock();
    const test = TestRunner.getCurrentTest()!;
    ownBody ??= TestRunner.getTestFn(test);
    markTestBody();
    if (attempt === 1) throw new Error("the first beforeEach fails on purpose");
  });

  afterEach(() => {
    if (attempt !== 2) return;
    vi.useRealTimers();
    // One wrapper only: after the retry, the test's own body is back in place.
    expect(TestRunner.getTestFn(TestRunner.getCurrentTest()!)).toBe(ownBody);
  });

  it(
    "gives the retry one budget, from its own body start, and puts the test's own body back",
    { retry: 1, timeout: 15_000 },
    async () => {
      vi.advanceTimersByTime(8_000);
      const { error, ms } = await runWait(() => false, "the thing after a failed hook");

      expect(error?.message).toMatch(budgetOf15s);
      // 15 s - 1.5 s - 8 s, from this body's start.
      expect(ms).toBeGreaterThanOrEqual(5_500);
      expect(ms).toBeLessThanOrEqual(5_500 + 20);
    },
  );
});
