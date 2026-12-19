import { sha256CanonicalJson } from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import { withLegacyHomeShape } from "./legacy-site-definition-shape";
import type { TestD1Database } from "./migrated-test-database";

/**
 * Writes a draft in the pre-1.7.0 home shape as revision 0 of a workspace,
 * with the current schema version, as an older release left it (#481).
 *
 * The D1 store cannot create a workspace from the old shape: its initialize
 * reads the photos of every page in the `pages` list, and the old shape has
 * no such list. So only the two rows a read needs are written here: the
 * workspace row and the revision row.
 */
export async function insertOldShapeDraftRows(
  database: TestD1Database,
  {
    workspaceId,
    siteId,
    ownerActorId,
    productionBase,
    rendererVersion,
    createdAt,
  }: Readonly<{
    workspaceId: string;
    siteId: string;
    ownerActorId: string;
    productionBase: string;
    rendererVersion: string;
    createdAt: string;
  }>,
): Promise<void> {
  const definition = withLegacyHomeShape(referenceSiteDefinition);
  const contentHash = await sha256CanonicalJson(definition);
  const schemaVersion = referenceSiteDefinition.schemaVersion;
  await database.batch([
    database
      .prepare(
        `INSERT INTO content_workspaces (
           workspace_id, site_id, owner_actor_id, production_base,
           schema_version, renderer_version, current_revision,
           current_content_hash, lifecycle, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, 'open', ?8, ?8)`,
      )
      .bind(
        workspaceId,
        siteId,
        ownerActorId,
        productionBase,
        schemaVersion,
        rendererVersion,
        contentHash,
        createdAt,
      ),
    database
      .prepare(
        `INSERT INTO content_revisions (
           workspace_id, revision, definition_json, content_hash,
           schema_version, renderer_version, production_base,
           request_hash, created_at, created_by
         ) VALUES (?1, 0, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(
        workspaceId,
        JSON.stringify(definition),
        contentHash,
        schemaVersion,
        rendererVersion,
        productionBase,
        "old-shape-request-hash",
        createdAt,
        "system:published-base",
      ),
  ]);
}
