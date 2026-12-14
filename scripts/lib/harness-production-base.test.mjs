import { describe, expect, it } from "vitest";

import { harnessProductionBase } from "./harness-production-base.mjs";

describe("harnessProductionBase", () => {
  it("gives the commit the harness builds", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";

    expect(harnessProductionBase({ readHead: () => `${commit}\n` })).toBe(
      commit,
    );
  });

  it("accepts a 64-character commit", () => {
    const commit = "ab".repeat(32);

    expect(harnessProductionBase({ readHead: () => commit })).toBe(commit);
  });

  it("stops in plain words when the commit is not a Git object ID", () => {
    expect(() => harnessProductionBase({ readHead: () => "HEAD\n" })).toThrow(
      "The harness cannot start the Worker: `git rev-parse HEAD` did not give a 40- or 64-character commit, so there is no production base.",
    );
  });

  it("stops in plain words when Git cannot read the commit", () => {
    expect(() =>
      harnessProductionBase({
        readHead: () => {
          throw new Error("not a git repository");
        },
      }),
    ).toThrow(
      "The harness cannot start the Worker: `git rev-parse HEAD` failed, so there is no production base.",
    );
  });
});
