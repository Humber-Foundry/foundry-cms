import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createMediaAssetId,
} from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "../../../../src/d1-content-revision-store";
import type { HumanAccessEnvironment } from "../../../../src/human-access-configuration";
import { createMediaAssetApplicationForEnvironment } from "../../../../src/media-asset-environment-runtime";
import type { PrivateMediaBucket } from "../../../../src/r2-media-source-store";
import { useMigratedTestDatabase } from "../../../../src/test-support/migrated-test-database";
import { insertOldShapeDraftRows } from "../../../../src/test-support/old-shape-draft-rows";
import {
  malformedDefinitionJson,
  oldShapePhotoDraft,
  type OldShapePhotoDraftName,
} from "../../../../src/test-support/old-shape-photo-drafts";

// The Photos screen asks the media route for access on every visit, and its
// Delete asks the route to delete a photo. Both read every open draft. A
// stored draft that is not the current shape must not crash either request,
// and a draft that cannot be read must never let a photo count as unused
// (#493). The route, the D1 stores and the R2 source store are real; only
// sign-in, the tokens and the bucket are stand-ins.

vi.mock("server-only", () => ({}));
const harness = vi.hoisted(() => ({
  media: undefined as unknown as (actorId: string) => unknown,
  content: undefined as unknown as (workspaceId: string, actorId: string) => unknown,
  tokenScopes: [] as unknown[],
}));
vi.mock("../../../../src/human-access-runtime", () => ({
  loadHumanIdentityRequestContext: async () => ({
    identity: {
      binding: { issuer: "issuer", subject: "subject" },
      email: "owner@example.com",
      nonce: "nonce",
    },
  }),
  authorizeAuthenticatedHumanIdentity: async () => ({
    state: "authorized",
    membership: { id: "membership-owner", role: "owner" },
  }),
}));
vi.mock("../../../../src/human-mutation-runtime", () => ({
  createHumanMediaAccessToken: async (_identity: unknown, scope: unknown) => {
    harness.tokenScopes.push(scope);
    return { token: "t", expiresAt: 1 };
  },
  createHumanMediaLibraryToken: async () => ({ token: "t", expiresAt: 1 }),
  verifyHumanMediaAccessToken: async () => undefined,
  verifyHumanMediaLibraryToken: async () => undefined,
  verifyHumanMutation: async () => undefined,
}));
vi.mock("../../../../src/media-asset-runtime", () => ({
  MediaAssetConfigurationError: class extends Error {},
  loadMediaAssetApplication: async (actorId: string) => harness.media(actorId),
}));
vi.mock("../../../../src/content-revision-runtime", () => ({
  loadContentRevisionApplication: async (workspaceId: string, actorId: string) =>
    harness.content(workspaceId, actorId),
  requireExistingContentWorkspaceAccess: async () => undefined,
  latestContentWorkspaceIdForActor: async () => null,
}));
vi.mock("../../../../src/content-workspace-ids", () => ({
  contentWorkspaceIdForActor: async () => "workspace_owner",
}));

import { POST } from "./route";

const siteId = referenceSiteDefinition.site.id;
const actorId = createContentActorId("membership-owner");
const workspaceId = createContentWorkspaceId("workspace_owner");
const photo = createMediaAssetId("asset_old_shape_photo");
const sourceKey = `media/${siteId}/${photo}/source`;
const thumbnailKey = `media/${siteId}/${photo}/thumbnail`;

const { database } = useMigratedTestDatabase(
  [
    "0005_content_revisions.sql",
    "0007_content_publication.sql",
    "0008_media_assets.sql",
    "0011_blog_post_transition_audit.sql",
    "0013_blog_post_verified_state.sql",
    "0014_blog_post_artifact_fingerprints.sql",
    "0015_blog_post_render_artifacts.sql",
    "0022_blog_post_scheduling_archive.sql",
    "0040_content_workspace_media_references.sql",
  ],
  { compatibilityDate: "2026-07-26" },
);

/** A private bucket that keeps its objects in a map. */
function mapBucket(objects: Map<string, Uint8Array>): PrivateMediaBucket {
  const metadata = new Map<string, Record<string, any>>();
  return {
    async put(key, value, options) {
      if (objects.has(key)) return null;
      objects.set(key, value);
      metadata.set(key, {
        httpMetadata: options.httpMetadata,
        customMetadata: options.customMetadata,
      });
      return {};
    },
    async head(key) {
      return (metadata.get(key) as never) ?? null;
    },
    async get(key) {
      const value = objects.get(key);
      if (value === undefined) return null;
      return {
        ...(metadata.get(key) ?? {}),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(value);
            controller.close();
          },
        }),
      } as never;
    },
    async delete(key) {
      objects.delete(key);
      metadata.delete(key);
    },
  };
}

let objects: Map<string, Uint8Array>;

