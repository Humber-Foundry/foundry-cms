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
  | "stored_draft_json_unreadable"
  | "stored_draft_upgrade_refused"
  | "stored_draft_shape_unreadable"
  | "stored_draft_photo_list_failed";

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

/** The photos a stored draft uses, or why they cannot be listed. */
export type StoredDraftPhotos =
  | Readonly<{ readable: true; photos: ReadonlySet<string> }>
  | Readonly<{ readable: false }>;

/**
 * The photos a stored draft uses, read inside the gate, for photo access
 * and the photo delete check (#493, Codex round 2). Give the stored text
 * (`json`) when the caller holds the row, so a decode failure is counted
 * here too.
 *
 * Every failure is "not readable", with its own reason code in the one log
 * line: the text is not JSON, the projection refuses the draft, the shape is
 * wrong, or the photo list itself fails. The last code marks an unexpected
 * error, so a real code fault is not counted as an ordinary unreadable draft.
 * A caller must then count every photo as used: Foundry cannot show that the
 * photo is unused.
 */
export function readStoredDraftPhotos(
  stored: Readonly<{ json: string } | { definition: unknown }>,
  storedSchemaVersion: string,
): StoredDraftPhotos {
  let definition: unknown;
  if ("json" in stored) {
    try {
      definition = JSON.parse(stored.json);
    } catch {
      logUnreadableStoredDraft("stored_draft_json_unreadable");
      return { readable: false };
    }
  } else {
    definition = stored.definition;
  }
  try {
    const draft = readStoredDraft(definition, storedSchemaVersion);
    if (!draft.readable) return { readable: false };
    return {
      readable: true,
      photos: siteDefinitionReferencedMediaAssetIds(draft.definition),
    };
  } catch {
    logUnreadableStoredDraft("stored_draft_photo_list_failed");
    return { readable: false };
  }
}

/**
 * The photos of the current draft, from a loader such as
 * `queries.getCurrent`. The D1 store decodes the stored text as it loads
 * the revision, so a decode failure there is counted here as "not
 * readable". Every other error, such as a refused access, is thrown on.
 */
export async function readCurrentDraftPhotos(
  loadCurrent: () => Promise<
    Readonly<{ definition: unknown; inputs: Readonly<{ schemaVersion: string }> }>
  >,
): Promise<StoredDraftPhotos> {
  let current: Awaited<ReturnType<typeof loadCurrent>>;
  try {
    current = await loadCurrent();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    logUnreadableStoredDraft("stored_draft_json_unreadable");
    return { readable: false };
  }
  return readStoredDraftPhotos(
    { definition: current.definition },
    current.inputs.schemaVersion,
  );
}

function logUnreadableStoredDraft(reason: UnreadableStoredDraftReason): void {
  // One line with the reason code only: no draft content and no address.
  console.error("stored_draft_unreadable", { reason });
}
