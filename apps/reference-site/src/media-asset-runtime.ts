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
  type MediaAssetId,
  type MediaAssetUsage,
  createContentWorkspaceId,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";
import { siteDefinitionReferencedMediaAssetIds, type SiteDefinition } from "@humber-foundry/site-definition";

import { createD1MediaAssetStore } from "./d1-media-asset-store";
import { findOpenDraftPhotoUsages } from "./media-asset-usages";
import { loadHumanAccessEnvironment } from "./human-access-environment";
import { createR2MediaSourceStore } from "./r2-media-source-store";

export class MediaAssetConfigurationError extends Error {
  constructor() {
    super("media_assets_not_configured");
    this.name = "MediaAssetConfigurationError";
  }
}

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

export async function loadMediaAssetApplication(actorId: ContentActorId) {
  const publishedIds = siteDefinitionReferencedMediaAssetIds(installedSiteDefinition);
  const publishedUsage = (assetId: MediaAssetId): MediaAssetUsage[] =>
    publishedIds.has(assetId) ? [{ kind: "published" }] : [];
  if (process.env.NODE_ENV === "development") {
    return createMediaAssetApplication({
      siteId: installedSiteDefinition.site.id,
      actorId,
      assets: localRuntime.__foundryMediaAssets!,
      sources: localRuntime.__foundryMediaSources!,
      mediaContentCoordinator: localRuntime.__foundryMediaContentCoordinator!,
      findAssetUsages: async (assetId) => {
        const usages = publishedUsage(assetId);
        const contentRuntime = globalThis as typeof globalThis & {
          __foundryContentRevisionStores?: Map<string, { getCurrent(): Promise<{ definition: SiteDefinition }> }>;
        };
        for (const [workspaceId, store] of contentRuntime.__foundryContentRevisionStores ?? []) {
          if (siteDefinitionReferencedMediaAssetIds((await store.getCurrent()).definition).has(assetId)) {
            usages.push({ kind: "draft", workspaceId: createContentWorkspaceId(workspaceId) });
          }
        }
        return usages;
      },
    });
  }
  const environment = await loadHumanAccessEnvironment();
  if (
    environment.FOUNDRY_DB === undefined ||
    environment.FOUNDRY_MEDIA === undefined
  ) {
    throw new MediaAssetConfigurationError();
  }
  return createMediaAssetApplication({
    siteId: installedSiteDefinition.site.id,
    actorId,
    assets: createD1MediaAssetStore(environment.FOUNDRY_DB),
    sources: createR2MediaSourceStore(environment.FOUNDRY_MEDIA),
    findAssetUsages: async (assetId) => {
      return [
        ...publishedUsage(assetId),
        ...await findOpenDraftPhotoUsages(
          environment.FOUNDRY_DB!,
          installedSiteDefinition.site.id,
          assetId,
          actorId,
        ),
      ];
    },
  });
}
