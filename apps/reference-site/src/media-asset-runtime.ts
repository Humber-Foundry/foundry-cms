import "server-only";

import {
  createInMemoryMediaContentCoordinator,
  createInMemoryMediaAssetStore,
  createInMemoryMediaSourceStore,
  createMediaAssetApplication,
  type ContentActorId,
  type InMemoryMediaContentCoordinator,
  type MediaAssetStore,
  type MediaSourceStore,
  createContentWorkspaceId,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";

import { loadHumanAccessEnvironment } from "./human-access-environment";
import {
  createMediaAssetApplicationForEnvironment,
  publishedMediaAssetUsage,
} from "./media-asset-environment-runtime";
import { readStoredDraftPhotos } from "./stored-draft-read";

export { MediaAssetConfigurationError } from "./media-asset-environment-runtime";

const localRuntime = globalThis as typeof globalThis & {
  __foundryMediaAssets?: MediaAssetStore;
  __foundryMediaSources?: MediaSourceStore;
  __foundryMediaContentCoordinator?: InMemoryMediaContentCoordinator;
};
localRuntime.__foundryMediaContentCoordinator ??=
  createInMemoryMediaContentCoordinator();
localRuntime.__foundryMediaAssets ??= createInMemoryMediaAssetStore({
  mediaContentCoordinator: localRuntime.__foundryMediaContentCoordinator,
});
localRuntime.__foundryMediaSources ??= createInMemoryMediaSourceStore();

export function localMediaAssetStore(): MediaAssetStore {
  return localRuntime.__foundryMediaAssets!;
}

export function localMediaContentCoordinator(): InMemoryMediaContentCoordinator {
  return localRuntime.__foundryMediaContentCoordinator!;
}

/**
 * The media library for the Next routes. In development it uses the local
 * in-memory stores. Otherwise it reads the Cloudflare context and builds the
 * same application the custom Worker builds from its own environment.
 */
export async function loadMediaAssetApplication(actorId: ContentActorId) {
  if (process.env.NODE_ENV === "development") {
    return createMediaAssetApplication({
      siteId: installedSiteDefinition.site.id,
      actorId,
      assets: localRuntime.__foundryMediaAssets!,
      sources: localRuntime.__foundryMediaSources!,
      mediaContentCoordinator: localRuntime.__foundryMediaContentCoordinator!,
      findAssetUsages: async (assetId) => {
        const usages = publishedMediaAssetUsage(assetId);
        const contentRuntime = globalThis as typeof globalThis & {
          __foundryContentRevisionStores?: Map<string, {
            getCurrent(): Promise<{
              definition: unknown;
              inputs: { schemaVersion: string };
            }>;
          }>;
        };
        // The same rule as D1: each draft is read through the stored-draft
        // gate, and a draft that cannot be read counts as using the photo
        // (#493). Every local draft belongs to the one local Owner.
        for (const [workspaceId, store] of contentRuntime.__foundryContentRevisionStores ?? []) {
          const current = await store.getCurrent();
          const draft = readStoredDraftPhotos(
            { definition: current.definition },
            current.inputs.schemaVersion,
          );
          if (!draft.readable) {
            usages.push({ kind: "unreadable_draft", owner: "you" });
          } else if (draft.photos.has(assetId)) {
            usages.push({ kind: "draft", workspaceId: createContentWorkspaceId(workspaceId) });
          }
        }
        return usages;
      },
    });
  }
  return createMediaAssetApplicationForEnvironment(
    await loadHumanAccessEnvironment(),
    actorId,
  );
}
