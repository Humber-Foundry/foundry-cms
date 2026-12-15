import "server-only";

import {
  ContentRevisionConfigurationError,
  ContentWorkspaceAccessError,
  type ContentActorId,
  type ContentRevision,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  createMediaOccurrenceId,
  createMediaAssetId,
  type ContentWorkspaceId,
} from "@humber-foundry/application";

import {
  installedSiteDefinition,
  isInstalledSiteDefinition,
} from "../foundry/site-definition";
import { installedPageComponentRegistry } from "../foundry/page-components";
import type { SiteDefinition } from "@humber-foundry/site-definition";

import {
  createD1ContentRevisionStore,
  findLatestContentWorkspaceIdForActor,
  hydrateManagedBlogPosts,
} from "./d1-content-revision-store";
import {
  upgradeSiteDefinitionForCurrentSchema,
} from "./content-schema-recovery";
import {
  loadHumanAccessEnvironment,
  type HumanAccessEnvironment,
} from "./human-access-environment";
import {
  localMediaAssetStore,
  localMediaContentCoordinator,
} from "./media-asset-runtime";

type LocalContentRevisionStore = ReturnType<
  typeof createInMemoryContentRevisionStore
>;

const localRuntime = globalThis as typeof globalThis & {
  __foundryContentRevisionStores?: Map<string, LocalContentRevisionStore>;
  __foundryLocalRendererVersion?: string;
};
localRuntime.__foundryContentRevisionStores ??= new Map();
localRuntime.__foundryLocalRendererVersion ??=
  `local-runtime:${crypto.randomUUID()}`;

export { ContentRevisionConfigurationError };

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

export async function contentWorkspaceIdForActor(
  actorId: ContentActorId,
): Promise<ContentWorkspaceId> {
  return contentWorkspaceIdFromSeed(actorId);
}

export async function contentWorkspaceIdForMutation(
  actorId: ContentActorId,
  idempotencyKey: string,
): Promise<ContentWorkspaceId> {
  return contentWorkspaceIdFromSeed(`${actorId}:${idempotencyKey}`);
}

/**
 * The idempotency key the dashboard uses when it opens the default workspace
 * for somebody who does not have one yet.
 *
 * `create` never stores or compares this key. A default workspace is created
 * once because its id is derived from the actor and the inserts ignore a row
 * that is already there. The key only has to pass the application's format
 * check, so one fixed value keeps a first visit free of per-request state.
 */
export const openDefaultWorkspaceIdempotencyKey =
  "dashboard-open-default-workspace";

/**
 * Open the actor's own draft workspace, and create it when this is their first
 * visit.
 *
 * This is the single operation behind both ways of getting a default
 * workspace: the `create_default_workspace` API operation and the dashboard's
 * own first visit. Both therefore apply the same capability check and write
 * the same rows. Neither writes a revision audit event, because revision 0 is
 * a copy of the published site rather than somebody's edit. The API operation
 * additionally checks request integrity, which a page render cannot; ADR-0005
 * records why that is allowed for this one write.
 *
 * Creation is idempotent and stays correct when two first requests arrive
 * together. The workspace id is derived from the actor, so both requests aim
 * at one row: the workspace insert ignores a conflict, and revision 0 is only
 * inserted when it is absent. Both requests then read the same revision. The
 * site-wide blog-post rows written in the same batch can only advance a post
 * to its next revision, which a copy of the published posts never is.
 */
export async function openDefaultContentWorkspace(
  actorId: ContentActorId,
  idempotencyKey: string,
  environmentOverride?: HumanAccessEnvironment,
): Promise<
  Readonly<{ workspaceId: ContentWorkspaceId; revision: ContentRevision }>
> {
  const workspaceId = await contentWorkspaceIdForActor(actorId);
  const application = await loadContentRevisionApplication(
    workspaceId,
    actorId,
    environmentOverride,
  );
  const revision = await application.commands.create({
    actorId,
    workspaceId,
    idempotencyKey,
  });
  return { workspaceId, revision };
}

