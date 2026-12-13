import {
  DuplicateEditableSiteFieldPathError,
  siteDefinitionMediaAssetIds,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "@/foundry/site-definition";

export const dynamic = "force-static";

/**
 * The ids of the photos the published site shows, in any language (ADR-0056).
 *
 * Next.js prerenders this list at build time. The static copy step reads it
 * from `.next` and copies these photos, and only these, into the static
 * assets. The copy step does not publish the list itself.
 *
 * If a language view of the site cannot be made, the build stops here with
 * the reason. It never gives a smaller list.
 */
export function GET() {
  let ids: ReadonlySet<string>;
  try {
    ids = siteDefinitionMediaAssetIds(installedSiteDefinition);
  } catch (error) {
    if (error instanceof DuplicateEditableSiteFieldPathError) {
      throw new Error(
        `The published site uses the field path ${error.path} twice. Give one of the two parts another id, then build again.`,
        { cause: error },
      );
    }
    throw error;
  }
  return Response.json([...ids].sort());
}
