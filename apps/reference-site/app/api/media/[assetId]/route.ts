import {
  MediaSiteAccessError,
  createContentActorId,
  createMediaAssetId,
} from "@humber-foundry/application";
import {
  DuplicateEditableSiteFieldPathError,
  siteDefinitionMediaAssetIds,
} from "@humber-foundry/site-definition";

import {
  MediaAssetConfigurationError,
  loadMediaAssetApplication,
} from "../../../../src/media-asset-runtime";
import { listCampaignReferencedMediaAssetIds } from "../../../../src/campaign-runtime";
import { installedSite } from "@/foundry/site-definition.server";

const publicRendererActorId = createContentActorId(
  "integration-public-renderer",
);

export async function GET(
  _request: Request,
  context: { params: Promise<{ assetId: string }> },
) {
  try {
    const assetId = createMediaAssetId((await context.params).assetId);
    const published = await installedSite.application.queries.getPublishedSite();
    // A photo the published site references is public — whether it is placed
    // as a media occurrence or chosen for a page-component image field. A photo
    // a campaign references is public too, because a campaign image is meant to
    // be seen by every recipient. See ADR-0014.
    const isPublished =
      siteDefinitionMediaAssetIds(published).has(assetId) ||
      (await listCampaignReferencedMediaAssetIds()).has(assetId);
    if (!isPublished) return new Response(null, { status: 404 });
    const application = await loadMediaAssetApplication(publicRendererActorId);
    const source = await application.queries.getPublishedSource(assetId);
    if (source === null) return new Response(null, { status: 404 });
    return new Response(
      source.body instanceof Uint8Array
        ? (source.body.slice().buffer as ArrayBuffer)
        : source.body,
      {
        headers: {
          "cache-control": "public, max-age=300",
          "content-type": source.contentType,
          "x-content-type-options": "nosniff",
        },
      },
    );
  } catch (error) {
    // The validator refuses a definition whose language view cannot be made,
    // so this needs a published site that skipped it. The route cannot know
    // which photos are public, so it serves none and says why (ADR-0056).
    if (error instanceof DuplicateEditableSiteFieldPathError) {
      console.error(
        `The published site uses the field path ${error.path} twice, so no photo can be served.`,
      );
      return Response.json(
        { error: "published_site_invalid" },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    if (error instanceof TypeError || error instanceof MediaSiteAccessError) {
      return new Response(null, { status: 404 });
    }
    if (error instanceof MediaAssetConfigurationError) {
      return new Response(null, { status: 503 });
    }
    throw error;
  }
}
