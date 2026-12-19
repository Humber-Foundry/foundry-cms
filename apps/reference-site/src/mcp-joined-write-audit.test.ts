import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  homePage,
} from "@humber-foundry/site-definition";
import {
  createContentActorId,
  createInMemoryMediaSourceStore,
  sha256CanonicalJson,
  createMediaAssetApplication,
  createMediaAssetId,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpInitialScope,
  type ContentWorkspaceId,
  type McpConnectionPrincipal,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";
import { createD1MediaAssetStore } from "./d1-media-asset-store";
import { createMcpProductionApplications } from "./mcp-production-runtime";
import type { PrivateMediaBucket } from "./r2-media-source-store";
import { withLegacyHomeShape } from "./test-support/legacy-site-definition-shape";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// Each MCP write tool on the joined list records its own audit row and its
// replay receipt inside its own D1 write (#452). This file calls each such
// tool through the production assembly (createMcpProductionApplications) over
// one migrated D1 database, and counts the rows. A tool whose save path drops
// the joined audit writes neither row, and fails here (#446).
//
// This file covers the twelve draft-side joined tools. The three publication
// tools (foundry.publication.request, .schedule and .cancel) write through
// the publication store and its own audit path. They are covered in
// mcp-publication-joined-audit.test.ts (#467).
//
// Stubbed, because it reaches outside the test: the private photo bucket
// (R2). Nothing else is stubbed; D1 is a real local database.

const siteId = installedSiteDefinition.site.id;
const now = "2026-12-18T12:00:00.000Z";
const bucket: PrivateMediaBucket = {
  async put() {
    return {};
  },
  async head() {
    return null;
  },
  async get() {
    return null;
  },
  async delete() {},
};
const context = {
  throwIfExpired() {},
  interruption: () => null,
  run: <Result>(operation: () => Promise<Result>) => operation(),
  finishDurably: <Result>(operation: () => Promise<Result>) => operation(),
};
const scopes = [mcpInitialScope, mcpContentDraftScope, mcpDesignDraftScope];
const principal: McpConnectionPrincipal = {
  connectionId: "connection-joined-446",
  actorId: "agent-joined-446",
  clientId: "client-joined",
  siteId,
  scopes,
};
const post = {
  slug: "spring-open-day",
  title: "Spring open day",
  excerpt: "What to expect on the day.",
  seo: {
    title: "Spring open day",
    description: "What to expect on the day.",
    keywords: ["events", "spring"],
    shareImage: null,
  },
  mainImage: null,
  body: createRichTextDocumentFromPlainText("Doors open at ten."),
} as const;

function resultOf<Result>(value: unknown): Result {
  return (value as { result: Result }).result;
}

describe("each joined MCP write tool records one receipt and one audit row in D1 (#446)", () => {
  const { database } = useMigratedTestDatabase(
    [
      "0001_human_access.sql",
      "0005_content_revisions.sql",
      "0007_content_publication.sql",
      "0008_media_assets.sql",
      "0009_content_publication_history_evidence.sql",
      "0010_content_publication_restore_identity.sql",
      "0011_blog_post_transition_audit.sql",
      "0012_content_approval_revision_hash.sql",
      "0013_blog_post_verified_state.sql",
      "0014_blog_post_artifact_fingerprints.sql",
      "0015_blog_post_render_artifacts.sql",
      "0017_mcp_readonly_connections.sql",
      "0018_mcp_draft_scopes.sql",
      "0019_mcp_preview_artifacts.sql",
      "0020_mcp_mutation_receipts.sql",
      "0022_blog_post_scheduling_archive.sql",
      "0024_mcp_publication_scopes.sql",
      "0027_mcp_registered_clients.sql",
      "0028_mcp_preview_reviews.sql",
      "0030_mcp_page_operation_receipts.sql",
      "0031_mcp_page_restructure_receipts.sql",
      "0032_mcp_blog_draft_receipts.sql",
      "0033_mcp_media_place_receipts.sql",
      "0034_blog_post_schedule_proposal_declines.sql",
      "0036_mcp_connection_scopes_complete.sql",
      "0040_content_workspace_media_references.sql",
    ],
    { compatibilityDate: "2026-07-26" },
  );

  function applications() {
    return createMcpProductionApplications({
      FOUNDRY_DB: database,
      FOUNDRY_MEDIA: bucket,
      FOUNDRY_CANONICAL_ORIGIN: "https://foundry.example",
      FOUNDRY_MCP_OAUTH_SIGNING_KEY:
        "joined-audit-test-signing-secret-at-least-32-bytes",
    } as never);
  }

  beforeEach(async () => {
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", "b".repeat(40));
    await database.batch([
      database
        .prepare(
          `INSERT INTO human_users (id, email, created_at)
           VALUES ('user-owner', 'owner@example.test', ?1)`,
        )
        .bind(now),
      database
        .prepare(
          `INSERT INTO human_memberships (
             id, site_id, user_id, email, identity_issuer, identity_subject,
             role, status, created_at, updated_at
           ) VALUES (
             'membership-owner', ?1, 'user-owner', 'owner@example.test',
             'https://access.example', 'owner-subject', 'owner', 'active',
             ?2, ?2
           )`,
        )
        .bind(siteId, now),
      database
        .prepare(
          `INSERT INTO mcp_connections (
             id, actor_id, site_id, oauth_client_id, redirect_uri,
             scopes_json, status, created_by_membership_id, created_at
           ) VALUES (
             ?1, ?2, ?3, 'client-joined', 'https://client.example/callback',
             '["site.read"]', 'active', 'membership-owner', ?4
           )`,
        )
        .bind(principal.connectionId, principal.actorId, siteId, now),
      ...scopes.map((scope) =>
        database
          .prepare(
            `INSERT INTO mcp_connection_scopes (connection_id, scope)
             VALUES (?1, ?2)`,
          )
          .bind(principal.connectionId, scope),
      ),
    ]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The rows one tool call left for this operation and retry key. */
  async function rowsFor(operation: string, idempotencyKey: string) {
    const count = async (sql: string) =>
      (await database
        .prepare(sql)
        .bind(siteId, operation, idempotencyKey)
        .first<{ count: number }>())!.count;
    return {
      succeededReceipts: await count(
        `SELECT COUNT(*) AS count FROM mcp_mutation_receipts
         WHERE site_id = ?1 AND operation = ?2 AND idempotency_key = ?3
           AND result_state = 'succeeded'`,
      ),
      failedReceipts: await count(
        `SELECT COUNT(*) AS count FROM mcp_mutation_receipts
         WHERE site_id = ?1 AND operation = ?2 AND idempotency_key = ?3
           AND result_state = 'failed'`,
      ),
      allowedAudit: await count(
        `SELECT COUNT(*) AS count FROM mcp_audit_events
         WHERE site_id = ?1 AND operation = ?2 AND idempotency_key = ?3
           AND outcome = 'allowed'`,
      ),
      deniedAudit: await count(
        `SELECT COUNT(*) AS count FROM mcp_audit_events
         WHERE site_id = ?1 AND operation = ?2 AND idempotency_key = ?3
           AND outcome = 'denied'`,
      ),
    };
  }

  async function expectOneSuccess(operation: string, idempotencyKey: string) {
    expect(await rowsFor(operation, idempotencyKey)).toStrictEqual({
      succeededReceipts: 1,
      failedReceipts: 0,
      allowedAudit: 1,
      deniedAudit: 0,
    });
  }

  async function openDraft(idempotencyKey = "open-joined-446-0001") {
    return resultOf<{ workspaceId: ContentWorkspaceId; revision: number }>(
      await applications().draftApplication.openWorkspace(
        principal,
        { expectedRevision: 0, idempotencyKey },
        context,
      ),
    );
  }

  async function createPage(workspaceId: ContentWorkspaceId) {
    return resultOf<{ pageId: string; revision: number }>(
      await applications().draftApplication.createPage(
        principal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-page-446-0001",
          title: "Workshop",
          slug: "workshop",
          startingLayout: "introduction",
        },
        context,
      ),
    );
  }

  async function uploadPhoto() {
    const assetId = createMediaAssetId("asset_joined_446_photo");
    await createMediaAssetApplication({
      siteId,
      actorId: createContentActorId("membership-owner"),
      assets: createD1MediaAssetStore(database),
      sources: createInMemoryMediaSourceStore(),
      findAssetUsages: async () => [],
    }).commands.upload({
      actorId: createContentActorId("membership-owner"),
      assetId,
      fileName: "photo.png",
      contentType: "image/png",
      byteLength: 3,
      width: 1600,
      height: 900,
      source: new Uint8Array([1, 2, 3]),
      idempotencyKey: "upload-joined-446-0001",
    });
    return assetId;
  }

  it("foundry.workspace.open", async () => {
    await openDraft();
    await expectOneSuccess("foundry.workspace.open", "open-joined-446-0001");
  });

  it("foundry.content.patch", async () => {
    const { workspaceId } = await openDraft();
    await applications().draftApplication.patchContent(
      principal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-content-446-0001",
        operations: [
          { op: "set", field: `${siteId}.name`, value: "Joined audit site" },
        ],
      },
      context,
    );
    await expectOneSuccess("foundry.content.patch", "patch-content-446-0001");
  });

  it("foundry.design.patch", async () => {
    const { workspaceId } = await openDraft();
    await applications().draftApplication.patchDesign(
      principal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-design-446-0001",
        operations: [{ op: "set_token", token: "colour.accent", value: "clay" }],
      },
      context,
    );
    await expectOneSuccess("foundry.design.patch", "patch-design-446-0001");
  });

  it("foundry.page.create", async () => {
    const { workspaceId } = await openDraft();
    await createPage(workspaceId);
    await expectOneSuccess("foundry.page.create", "create-page-446-0001");
  });

  it("foundry.page.rename", async () => {
    const { workspaceId } = await openDraft();
    const page = await createPage(workspaceId);
    await applications().draftApplication.renamePage(
      principal,
      {
        workspaceId,
        expectedRevision: page.revision,
        idempotencyKey: "rename-page-446-0001",
        pageId: page.pageId,
        title: "Workshops",
        slug: "workshops",
      },
      context,
    );
    await expectOneSuccess("foundry.page.rename", "rename-page-446-0001");
  });

  it("foundry.page.duplicate", async () => {
    const { workspaceId } = await openDraft();
    const page = await createPage(workspaceId);
    await applications().draftApplication.duplicatePage(
      principal,
      {
        workspaceId,
        expectedRevision: page.revision,
        idempotencyKey: "duplicate-page-446-0001",
        pageId: page.pageId,
        title: "Workshop copy",
        slug: "workshop-copy",
      },
      context,
    );
    await expectOneSuccess("foundry.page.duplicate", "duplicate-page-446-0001");
  });

  it("foundry.page.delete", async () => {
    const { workspaceId } = await openDraft();
    const page = await createPage(workspaceId);
    await applications().draftApplication.deletePage(
      principal,
      {
        workspaceId,
        expectedRevision: page.revision,
        idempotencyKey: "delete-page-446-0001",
        pageId: page.pageId,
      },
      context,
    );
    await expectOneSuccess("foundry.page.delete", "delete-page-446-0001");
  });

  it("foundry.page.restructure", async () => {
    const { workspaceId } = await openDraft();
    const page = await createPage(workspaceId);
    await applications().draftApplication.restructurePage(
      principal,
      {
        workspaceId,
        expectedRevision: page.revision,
        idempotencyKey: "restructure-page-446-0001",
        pageId: page.pageId,
        operations: [{ op: "add", sectionType: "proof", position: 1 }],
      },
      context,
    );
    await expectOneSuccess(
      "foundry.page.restructure",
      "restructure-page-446-0001",
    );
  });

  it("foundry.blog.create", async () => {
    const { workspaceId } = await openDraft();
    await applications().draftApplication.createBlogPost(
      principal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "blog-create-446-0001",
        post,
      },
      context,
    );
    await expectOneSuccess("foundry.blog.create", "blog-create-446-0001");
  });

  it("foundry.blog.update", async () => {
    const { workspaceId } = await openDraft();
    const created = resultOf<{ postId: string; revision: number }>(
      await applications().draftApplication.createBlogPost(
        principal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-446-0002",
          post,
        },
        context,
      ),
    );
    await applications().draftApplication.updateBlogPost(
      principal,
      {
        workspaceId,
        expectedRevision: created.revision,
        idempotencyKey: "blog-update-446-0001",
        postId: created.postId,
        post: { ...post, title: "Spring open day, rescheduled" },
      },
      context,
    );
    await expectOneSuccess("foundry.blog.update", "blog-update-446-0001");
  });

  it("foundry.preview.prepare", async () => {
    const { workspaceId } = await openDraft();
    await applications().draftApplication.preparePreview(
      principal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "preview-446-0001",
      },
      context,
    );
    await expectOneSuccess("foundry.preview.prepare", "preview-446-0001");
  });

  describe("foundry.media.place", () => {
    async function mediaRows() {
      const count = async (sql: string) =>
        (await database.prepare(sql).first<{ count: number }>())!.count;
      return {
        revisions: await count(
          "SELECT COUNT(*) AS count FROM media_occurrence_revisions",
        ),
        audit: await count(
          `SELECT COUNT(*) AS count FROM media_audit_events
           WHERE action = 'media.occurrence.replaced'`,
        ),
      };
    }

    function place(
      workspaceId: ContentWorkspaceId,
      assetId: string,
      expectedRevision = 0,
      idempotencyKey = "media-place-446-0001",
    ) {
      return applications().draftApplication.placeMedia(
        principal,
        {
          workspaceId,
          expectedRevision,
          idempotencyKey,
          pageId: homePage(installedSiteDefinition).id,
          slot: "hero",
          assetId,
        },
        context,
      );
    }

    it("records one receipt and one audit row for a successful place", async () => {
      const { workspaceId } = await openDraft();
      const assetId = await uploadPhoto();

      await place(workspaceId, assetId);

      await expectOneSuccess("foundry.media.place", "media-place-446-0001");
    });

    it("replays a same-key retry with no second photo write and no second media audit row", async () => {
      const { workspaceId } = await openDraft();
      const assetId = await uploadPhoto();
      const first = resultOf<{ revision: number }>(
        await place(workspaceId, assetId),
      );
      const mediaAfterFirst = await mediaRows();

      const retried = await place(workspaceId, assetId);

      expect(resultOf<{ revision: number; replayed: boolean }>(retried))
        .toMatchObject({ revision: first.revision, replayed: true });
      expect(mediaAfterFirst).toStrictEqual({ revisions: 1, audit: 1 });
      expect(await mediaRows()).toStrictEqual(mediaAfterFirst);
      expect(await rowsFor("foundry.media.place", "media-place-446-0001"))
        .toStrictEqual({
          succeededReceipts: 1,
          failedReceipts: 0,
          allowedAudit: 2,
          deniedAudit: 0,
        });
    });

    it("replays a same-key retry as its success when the current draft now has the pre-1.7.0 home shape (#481)", async () => {
      // A replay of a placement that succeeded must give back that success.
      // A stale answer would make the agent place the photo again with a new
      // key. The replay reads the revision the placement saved, not the
      // current draft.
      const { workspaceId } = await openDraft();
      const assetId = await uploadPhoto();
      const first = resultOf<{ revision: number; occurrenceId: string }>(
        await place(workspaceId, assetId),
      );
      const mediaAfterFirst = await mediaRows();
      // An older release then saved the draft in the old shape on top of the
      // placement: a new current revision with no `pages` list.
      const placedRow = (await database
        .prepare(
          `SELECT definition_json FROM content_revisions
           WHERE workspace_id = ?1 AND revision = ?2`,
        )
        .bind(workspaceId, first.revision)
        .first<{ definition_json: string }>())!;
      const oldShape = withLegacyHomeShape(
        JSON.parse(placedRow.definition_json),
      );
      const oldShapeHash = await sha256CanonicalJson(oldShape);
      await database.batch([
        database
          .prepare(
            `INSERT INTO content_revisions (
               workspace_id, revision, definition_json, content_hash,
               schema_version, renderer_version, production_base,
               request_hash, created_at, created_by
             )
             SELECT workspace_id, revision + 1, ?3, ?4, schema_version,
                    renderer_version, production_base,
                    'old-shape-request-hash', created_at, created_by
             FROM content_revisions
             WHERE workspace_id = ?1 AND revision = ?2`,
          )
          .bind(
            workspaceId,
            first.revision,
            JSON.stringify(oldShape),
            oldShapeHash,
          ),
        database
          .prepare(
            `UPDATE content_workspaces
             SET current_revision = ?2 + 1, current_content_hash = ?3
             WHERE workspace_id = ?1`,
          )
          .bind(workspaceId, first.revision, oldShapeHash),
      ]);

      const retried = await place(workspaceId, assetId);

      expect(
        resultOf<{ revision: number; occurrenceId: string; replayed: boolean }>(
          retried,
        ),
      ).toMatchObject({
        revision: first.revision,
        occurrenceId: first.occurrenceId,
        replayed: true,
      });
      expect(await mediaRows()).toStrictEqual(mediaAfterFirst);
      // The replay writes only what every replay of a success writes: one
      // more on the receipt's replay count, and one "allowed" audit row.
      expect(await rowsFor("foundry.media.place", "media-place-446-0001"))
        .toStrictEqual({
          succeededReceipts: 1,
          failedReceipts: 0,
          allowedAudit: 2,
          deniedAudit: 0,
        });
      await expect(
        database
          .prepare(
            `SELECT replay_count FROM mcp_mutation_receipts
             WHERE site_id = ?1 AND operation = 'foundry.media.place'
               AND idempotency_key = 'media-place-446-0001'`,
          )
          .bind(siteId)
          .first(),
      ).resolves.toEqual({ replay_count: 1 });
    });

    it("records a refused place as one denied row", async () => {
      const { workspaceId } = await openDraft();

      await expect(
        place(workspaceId, "asset_joined_446_missing"),
      ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

      expect(await rowsFor("foundry.media.place", "media-place-446-0001"))
        .toStrictEqual({
          succeededReceipts: 0,
          failedReceipts: 1,
          allowedAudit: 0,
          deniedAudit: 1,
        });
    });
  });
});
