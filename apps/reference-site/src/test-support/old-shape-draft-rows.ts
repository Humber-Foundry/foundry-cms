import { sha256CanonicalJson } from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import { withLegacyHomeShape } from "./legacy-site-definition-shape";
import type { TestD1Database } from "./migrated-test-database";

/**
 * Writes a draft in the pre-1.7.0 home shape as revision 0 of a workspace.
 *
 * By default the draft carries the current schema version. No release writes
 * that: a release before 1.7.0 stamps its own older version on the rows, and
 * this release writes only the `pages` shape. Only a hand-made or edited row
 * can hold the old shape with the current version (#481, #493). Give
 * `schemaVersion` and `definition` to write what an older release does
 * write: the old shape with its own older version.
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
    definition = withLegacyHomeShape(referenceSiteDefinition),
    schemaVersion = referenceSiteDefinition.schemaVersion,
    definitionJson = JSON.stringify(definition),
  }: Readonly<{
    workspaceId: string;
    siteId: string;
    ownerActorId: string;
    productionBase: string;
    rendererVersion: string;
    createdAt: string;
    /** The stored definition JSON. The pre-1.7.0 reference site by default. */
    definition?: unknown;
    /** The version in both rows. The current version by default. */
    schemaVersion?: string;
    /**
     * The exact text of the stored definition. The JSON of `definition` by
     * default. Give it to store text that is not valid JSON.
     */
    definitionJson?: string;
  }>,
): Promise<void> {
  const contentHash = await sha256CanonicalJson(definition);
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
        definitionJson,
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
