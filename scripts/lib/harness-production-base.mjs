import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const repositoryRoot = resolve(import.meta.dirname, "..", "..");
const gitObjectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/**
 * The production base the harness gives the Worker as
 * `FOUNDRY_PRODUCTION_BASE`: the commit of the tree the harness builds, which
 * holds the bundled published content.
 *
 * An installation sets this value (README, "FOUNDRY_PRODUCTION_BASE"). A
 * harness build has no release marker, so without it every dashboard editing
 * page answers 404. In Product CI the commit is the pull request's merge
 * commit. The harness never starts the Worker without a valid value.
 */
export function harnessProductionBase({
  readHead = () =>
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repositoryRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
} = {}) {
  let head;
  try {
    head = readHead();
  } catch (error) {
    throw new Error(
      "The harness cannot start the Worker: `git rev-parse HEAD` failed, so there is no production base.",
      { cause: error },
    );
  }
  const commit = String(head).trim().toLowerCase();
  if (!gitObjectId.test(commit)) {
    throw new Error(
      "The harness cannot start the Worker: `git rev-parse HEAD` did not give a 40- or 64-character commit, so there is no production base.",
    );
  }
  return commit;
}
