import { ContentRevisionConfigurationError } from "@humber-foundry/application";

import type { HumanAccessEnvironment } from "./human-access-configuration";

/**
 * The release commit and the renderer version of content revisions.
 * `resolveContentReleaseInputs` is the only function in the app that finds
 * the release commit (#386). The Next runtime (`content-revision-runtime.ts`)
 * and the Worker runtime (`content-revision-environment-runtime.ts`) both
 * call it.
 *
 * This module does not import "server-only", because the custom Worker
 * reaches it outside the Next server build.
 */

export function isGitObjectId(value: string): boolean {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}

export function gitContentProductionBase(
  commit: string,
  contentHash: string,
): string {
  if (!isGitObjectId(commit) || !/^[a-f0-9]{64}$/u.test(contentHash)) {
    throw new ContentRevisionConfigurationError();
  }
  return `git:${commit}@content:${contentHash}`;
}

/**
 * The release commit is the build's embedded release marker when it is a Git
 * object id. A build with no marker embeds `""` (`next.config.ts`). Then the
 * release commit is the installation's `FOUNDRY_PRODUCTION_BASE`. With
 * neither a valid marker nor a valid `FOUNDRY_PRODUCTION_BASE`, this throws
 * `ContentRevisionConfigurationError`.
 */
export function resolveContentReleaseInputs(
  environment: HumanAccessEnvironment,
  embeddedReleaseCommit = process.env.FOUNDRY_RELEASE_COMMIT_SHA,
) {
  const releaseCommit =
    embeddedReleaseCommit !== undefined &&
    isGitObjectId(embeddedReleaseCommit)
      ? embeddedReleaseCommit
      : environment.FOUNDRY_PRODUCTION_BASE;
  const rendererVersion =
    releaseCommit ??
    environment.CF_VERSION_METADATA?.id ??
    environment.FOUNDRY_RENDERER_VERSION;
  if (
    releaseCommit === undefined ||
    !isGitObjectId(releaseCommit) ||
    rendererVersion === undefined ||
    rendererVersion.trim() === ""
  ) {
    throw new ContentRevisionConfigurationError();
  }
  return {
    productionBaseCommit: releaseCommit,
    rendererVersion,
  };
}