export async function latestContentWorkspaceIdForActor(
  actorId: ContentActorId,
): Promise<ContentWorkspaceId | null> {
  if (process.env.NODE_ENV === "development") {
    // Development only, and it orders by the revision's own `createdAt`. The
    // production path orders by the workspace's `updated_at` and skips a
    // workspace that is not open.
    let latest:
      | Readonly<{ workspaceId: ContentWorkspaceId; createdAt: string }>
      | undefined;
    for (const [workspaceId, store] of localRuntime
      .__foundryContentRevisionStores!) {
      try {
        await store.requireAccess(actorId);
        const current = await store.getCurrent();
        if (
          latest === undefined ||
          current.createdAt > latest.createdAt ||
          (current.createdAt === latest.createdAt &&
            workspaceId > latest.workspaceId)
        ) {
          latest = {
            workspaceId: createContentWorkspaceId(workspaceId),
            createdAt: current.createdAt,
          };
        }
      } catch (error) {
        if (!(error instanceof ContentWorkspaceAccessError)) {
          throw error;
        }
      }
    }
    return latest?.workspaceId ?? null;
  }
  const environment = await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  return findLatestContentWorkspaceIdForActor(
    environment.FOUNDRY_DB,
    installedSiteDefinition.site.id,
    actorId,
  );
}

async function contentWorkspaceIdFromSeed(
  seed: string,
): Promise<ContentWorkspaceId> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      `${installedSiteDefinition.site.id}:${seed}`,
    ),
  );
  const suffix = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
  return createContentWorkspaceId(`workspace_${suffix}`);
}

function applicationFor({
  workspaceId,
  actorId,
  store,
  rendererVersion,
  productionBaseCommit,
  initialDefinition,
  initialCreatedBy,
  authorizeLanguageSettings,
}: {
  workspaceId: ContentWorkspaceId;
  actorId: ContentActorId;
  store: LocalContentRevisionStore;
  rendererVersion: string;
  productionBaseCommit: string;
  initialDefinition?: SiteDefinition;
  initialCreatedBy?: ContentActorId;
  authorizeLanguageSettings?: () => Promise<unknown>;
}) {
  return createContentRevisionApplication({
    siteDefinition: installedSiteDefinition,
    authorizeLanguageSettings,
    pageComponents: installedPageComponentRegistry,
    isDefinition: isInstalledSiteDefinition,
    initialDefinition,
    initialCreatedBy,
    store,
    workspaceId,
    actorId,
    rendererVersion,
    productionBase: (contentHash) =>
      isGitObjectId(productionBaseCommit)
        ? gitContentProductionBase(productionBaseCommit, contentHash)
        : `${productionBaseCommit}@content:${contentHash}`,
  });
}

function cropsMatch(
  left:
    | Readonly<{ x: number; y: number; width: number; height: number }>
    | null,
  right:
    | Readonly<{ x: number; y: number; width: number; height: number }>
    | null,
): boolean {
  return (
    (left === null && right === null) ||
    (left !== null &&
      right !== null &&
      left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height)
  );
}

/**
 * The content revision application for one workspace and actor. Give
 * `authorizeLanguageSettings` only where a person signed in, so the command
 * that changes the site languages can check that this person is the Owner.
 * Without it, that command refuses every caller.
 */
