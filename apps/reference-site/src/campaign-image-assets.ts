import type { CampaignRevision } from "@humber-foundry/application";
import {
  mediaAssetIdFromImageAddress,
  type RichTextDocument,
} from "@humber-foundry/site-definition";

function collectBodyImageAssetIds(
  document: RichTextDocument,
  into: Set<string>,
): void {
  for (const block of document.children) {
    if (block.type !== "image") continue;
    const assetId = mediaAssetIdFromImageAddress(block.src);
    if (assetId !== null) into.add(assetId);
  }
}

/**
 * Every gallery asset one campaign revision's images reference: the header
 * and share images, and each picture in the email body of every language.
 * A translated body can hold its own pictures, and each language's email
 * must be able to load them (ADR-0071).
 */
export function collectCampaignImageAssetIds(
  revision: CampaignRevision,
  into: Set<string>,
): void {
  for (const image of [revision.headerImage, revision.shareImage]) {
    if (image === null || image === undefined) continue;
    const assetId = mediaAssetIdFromImageAddress(image.url);
    if (assetId !== null) into.add(assetId);
  }
  collectBodyImageAssetIds(revision.emailContent, into);
  for (const fields of Object.values(revision.translations ?? {})) {
    const translated = fields.emailContent?.value;
    if (translated !== undefined && typeof translated !== "string") {
      collectBodyImageAssetIds(translated, into);
    }
  }
}
