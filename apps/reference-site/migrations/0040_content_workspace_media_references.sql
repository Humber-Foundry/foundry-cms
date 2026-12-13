-- Current draft references are computed by siteDefinitionReferencedMediaAssetIds
-- and stored in the same transaction as each new immutable content revision.
-- Existing revisions are also checked by the application's complete draft read;
-- this index fences subsequent saves against concurrent deletion reservations.
CREATE TABLE content_workspace_media_references (
  site_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  asset_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, revision, asset_id),
  FOREIGN KEY (workspace_id, revision)
    REFERENCES content_revisions(workspace_id, revision)
);

CREATE INDEX content_workspace_media_references_asset
  ON content_workspace_media_references(site_id, asset_id);

-- Backfill the canonical paths in existing open drafts on upgrade. Only the
-- roots used by siteDefinitionReferencedMediaAssetIds count; a translation's
-- basis is deliberately absent. The application still reads every stored draft
-- with that helper, including percent-encoded paths SQLite cannot URI-decode.
INSERT OR IGNORE INTO content_workspace_media_references (
  site_id, workspace_id, revision, asset_id
)
WITH open_revisions AS (
  SELECT workspace.site_id, workspace.workspace_id, revision.revision,
         revision.definition_json
  FROM content_workspaces AS workspace
  JOIN content_revisions AS revision
    ON revision.workspace_id = workspace.workspace_id
   AND revision.revision = workspace.current_revision
  WHERE workspace.lifecycle = 'open'
), pages AS (
  SELECT revision.site_id, revision.workspace_id, revision.revision,
         page.value AS page_json
  FROM open_revisions AS revision, json_each(revision.definition_json, '$.pages') AS page
), posts AS (
  SELECT revision.site_id, revision.workspace_id, revision.revision,
         post.value AS post_json
  FROM open_revisions AS revision, json_each(revision.definition_json, '$.blog.posts') AS post
), photo_roots AS (
  SELECT site_id, workspace_id, revision, page_json -> '$.sections' AS photo_json FROM pages
  UNION ALL
  SELECT site_id, workspace_id, revision, page_json -> '$.seo.shareImage' FROM pages
  UNION ALL
  SELECT site_id, workspace_id, revision, post_json -> '$.mainImage' FROM posts
  UNION ALL
  SELECT site_id, workspace_id, revision, post_json -> '$.seo.shareImage' FROM posts
  UNION ALL
  SELECT site_id, workspace_id, revision, post_json -> '$.body' FROM posts
)
SELECT root.site_id, root.workspace_id, root.revision, asset.asset_id
FROM photo_roots AS root, json_tree(root.photo_json) AS leaf
JOIN media_assets AS asset
  ON asset.site_id = root.site_id
 AND leaf.type = 'text' AND leaf.value = '/api/media/' || asset.asset_id;

INSERT OR IGNORE INTO content_workspace_media_references (
  site_id, workspace_id, revision, asset_id
)
WITH open_revisions AS (
  SELECT workspace.site_id, workspace.workspace_id, revision.revision,
         revision.definition_json
  FROM content_workspaces AS workspace
  JOIN content_revisions AS revision
    ON revision.workspace_id = workspace.workspace_id
   AND revision.revision = workspace.current_revision
  WHERE workspace.lifecycle = 'open'
), translation_owners AS (
  SELECT site_id, workspace_id, revision, definition_json -> '$.site' AS owner_json
  FROM open_revisions
  UNION ALL
  SELECT revision.site_id, revision.workspace_id, revision.revision, page.value
  FROM open_revisions AS revision, json_each(revision.definition_json, '$.pages') AS page
  UNION ALL
  SELECT revision.site_id, revision.workspace_id, revision.revision, post.value
  FROM open_revisions AS revision, json_each(revision.definition_json, '$.blog.posts') AS post
)
SELECT owner.site_id, owner.workspace_id, owner.revision, asset.asset_id
FROM translation_owners AS owner, json_each(owner.owner_json, '$.translations') AS language,
     json_each(language.value) AS field, json_tree(field.value -> '$.value') AS leaf
JOIN media_assets AS asset
  ON asset.site_id = owner.site_id
 AND leaf.type = 'text' AND leaf.value = '/api/media/' || asset.asset_id;

INSERT OR IGNORE INTO content_workspace_media_references (
  site_id, workspace_id, revision, asset_id
)
SELECT workspace.site_id, workspace.workspace_id, revision.revision,
       json_extract(occurrence.value, '$.asset.assetId')
FROM content_workspaces AS workspace
JOIN content_revisions AS revision
  ON revision.workspace_id = workspace.workspace_id
 AND revision.revision = workspace.current_revision,
     json_each(revision.definition_json, '$.pages') AS page,
     json_each(page.value, '$.media') AS occurrence
WHERE workspace.lifecycle = 'open'
  AND json_extract(occurrence.value, '$.asset.assetId') IS NOT NULL;

-- A D1 batch is one transaction. If deletion reserved the photo first, aborting
-- this insert also rolls back the content revision, workspace head and receipt.
CREATE TRIGGER content_workspace_media_references_require_available
BEFORE INSERT ON content_workspace_media_references
WHEN EXISTS (
  SELECT 1 FROM media_asset_deletions
  WHERE site_id = NEW.site_id AND asset_id = NEW.asset_id
) OR EXISTS (
  SELECT 1 FROM media_assets
  WHERE site_id = NEW.site_id AND asset_id = NEW.asset_id
    AND deleted_at IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'media_asset_unavailable');
END;
