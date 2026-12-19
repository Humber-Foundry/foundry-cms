import {
  ContentRevisionStaleError,
  requireReadableStoredDraft,
  type ContentRevision,
} from "@humber-foundry/application";
import type { SiteDefinition } from "@humber-foundry/site-definition";

import { upgradeInstalledSiteDefinition } from "../foundry/site-definition";

/**
 * The site a page can read from a stored draft, or why it cannot read one.
 *
 * - A draft in the installed schema is read as it is stored.
 * - A draft stored under an older schema is upgraded through the projection,
 *   in memory only. The stored rows are never rewritten. The revision keeps
 *   its stored version, so the draft still counts as an older-schema draft:
 *   every write refuses it as stale, and the recovery screen is offered.
 * - A draft that neither can read is unreadable: the installed schema with
 *   the wrong shape (only a hand-made row holds that, #481), or an older
 *   draft that the projection refuses.
 *
 * See ADR-0016 and #493.
 */
export type StoredDraftRead =
  | Readonly<{ readable: true; definition: SiteDefinition }>
  | Readonly<{ readable: false }>;

/** Why a stored draft cannot be read. A reason code, never draft content. */
export type UnreadableStoredDraftReason =
  | "stored_draft_shape_unreadable"
  | "stored_draft_upgrade_refused";

export function readStoredDraft(
  revision: Pick<ContentRevision, "definition" | "inputs">,
  installedSchemaVersion: SiteDefinition["schemaVersion"],
): StoredDraftRead {
  if (revision.inputs.schemaVersion === installedSchemaVersion) {
    return isStoredDraftShapeReadable(revision.definition)
      ? { readable: true, definition: revision.definition }
      : { readable: false };
  }
  try {
    return {
      readable: true,
      definition: upgradeInstalledSiteDefinition(revision.definition),
    };
  } catch {
    return unreadable("stored_draft_upgrade_refused");
  }
}

/**
 * Whether a draft stored in the installed schema has the shape that schema
 * reads. It is the shape check of every write (#481), so a draft a page
 * cannot read is one every write refuses as stale. A loader that already
 * refuses any revision outside the installed schema needs only this check.
 */
export function isStoredDraftShapeReadable(definition: SiteDefinition): boolean {
  try {
    requireReadableStoredDraft(definition);
    return true;
  } catch (error) {
    if (!(error instanceof ContentRevisionStaleError)) throw error;
    unreadable("stored_draft_shape_unreadable");
    return false;
  }
}

function unreadable(reason: UnreadableStoredDraftReason): StoredDraftRead {
  // One line with the reason code only: no draft content and no address.
  console.error("stored_draft_unreadable", { reason });
  return { readable: false };
}