beforeEach(() => {
  objects = new Map();
  harness.tokenScopes = [];
  harness.media = (actor) =>
    createMediaAssetApplicationForEnvironment(
      {
        FOUNDRY_DB: database,
        FOUNDRY_MEDIA: mapBucket(objects),
      } as unknown as HumanAccessEnvironment,
      createContentActorId(actor),
    );
  harness.content = (target, actor) =>
    createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      initialDefinition: referenceSiteDefinition,
      store: createD1ContentRevisionStore(
        database,
        siteId,
        createContentWorkspaceId(target),
      ),
      workspaceId: createContentWorkspaceId(target),
      actorId: createContentActorId(actor),
      rendererVersion: "renderer-test-commit",
      productionBase: "published:site_foundry_reference@1.1.0",
      now: () => "2026-12-19T12:00:00.000Z",
    });
});

/** Uploads the photo, with its thumbnail, into D1 and the bucket. */
async function uploadPhoto() {
  const media = harness.media(actorId) as ReturnType<
    typeof createMediaAssetApplicationForEnvironment
  >;
  await media.commands.upload({
    actorId,
    assetId: photo,
    fileName: "photo.png",
    contentType: "image/png",
    byteLength: 3,
    width: 100,
    height: 100,
    source: new Uint8Array([1, 2, 3]),
    thumbnail: {
      contentType: "image/png",
      byteLength: 2,
      width: 10,
      height: 10,
      source: new Uint8Array([4, 5]),
    },
    idempotencyKey: "upload-old-shape-photo-0001",
  });
}

async function storeDraft(
  name: OldShapePhotoDraftName,
  photoAssetId?: string,
  row: Readonly<{ definitionJson?: string; ownerActorId?: string }> = {},
) {
  const draft = oldShapePhotoDraft(name, photoAssetId);
  await insertOldShapeDraftRows(database, {
    workspaceId,
    siteId,
    ownerActorId: row.ownerActorId ?? actorId,
    ...(row.definitionJson === undefined
      ? {}
      : { definitionJson: row.definitionJson }),
    productionBase: "published:site_foundry_reference@1.1.0",
    rendererVersion: "renderer-test-commit",
    createdAt: "2026-12-19T00:00:00.000Z",
    definition: draft.definition,
    schemaVersion: draft.schemaVersion,
  });
}

/** Every row of the given tables, to show a request changed none of them. */
async function rows(tables: ReadonlyArray<string>) {
  const found: Record<string, unknown[]> = {};
  for (const table of tables) {
    found[table] = (
      await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
    ).results;
  }
  return found;
}

const contentTables = [
  "content_workspaces",
  "content_revisions",
  "content_revision_receipts",
  "content_revision_audit_events",
  "content_workspace_media_references",
];
const photoTables = [
  "media_assets",
  "media_asset_deletions",
  "media_mutation_claims",
  "media_mutation_receipts",
  "media_audit_events",
];

async function send(idempotencyKey: string, body: Record<string, unknown>) {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await POST(
      new Request("https://foundry.example/api/foundry-cms/media", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ workspaceId, ...body }),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? null : JSON.parse(text),
      logged: logged.mock.calls,
    };
  } finally {
    logged.mockRestore();
  }
}

describe("photo access with a stored draft that is not the current shape (#493)", () => {
  it("gives an older-version draft's photos, read through the projection, and logs nothing", async () => {
    await uploadPhoto();
    await storeDraft("older", photo);
    const before = await rows(contentTables);

    const answer = await send("access-old-shape-0001", { operation: "access" });

    expect({ status: answer.status, logged: answer.logged }).toEqual({
      status: 200,
      logged: [],
    });
    expect(harness.tokenScopes).toEqual([expect.arrayContaining([photo])]);
    expect(await rows(contentTables)).toEqual(before);
  });

  it.each([
    ["wrong shape", "stored_draft_shape_unreadable"],
    ["refused", "stored_draft_upgrade_refused"],
  ] as const)(
    "gives the published site's photos for a %s draft, and logs the reason code only",
    async (name, reason) => {
      await uploadPhoto();
      await storeDraft(name, photo);
      const before = await rows(contentTables);

      const answer = await send("access-old-shape-0001", { operation: "access" });

      expect({ status: answer.status, logged: answer.logged }).toEqual({
        status: 200,
        logged: [["stored_draft_unreadable", { reason }]],
      });
      // The draft cannot be read, so its photo is not in the scope. The
      // published site's photos are.
      expect(harness.tokenScopes).toHaveLength(1);
      expect(harness.tokenScopes[0]).not.toContain(photo);
      expect(await rows(contentTables)).toEqual(before);
    },
  );

  it.each([
    ["a current-version draft with no blog", {}, "stored_draft_photo_list_failed"],
    [
      "a stored definition that is not valid JSON",
      { definitionJson: malformedDefinitionJson },
      "stored_draft_json_unreadable",
    ],
  ] as const)(
    "gives the published site's photos for %s, and logs the reason code only (Codex round 2)",
    async (_name, row, reason) => {
      await uploadPhoto();
      await storeDraft("no blog", photo, row);
      const before = await rows(contentTables);

      const answer = await send("access-old-shape-0001", { operation: "access" });

      expect({ status: answer.status, logged: answer.logged }).toEqual({
        status: 200,
        logged: [["stored_draft_unreadable", { reason }]],
      });
      expect(harness.tokenScopes).toHaveLength(1);
      expect(harness.tokenScopes[0]).not.toContain(photo);
      expect(await rows(contentTables)).toEqual(before);
    },
  );

  it("gives a right-shape draft's photos (kept)", async () => {
    await uploadPhoto();
    await storeDraft("right shape", photo);

    const answer = await send("access-old-shape-0001", { operation: "access" });

    expect(answer.status).toBe(200);
    expect(harness.tokenScopes).toEqual([expect.arrayContaining([photo])]);
  });
});

