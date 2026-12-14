import {
  createContentWorkspaceId,
  type ContentActorId,
  type MediaAssetId,
  type MediaAssetUsage,
} from "@humber-foundry/application";
import {
  siteDefinitionReferencedMediaAssetIds,
  type SiteDefinition,
  type SiteId,
} from "@humber-foundry/site-definition";

import type { D1DatabaseBinding } from "./d1-human-access-store";

/** Every open draft's current definition, including drafts owned by others. */
export async function findOpenDraftPhotoUsages(
  database: D1DatabaseBinding,
  siteId: SiteId,
  assetId: MediaAssetId,
  actorId: ContentActorId,
): Promise<ReadonlyArray<MediaAssetUsage>> {
  const connection = database.withSession?.("first-primary") ?? database;
  const rows = await connection.prepare(
    `SELECT workspace.workspace_id, workspace.owner_actor_id, revision.definition_json
     FROM content_workspaces AS workspace
     JOIN content_revisions AS revision
       ON revision.workspace_id = workspace.workspace_id
      AND revision.revision = workspace.current_revision
     WHERE workspace.site_id = ?1 AND workspace.lifecycle = 'open'`,
  ).bind(siteId).all<{ workspace_id: string; owner_actor_id: string; definition_json: string }>();
  return rows.results.flatMap((row) =>
    siteDefinitionReferencedMediaAssetIds(JSON.parse(row.definition_json) as SiteDefinition).has(assetId)
      ? [{
          kind: "draft" as const,
          workspaceId: createContentWorkspaceId(row.workspace_id),
          owner: row.owner_actor_id === actorId ? "you" as const : "another_member" as const,
        }]
      : [],
  );
}
