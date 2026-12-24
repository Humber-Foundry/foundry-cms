import {
  createContentWorkspaceId,
  type ContentActorId,
  type MediaAssetId,
  type MediaAssetUsage,
} from "@humber-foundry/application";
import type { SiteId } from "@humber-foundry/site-definition";

import type { D1DatabaseBinding } from "./d1-human-access-store";
import { readStoredDraftPhotos } from "./stored-draft-read";

/**
 * Every open draft that uses the photo, including drafts owned by others.
 * Each draft is read through the stored-draft gate (#493). A draft that
 * cannot be read counts as using the photo, so the delete is refused.
 */
export async function findOpenDraftPhotoUsages(
  database: D1DatabaseBinding,
  siteId: SiteId,
  assetId: MediaAssetId,
  actorId: ContentActorId,
): Promise<ReadonlyArray<MediaAssetUsage>> {
  const connection = database.withSession?.("first-primary") ?? database;
  const rows = await connection.prepare(
    `SELECT workspace.workspace_id, workspace.owner_actor_id,
            revision.definition_json, revision.schema_version
     FROM content_workspaces AS workspace
     JOIN content_revisions AS revision
       ON revision.workspace_id = workspace.workspace_id
      AND revision.revision = workspace.current_revision
     WHERE workspace.site_id = ?1 AND workspace.lifecycle = 'open'`,
  ).bind(siteId).all<{
    workspace_id: string;
    owner_actor_id: string;
    definition_json: string;
    schema_version: string;
  }>();
  return rows.results.flatMap((row): MediaAssetUsage[] => {
    const owner = row.owner_actor_id === actorId ? "you" as const : "another_member" as const;
    // The stored text is decoded inside the gate, so a row that is not
    // valid JSON also counts as using the photo (#493).
    const draft = readStoredDraftPhotos(
      { json: row.definition_json },
      row.schema_version,
    );
    if (!draft.readable) return [{ kind: "unreadable_draft", owner }];
    return draft.photos.has(assetId)
      ? [{ kind: "draft", workspaceId: createContentWorkspaceId(row.workspace_id), owner }]
      : [];
  });
}