describe("photo delete with a stored draft that is not the current shape (#493)", () => {
  async function expectPhotoKept(before: Awaited<ReturnType<typeof rows>>) {
    expect(await rows([...photoTables, ...contentTables])).toEqual(before);
    const kept = await database
      .prepare("SELECT asset_id FROM media_assets WHERE asset_id = ?1")
      .bind(photo)
      .all();
    expect(kept.results).toHaveLength(1);
    expect([...objects.keys()].sort()).toEqual([sourceKey, thumbnailKey]);
  }

  it("refuses to delete a photo an older-version draft uses, with the existing answer", async () => {
    await uploadPhoto();
    await storeDraft("older", photo);
    const before = await rows([...photoTables, ...contentTables]);

    const answer = await send("delete-old-shape-0001", {
      operation: "delete",
      assetId: photo,
    });

    // The photo first, so a run on older code still shows whether it stayed.
    await expectPhotoKept(before);
    expect({ status: answer.status, body: answer.body }).toEqual({
      status: 409,
      body: {
        error: "media_asset_referenced",
        references: 1,
        usages: ["your_draft"],
      },
    });
    expect(answer.logged).toEqual([]);
  });

  it.each([
    ["wrong shape", photo, "stored_draft_shape_unreadable"],
    ["wrong shape", undefined, "stored_draft_shape_unreadable"],
    ["refused", photo, "stored_draft_upgrade_refused"],
    ["refused", undefined, "stored_draft_upgrade_refused"],
  ] as const)(
    "refuses the delete for a %s draft (photo in the draft: %s), keeps the photo in D1 and R2, and logs the reason code only",
    async (name, photoAssetId, reason) => {
      await uploadPhoto();
      await storeDraft(name, photoAssetId);
      const before = await rows([...photoTables, ...contentTables]);

      const answer = await send("delete-old-shape-0001", {
        operation: "delete",
        assetId: photo,
      });

      // The photo first, so a run on older code still shows whether it
      // stayed.
      await expectPhotoKept(before);
      expect({ status: answer.status, body: answer.body }).toEqual({
        status: 409,
        body: {
          error: "media_asset_referenced",
          references: 1,
          usages: ["your_unreadable_draft"],
        },
      });
      expect(answer.logged).toEqual([["stored_draft_unreadable", { reason }]]);
    },
  );

  it.each([
    [
      "the Owner's current-version draft with no blog",
      {},
      "your_unreadable_draft",
      "stored_draft_photo_list_failed",
    ],
    [
      "the Owner's stored definition that is not valid JSON",
      { definitionJson: malformedDefinitionJson },
      "your_unreadable_draft",
      "stored_draft_json_unreadable",
    ],
    [
      "another member's stored definition that is not valid JSON",
      {
        definitionJson: malformedDefinitionJson,
        ownerActorId: "membership-another-owner",
      },
      "another_members_unreadable_draft",
      "stored_draft_json_unreadable",
    ],
  ] as const)(
    "refuses the delete for %s, keeps the photo in D1 and R2, and logs the reason code only (Codex round 2)",
    async (_name, row, usage, reason) => {
      await uploadPhoto();
      await storeDraft("no blog", photo, row);
      const before = await rows([...photoTables, ...contentTables]);

      const answer = await send("delete-old-shape-0001", {
        operation: "delete",
        assetId: photo,
      });

      // The photo first, so a run on older code still shows whether it
      // stayed.
      await expectPhotoKept(before);
      expect({ status: answer.status, body: answer.body }).toEqual({
        status: 409,
        body: {
          error: "media_asset_referenced",
          references: 1,
          usages: [usage],
        },
      });
      expect(answer.logged).toEqual([["stored_draft_unreadable", { reason }]]);
    },
  );

  it("deletes a photo that a right-shape draft does not use (kept)", async () => {
    await uploadPhoto();
    await storeDraft("right shape");

    const answer = await send("delete-old-shape-0001", {
      operation: "delete",
      assetId: photo,
    });

    expect(answer.status).toBe(204);
    expect(objects.size).toBe(0);
  });
});
