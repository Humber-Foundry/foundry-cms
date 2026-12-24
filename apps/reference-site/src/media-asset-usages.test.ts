import { describe, expect, it, vi } from "vitest";
import { createContentActorId, createMediaAssetId } from "@humber-foundry/application";
import {
  homePage,
  referenceSiteDefinition,
  RICH_TEXT_VERSION,
  setTranslation,
} from "@humber-foundry/site-definition";

import { findOpenDraftPhotoUsages } from "./media-asset-usages";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";
import {
  malformedDefinitionJson,
  oldShapePhotoDraft,
  type OldShapePhotoDraftName,
} from "./test-support/old-shape-photo-drafts";
import { insertOldShapeDraftRows } from "./test-support/old-shape-draft-rows";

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

describe("open draft photo usages of a draft that is not the current shape (#493)", () => {
  const { database } = useMigratedTestDatabase(["0005_content_revisions.sql"]);
  const siteId = referenceSiteDefinition.site.id;
  const owner = createContentActorId("membership-owner");
  const photo = createMediaAssetId("asset_old_shape_photo");

  async function storeDraft(
    name: OldShapePhotoDraftName,
    photoAssetId: string | undefined,
    ownerActorId: string = owner,
    definitionJson?: string,
  ) {
    const draft = oldShapePhotoDraft(name, photoAssetId);
    await insertOldShapeDraftRows(database, {
      ...(definitionJson === undefined ? {} : { definitionJson }),
      workspaceId: "workspace_old_shape",
      siteId,
      ownerActorId,
      productionBase: "base",
      rendererVersion: "test",
      createdAt: "2026-12-19T00:00:00.000Z",
      definition: draft.definition,
      schemaVersion: draft.schemaVersion,
    });
  }

  async function usages() {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const found = await findOpenDraftPhotoUsages(database, siteId, photo, owner);
      return { found, logged: logged.mock.calls };
    } finally {
      logged.mockRestore();
    }
  }

  it("finds the photo in an older-version draft, read through the projection, and logs nothing", async () => {
    await storeDraft("older", photo);

    expect(await usages()).toEqual({
      found: [{ kind: "draft", workspaceId: "workspace_old_shape", owner: "you" }],
      logged: [],
    });
  });

  it.each([
    ["wrong shape", photo, "stored_draft_shape_unreadable"],
    ["wrong shape", undefined, "stored_draft_shape_unreadable"],
    ["refused", photo, "stored_draft_upgrade_refused"],
    ["refused", undefined, "stored_draft_upgrade_refused"],
  ] as const)(
    "counts a %s draft as using the photo (photo in the draft: %s), and logs the reason code only",
    async (name, photoAssetId, reason) => {
      await storeDraft(name, photoAssetId);

      expect(await usages()).toEqual({
        found: [{ kind: "unreadable_draft", owner: "you" }],
        logged: [["stored_draft_unreadable", { reason }]],
      });
    },
  );

  it("counts a current-version draft with no blog as using the photo, and logs a photo-list failure (Codex round 2)", async () => {
    await storeDraft("no blog", photo);

    expect(await usages()).toEqual({
      found: [{ kind: "unreadable_draft", owner: "you" }],
      logged: [["stored_draft_unreadable", { reason: "stored_draft_photo_list_failed" }]],
    });
  });

  it("counts a stored definition that is not valid JSON as using the photo (Codex round 2)", async () => {
    await storeDraft("no blog", photo, owner, malformedDefinitionJson);

    expect(await usages()).toEqual({
      found: [{ kind: "unreadable_draft", owner: "you" }],
      logged: [["stored_draft_unreadable", { reason: "stored_draft_json_unreadable" }]],
    });
  });

  it("names another member's draft that cannot be read", async () => {
    await storeDraft("wrong shape", undefined, "membership-another-owner");

    expect((await usages()).found).toEqual([
      { kind: "unreadable_draft", owner: "another_member" },
    ]);
  });

  it("finds no use in a right-shape draft without the photo (kept)", async () => {
    await storeDraft("right shape", undefined);

    expect(await usages()).toEqual({ found: [], logged: [] });
  });
});
