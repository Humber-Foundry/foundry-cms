import {
  createMediaAssetApplication,
  type ContentActorId,
  type MediaAssetId,
  type MediaAssetUsage,
} from "@humber-foundry/application";
import { siteDefinitionReferencedMediaAssetIds } from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";

import { createD1MediaAssetStore } from "./d1-media-asset-store";
import type { HumanAccessEnvironment } from "./human-access-configuration";
import { findOpenDraftPhotoUsages } from "./media-asset-usages";
import { createR2MediaSourceStore } from "./r2-media-source-store";

export class MediaAssetConfigurationError extends Error {
  constructor() {
    super("media_assets_not_configured");
    this.name = "MediaAssetConfigurationError";
  }
}

/** Whether the installed, published site shows this photo. */
export function publishedMediaAssetUsage(
  assetId: MediaAssetId,
): MediaAssetUsage[] {
  return siteDefinitionReferencedMediaAssetIds(installedSiteDefinition).has(
    assetId,
  )
    ? [{ kind: "published" }]
    : [];
}

/**
 * The media library for one actor, from the given environment's D1 database
 * and R2 bucket. It has no `server-only` guard and never reads the Cloudflare
 * context itself, so the custom Worker's MCP runtime can use it with the
 * Worker's own environment (#387).
 */
export function createMediaAssetApplicationForEnvironment(
  environment: HumanAccessEnvironment,
  actorId: ContentActorId,
) {
  const database = environment.FOUNDRY_DB;
  if (database === undefined || environment.FOUNDRY_MEDIA === undefined) {
    throw new MediaAssetConfigurationError();
  }
  return createMediaAssetApplication({
    siteId: installedSiteDefinition.site.id,
    actorId,
    assets: createD1MediaAssetStore(database),
    sources: createR2MediaSourceStore(environment.FOUNDRY_MEDIA),
    findAssetUsages: async (assetId) => [
      ...publishedMediaAssetUsage(assetId),
      ...(await findOpenDraftPhotoUsages(
        database,
        installedSiteDefinition.site.id,
        assetId,
        actorId,
      )),
    ],
  });
}
