import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createContentActorId,
  createMediaAssetId,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";
import { contentWorkspaceIdForMutation } from "./content-workspace-ids";
import type { PrivateMediaBucket } from "./r2-media-source-store";
import { createMcpWorkerApplications } from "./mcp-production-runtime";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

// The custom Worker runs the MCP endpoint outside Next (#387). There,
// `server-only` always throws, and no OpenNext request has set up the
// Cloudflare context. So this file does not mock `server-only`: a module that
// imports it fails here as it fails on the Worker. And `getCloudflareContext`
// throws, so a builder that reads it instead of the Worker's own environment
// fails.
const cloudflareContext = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    cloudflareContext.calls += 1;
    throw new Error("getCloudflareContext_called_on_the_worker_path");
  },
}));

const productionBase = "b".repeat(40);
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

describe("the MCP draft and media applications on the custom Worker (#387)", () => {
  const actorId = createContentActorId("membership-editor");
  const siteId = installedSiteDefinition.site.id;
  const now = "2026-12-01T00:00:00.000Z";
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
      "0034_blog_post_schedule_proposal_declines.sql",
      "0040_content_workspace_media_references.sql",
    ],
    { compatibilityDate: "2026-07-26" },
  );

  beforeEach(async () => {
    cloudflareContext.calls = 0;
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", productionBase);
    await database.batch([
      database
        .prepare(
          `INSERT INTO human_users (id, email, created_at)
           VALUES ('user-editor', 'editor@example.com', ?1)`,
        )
        .bind(now),
      database
        .prepare(
          `INSERT INTO human_external_identities (
             site_id, issuer, subject, user_id, created_at
           ) VALUES (?1, 'https://access.example.com', 'editor',
                     'user-editor', ?2)`,
        )
        .bind(siteId, now),
      database
        .prepare(
          `INSERT INTO human_memberships (
             id, site_id, user_id, email, identity_issuer,
             identity_subject, role, status, created_at, updated_at
           ) VALUES (
             ?1, ?2, 'user-editor', 'editor@example.com',
             'https://access.example.com', 'editor', 'editor', 'active',
             ?3, ?3
           )`,
        )
        .bind(actorId, siteId, now),
    ]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("opens and loads a draft workspace from the Worker's own environment", async () => {
    const applications = createMcpWorkerApplications({
      FOUNDRY_DB: database,
      FOUNDRY_MEDIA: bucket,
    });
    const workspaceId = await contentWorkspaceIdForMutation(
      actorId,
      "open-on-the-worker",
    );

    const opened = await applications.openDraftRevisions(actorId, "open-on-the-worker");
    await opened.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "open-on-the-worker",
    });
    const loaded = await applications.draftRevisions(workspaceId, actorId);

    await expect(loaded.queries.getCurrent()).resolves.toMatchObject({
      workspaceId,
      revision: 0,
    });
    expect(cloudflareContext.calls).toBe(0);
  });

  it("builds the media library from the Worker's own environment", async () => {
    const applications = createMcpWorkerApplications({
      FOUNDRY_DB: database,
      FOUNDRY_MEDIA: bucket,
    });

    await expect(
      applications
        .mediaLibrary(actorId)
        .queries.getAsset(
          createMediaAssetId("asset_00000000000000000000000000000387"),
        ),
    ).resolves.toBeNull();
    expect(cloudflareContext.calls).toBe(0);
  });
});
