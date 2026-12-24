import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { waitFor } from "./wait-for";

/**
 * `waitFor` in the browser runner (#509). The unit test (wait-for.test.ts)
 * shows the limits in Node. These cases show that the browser runner calls
 * the test body through the wrapper that browser-test-setup.ts puts in with
 * `markTestBody`. If it does not, the budget never applies, and the first
 * case fails.
 *
 * Each case uses a fake clock that the beforeEach hook starts, before the
 * test body starts.
 */

const fakeClock: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
};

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

/**
 * A check that never passes, and that moves the fake clock 37 ms on each
 * try, as a slow try under load does. In the browser runner each try also
 * takes real time, so fewer tries keep a 10 s wait inside Vitest's 10 s
 * limit for a hook.
 */
function slowCheckThatCannotPass(): () => boolean {
  return () => {
    vi.advanceTimersByTime(37);
    return false;
  };
}

/** A check that passes `ms` of fake time after it is made. */
function checkThatPassesAfter(ms: number): () => boolean {
  const start = performance.now();
  return () => performance.now() - start >= ms;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("waitFor after a slow beforeEach hook, in the browser (#509)", () => {
  beforeEach(() => {
    vi.useFakeTimers(fakeClock);
    vi.advanceTimersByTime(4_000);
  });

  it("measures the budget from the body's start, so the hook's 4 s do not end a passing wait", async () => {
    vi.advanceTimersByTime(9_900);
    const passing = await runWait(checkThatPassesAfter(100), "the thing that comes 100 ms later");

    expect(passing.error).toBeUndefined();

    const failing = await runWait(() => false, "the thing that never comes");

    expect(failing.error?.message).toMatch(
      /\(the test's budget: its 15000 ms limit less 1500 ms\)$/u,
    );
    expect(failing.ms).toBeGreaterThanOrEqual(3_500);
    expect(failing.ms).toBeLessThanOrEqual(3_500 + 20);
  });
});

describe("waitFor in a beforeEach hook, in the browser (#509)", () => {
  let hookWait: WaitResult | undefined;

  beforeEach(async () => {
    vi.useFakeTimers(fakeClock);
    vi.advanceTimersByTime(8_000);
    hookWait = await runWait(slowCheckThatCannotPass(), "the thing in the hook");
  });

  it("gives a wait in a beforeEach hook the 10 s limit only, not the test's budget", () => {
    expect(hookWait?.error?.message).toMatch(/\(the limit of 10000 ms for one wait\)$/u);
    expect(hookWait?.ms).toBeGreaterThanOrEqual(10_000);
    // One slow try past 10 s: the 20 ms pause and the check's 37 ms.
    expect(hookWait?.ms).toBeLessThanOrEqual(10_000 + 57);
  });
});
