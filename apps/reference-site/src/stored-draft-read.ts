import {
  ContentRevisionStaleError,
  requireReadableStoredDraft,
} from "@humber-foundry/application";
import {
  siteDefinitionReferencedMediaAssetIds,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  installedSiteDefinition,
  upgradeInstalledSiteDefinition,
} from "../foundry/site-definition";

/**
 * The site a page can read from a stored draft, or why it cannot read one.
 *
 * - A draft in the installed schema is read as it is stored.
 * - A draft stored under an older schema is upgraded through the projection,
 *   in memory only. The stored rows are never rewritten. The revision keeps
 *   its stored version, so the draft still counts as an older-schema draft:
 *   every write refuses it as stale, and the recovery screen is offered.
 * - A draft that neither step can read is unreadable: the installed schema
 *   with the wrong shape (only a hand-made row holds that, #481), or an
 *   older draft that the projection refuses. One server log line names the
 *   reason code.
 *
 * See ADR-0016 and #493.
 */
export type StoredDraftRead =
  | Readonly<{ readable: true; definition: SiteDefinition }>
  | Readonly<{ readable: false }>;

/** Why a stored draft cannot be read. A reason code, never draft content. */
type UnreadableStoredDraftReason =
  | "stored_draft_shape_unreadable"
  | "stored_draft_upgrade_refused";

/**
 * Reads one stored draft: its definition as stored, and the schema version
 * stored with it (a revision's `inputs.schemaVersion`, or a row's
 * `schema_version`).
 */
export function readStoredDraft(
  definition: unknown,
  storedSchemaVersion: string,
): StoredDraftRead {
  if (storedSchemaVersion === installedSiteDefinition.schemaVersion) {
    return isStoredDraftShapeReadable(definition as SiteDefinition)
      ? { readable: true, definition: definition as SiteDefinition }
      : { readable: false };
  }
  try {
    return {
      readable: true,
      definition: upgradeInstalledSiteDefinition(definition),
    };
  } catch {
    logUnreadableStoredDraft("stored_draft_upgrade_refused");
    return { readable: false };
  }
}

/**
 * Whether a draft stored in the installed schema has the shape that schema
 * reads. It is the shape check of every write (#481), so a draft a page
 * cannot read is one every write refuses as stale. A loader that already
 * refuses any revision outside the installed schema needs only this check.
 * When the shape is wrong, it also writes the server log line.
 */
export function isStoredDraftShapeReadable(definition: SiteDefinition): boolean {
  try {
    requireReadableStoredDraft(definition);
    return true;
  } catch (error) {
    if (!(error instanceof ContentRevisionStaleError)) throw error;
    logUnreadableStoredDraft("stored_draft_shape_unreadable");
    return false;
  }
}

/**
 * Whether a stored draft uses a photo, for the photo delete check. A draft
 * that cannot be read is "unreadable": the check must then count the photo
 * as used, so a photo is never deleted because a draft could not be read.
 */
export function storedDraftPhotoUse(
  definition: unknown,
  storedSchemaVersion: string,
  assetId: string,
): "used" | "unused" | "unreadable" {
  const draft = readStoredDraft(definition, storedSchemaVersion);
  if (!draft.readable) return "unreadable";
  return siteDefinitionReferencedMediaAssetIds(draft.definition).has(assetId)
    ? "used"
    : "unused";
}

function logUnreadableStoredDraft(reason: UnreadableStoredDraftReason): void {
  // One line with the reason code only: no draft content and no address.
  console.error("stored_draft_unreadable", { reason });
}