export async function loadContentRevisionApplication(
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
  environmentOverride?: HumanAccessEnvironment,
  { authorizeLanguageSettings }: {
    authorizeLanguageSettings?: () => Promise<unknown>;
  } = {},
) {
  if (
    process.env.NODE_ENV === "development" &&
    environmentOverride === undefined
  ) {
    let store =
      localRuntime.__foundryContentRevisionStores!.get(workspaceId);
    if (store === undefined) {
      const mediaAssets = localMediaAssetStore();
      store = createInMemoryContentRevisionStore({
        mediaContentCoordinator: localMediaContentCoordinator(),
        isMediaAssetAvailable: async (assetId) => {
          try {
            return (await mediaAssets.getAsset(
              installedSiteDefinition.site.id,
              createMediaAssetId(assetId),
            )) !== null;
          } catch {
            return false;
          }
        },
        isMediaOccurrenceCurrent: async (expected) => {
          const current = await mediaAssets.getOccurrence(
            installedSiteDefinition.site.id,
            workspaceId,
            createMediaOccurrenceId(expected.occurrenceId),
          );
          return (
            current !== null &&
            current.revision === expected.revision &&
            current.assetId === expected.assetId &&
            cropsMatch(current.crop, expected.crop)
          );
        },
      });
      localRuntime.__foundryContentRevisionStores!.set(workspaceId, store);
    }
    return applicationFor({
      workspaceId,
      actorId,
      store,
      rendererVersion: localRuntime.__foundryLocalRendererVersion!,
      productionBaseCommit:
        `local-source:${localRuntime.__foundryLocalRendererVersion}`,
      authorizeLanguageSettings,
    });
  }

  const environment =
    environmentOverride ?? await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const { rendererVersion, productionBaseCommit } =
    resolveContentReleaseInputs(environment);
  const initialDefinition = await hydrateManagedBlogPosts(
    environment.FOUNDRY_DB,
    installedSiteDefinition,
  );
  return applicationFor({
    workspaceId,
    actorId,
    store: createD1ContentRevisionStore(
      environment.FOUNDRY_DB,
      installedSiteDefinition.site.id,
      workspaceId,
    ),
    rendererVersion,
    productionBaseCommit,
    initialDefinition,
    authorizeLanguageSettings,
  });
}

export async function loadRestoredContentRevisionApplication(
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
  definition: SiteDefinition,
  environmentOverride?: HumanAccessEnvironment,
) {
  let currentDefinition: SiteDefinition;
  try {
    currentDefinition =
      upgradeSiteDefinitionForCurrentSchema(definition);
  } catch {
    throw new ContentRevisionConfigurationError();
  }
  if (
    currentDefinition.site.id !== installedSiteDefinition.site.id ||
    currentDefinition.schemaVersion !== installedSiteDefinition.schemaVersion ||
    currentDefinition.definitionVersion !==
      installedSiteDefinition.definitionVersion
  ) {
    throw new ContentRevisionConfigurationError();
  }
  if (
    process.env.NODE_ENV === "development" &&
    environmentOverride === undefined
  ) {
    let store =
      localRuntime.__foundryContentRevisionStores!.get(workspaceId);
    if (store === undefined) {
      store = createInMemoryContentRevisionStore();
      localRuntime.__foundryContentRevisionStores!.set(workspaceId, store);
    }
    return applicationFor({
      workspaceId,
      actorId,
      store,
      rendererVersion: localRuntime.__foundryLocalRendererVersion!,
      productionBaseCommit:
        `local-source:${localRuntime.__foundryLocalRendererVersion}`,
      initialDefinition: currentDefinition,
      initialCreatedBy: actorId,
    });
  }
  const environment =
    environmentOverride ?? await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const { rendererVersion, productionBaseCommit } =
    resolveContentReleaseInputs(environment);
  return applicationFor({
    workspaceId,
    actorId,
    store: createD1ContentRevisionStore(
      environment.FOUNDRY_DB,
      installedSiteDefinition.site.id,
      workspaceId,
    ),
    rendererVersion,
    productionBaseCommit,
    initialDefinition: currentDefinition,
    initialCreatedBy: actorId,
  });
}

export async function requireExistingContentWorkspaceAccess(
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
): Promise<void> {
  if (process.env.NODE_ENV === "development") {
    const store = localRuntime.__foundryContentRevisionStores!.get(workspaceId);
    if (store === undefined) {
      throw new ContentWorkspaceAccessError();
    }
    await store.requireAccess(actorId);
    return;
  }
  const environment = await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  await createD1ContentRevisionStore(
    environment.FOUNDRY_DB,
    installedSiteDefinition.site.id,
    workspaceId,
  ).requireAccess(actorId);
}
