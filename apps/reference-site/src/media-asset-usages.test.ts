import { describe, expect, it } from "vitest";
import { createContentActorId, createMediaAssetId } from "@humber-foundry/application";
import {
  homePage,
  referenceSiteDefinition,
  RICH_TEXT_VERSION,
  setTranslation,
} from "@humber-foundry/site-definition";

import { findOpenDraftPhotoUsages } from "./media-asset-usages";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

describe("open draft photo usages", () => {
  const { database } = useMigratedTestDatabase(["0005_content_revisions.sql"]);

  it("names another owner's open draft when only a translation uses the photo", async () => {
    const base = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en" as const, available: ["en", "fr"], addressMode: "prefixed" as const },
      },
      pages: [homePage(referenceSiteDefinition)],
    };
    const definition = setTranslation(base, "fr", "section_contact.body", {
      version: RICH_TEXT_VERSION,
      type: "document" as const,
      children: [{ type: "image" as const, src: "/api/media/asset%5Ffrench", alt: "Photo" }],
    });
    await database.prepare(
      `INSERT INTO content_workspaces (
        workspace_id, site_id, owner_actor_id, production_base,
        schema_version, renderer_version, current_revision,
        current_content_hash, lifecycle, created_at, updated_at
      ) VALUES (?1, ?2, ?3, 'base', '1.8.0', 'test', 1,
        'hash', 'open', '2026-12-13', '2026-12-13')`,
    ).bind("workspace_other", definition.site.id, "another-owner").run();
    await database.prepare(
      `INSERT INTO content_revisions (
        workspace_id, revision, definition_json, content_hash,
        schema_version, renderer_version, production_base,
        request_hash, created_at, created_by
      ) VALUES (?1, 1, ?2, 'hash', '1.8.0', 'test',
        'base', 'request', '2026-12-13', 'another-owner')`,
    ).bind("workspace_other", JSON.stringify(definition)).run();

    await expect(findOpenDraftPhotoUsages(
      database,
      definition.site.id,
      createMediaAssetId("asset_french"),
      createContentActorId("membership-requesting-owner"),
    )).resolves.toEqual([{
      kind: "draft", workspaceId: "workspace_other", owner: "another_member",
    }]);
  });
});
