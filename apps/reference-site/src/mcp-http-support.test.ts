import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRequestExecutionContext,
  RequestCancelledError,
  RequestDeadlineExceededError,
} from "./mcp-http-support";

// Each test controls the request deadline with fake timers, so machine load
// cannot change when the deadline fires.
function contextWithDeferredWork(milliseconds = 10) {
  const deferred: Promise<unknown>[] = [];
  const { context, dispose } = createRequestExecutionContext(
    milliseconds,
    (promise) => {
      deferred.push(promise);
    },
  );
  return { context, dispose, deferred };
}

describe("request execution context", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the interruption that stopped the request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const running = contextWithDeferredWork();
    expect(running.context.interruption()).toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    expect(running.context.interruption()).toBe("deadline");
    running.dispose();

    const cancelled = contextWithDeferredWork();
    cancelled.context.cancel();
    expect(cancelled.context.interruption()).toBe("cancelled");
    cancelled.dispose();
  });

  it("still refuses to start work after the deadline without the option", async () => {
    // The joined audits and the denied audits use finishDurably without the
    // option. Their behaviour must not change: no work starts after the
    // deadline, and nothing goes to deferred Worker work.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { context, dispose, deferred } = contextWithDeferredWork();
    await vi.advanceTimersByTimeAsync(10);
    let started = 0;
    await expect(
      context.finishDurably(async () => {
        started += 1;
      }),
    ).rejects.toBeInstanceOf(RequestDeadlineExceededError);
    expect(started).toBe(0);
    expect(deferred).toEqual([]);
    dispose();
  });

  it("still refuses to start work after a cancel without the option", async () => {
    const { context, dispose, deferred } = contextWithDeferredWork();
    context.cancel();
    let started = 0;
    await expect(
      context.finishDurably(async () => {
        started += 1;
      }),
    ).rejects.toBeInstanceOf(RequestCancelledError);
    expect(started).toBe(0);
    expect(deferred).toEqual([]);
    dispose();
  });

  it("starts work after the deadline with the option and finishes it as deferred Worker work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { context, dispose, deferred } = contextWithDeferredWork();
    await vi.advanceTimersByTimeAsync(10);
    let release: (() => void) | undefined;
    const written: string[] = [];
    await expect(
      context.finishDurably(
        async () => {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          written.push("row");
        },
        { startAfterInterruption: true },
      ),
    ).rejects.toBeInstanceOf(RequestDeadlineExceededError);
    expect(deferred).toHaveLength(1);
    expect(written).toEqual([]);
    release?.();
    await Promise.all(deferred);
    expect(written).toEqual(["row"]);
    dispose();
  });

  it("starts work after a cancel with the option and finishes it as deferred Worker work", async () => {
    const { context, dispose, deferred } = contextWithDeferredWork();
    context.cancel();
    const written: string[] = [];
    await expect(
      context.finishDurably(
        async () => {
          written.push("row");
        },
        { startAfterInterruption: true },
      ),
    ).rejects.toBeInstanceOf(RequestCancelledError);
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(written).toEqual(["row"]);
    dispose();
  });

  it("returns the result with the option when the request is not interrupted", async () => {
    const { context, dispose, deferred } = contextWithDeferredWork(5_000);
    await expect(
      context.finishDurably(async () => "done", {
        startAfterInterruption: true,
      }),
    ).resolves.toBe("done");
    expect(deferred).toEqual([]);
    dispose();
  });
});
