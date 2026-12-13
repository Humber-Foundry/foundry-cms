import { siteDefinitionMediaAssetIds } from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "@/foundry/site-definition";

export const dynamic = "force-static";

/**
 * The IDs of the photos the published site shows, in any language (ADR-0056).
 *
 * Next.js prerenders this list at build time. The static copy step reads it
 * from `.next` and copies these photos, and only these, into the static
 * assets. The copy step does not publish the list itself.
 */
export function GET() {
  return Response.json(
    [...siteDefinitionMediaAssetIds(installedSiteDefinition)].sort(),
  );
}
