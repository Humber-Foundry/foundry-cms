import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ContentRevisionConfigurationError,
  createBlogPostOperationsApplication,
  createContentActorId,
  createContentWorkspaceId,
  createHumanMembershipId,
  type ContentPublishedRevisionReader,
  type ContentPublisher,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";
import { restoreArchivedBlogPostAsDraft } from "./blog-post-operations-runtime";
import { createContentPublicationApplicationForEnvironment } from "./content-publication-environment-runtime";
import { createContentRevisionApplicationForEnvironment } from "./content-revision-environment-runtime";
import { createD1BlogPostOperationsStore } from "./d1-blog-post-operations-store";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// The production base the installation gives when the build has no release
// marker. The test publisher reports it as the production head.
const productionBase = "a".repeat(40);

const publisher = {
  async getChannelConfigurationHash() {
    return "channel-a";
  },
  async getProductionHead() {
    return productionBase;
  },
  async isReleaseLive() {
    return true;
  },
  async createCommit({ assertLease }) {
    return (await assertLease())
      ? { state: "committed" as const, commitSha: "c".repeat(40) }
      : { state: "blocked" as const, detail: "publication_lease_lost" };
  },
  async reconcileCommit() {
    return { state: "not-found" as const };
  },
  async retryReference() {
    return { state: "failed" as const, detail: "unused" };
  },
  async getDeploymentStatus() {
    return "unknown" as const;
  },
  async retryDeployment() {
    return { state: "failed" as const };
  },
  // No earlier published files: every page is new.
  async readPublishedArtifact() {
    return null;
  },
} satisfies ContentPublisher & ContentPublishedRevisionReader;

vi.mock("./github-content-publisher", () => ({
  createGitHubContentPublisher: () => publisher,
  readGitHubContentPublisherConfiguration: () => ({}),
}));

/**
 * A build with no release marker embeds `FOUNDRY_RELEASE_COMMIT_SHA` as `""`
 * (`next.config.ts`). Then the release commit is the installation's
 * `FOUNDRY_PRODUCTION_BASE` (#386). Publication and blog operations use the
 * same rule as the dashboard editing pages.
 */
describe("the release commit when the build has no release marker (#386)", () => {
  const actorId = createContentActorId("membership-editor");
  const membershipId = createHumanMembershipId("membership-editor");
  const siteId = installedSiteDefinition.site.id;
  const now = "2026-11-01T07:59:59.000Z";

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

  const withFallback = () => ({
    FOUNDRY_DB: database,
    FOUNDRY_PRODUCTION_BASE: productionBase,
  });
  const withoutFallback = () => ({ FOUNDRY_DB: database });

  beforeEach(async () => {
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", "");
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

  // A refusal test makes its post on a build with a release marker, so that
  // setup does not depend on the rule under test. Then it goes back to the
  // empty marker.
  async function withReleaseMarker<Result>(setup: () => Promise<Result>) {
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", productionBase);
    try {
      return await setup();
    } finally {
      vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", "");
    }
  }

  const workspaceId = createContentWorkspaceId("workspace_release_fallback");
  const postId = createBlogPostId("00000000-0000-4000-8000-000000000386");

  /** A workspace with one new blog post, so it has a change to publish. */
  async function workspaceWithNewPost(
    environment: ReturnType<typeof withFallback>,
  ) {
    const revisions = await createContentRevisionApplicationForEnvironment(
      environment,
      workspaceId,
      actorId,
    );
    await revisions.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-release-fallback-workspace",
    });
    await revisions.commands.createBlogPost({
      actorId,
      workspaceId,
      siteId,
      schemaVersion: installedSiteDefinition.schemaVersion,
      baseRevision: 0,
      post: {
        id: postId,
        slug: "release-fallback-post",
        title: "Release fallback post",
        excerpt: "A post published, archived and restored.",
        seo: {
          title: "Release fallback post",
          description: "A post published, archived and restored.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Body."),
      },
      idempotencyKey: "create-release-fallback-post",
    });
    return revisions;
  }

  async function approvedWorkspace() {
    const environment = withFallback();
    const revisions = await workspaceWithNewPost(environment);
    const current = await revisions.queries.getCurrent();
    const approval = await (
      await createContentPublicationApplicationForEnvironment(
        environment,
        workspaceId,
        actorId,
      )
    ).commands.approve({
      workspaceId,
      revision: current.revision,
      approvedBy: membershipId,
      previewConfirmed: true,
    });
    return { approval, current };
  }

  async function archivedPost() {
    await workspaceWithNewPost(withFallback());
    const store = createD1BlogPostOperationsStore(database);
    const post = await store.findPost(siteId, postId);
    await createBlogPostOperationsApplication({
      store,
      now: () => now,
      createId: (kind) => `${kind}_release_fallback`,
      timeZoneDatabaseVersion: () => "2026a",
    }).commands.archive({
      actorId,
      siteId,
      postId,
      selectedPostRevisionId: post!.postRevisionId,
      idempotencyKey: "archive-release-fallback-post",
    });
    return { postRevisionId: post!.postRevisionId };
  }

  // Each of these two tests runs every step with the empty marker: it makes
  // the draft, approves it, and then publishes or restores.
  it("publishes with FOUNDRY_PRODUCTION_BASE as the release commit", async () => {
    const environment = withFallback();
    const { approval, current } = await approvedWorkspace();
    expect(current.inputs.productionBase).toMatch(
      new RegExp(`^git:${productionBase}@content:`, "u"),
    );

    const publications =
      await createContentPublicationApplicationForEnvironment(
        environment,
        workspaceId,
        actorId,
      );
    const publication = await publications.commands.publish({
      workspaceId,
      approvalId: approval.id,
      requestedBy: membershipId,
      idempotencyKey: "publish-release-fallback",
    });

    expect(publication).toMatchObject({
      status: "committed",
      commitSha: "c".repeat(40),
    });
  });

  it("restores an archived blog post with FOUNDRY_PRODUCTION_BASE as the release commit", async () => {
    const environment = withFallback();
    const { postRevisionId } = await archivedPost();

    const restored = await restoreArchivedBlogPostAsDraft({
      environment,
      actorId,
      postId,
      selectedPostRevisionId: postRevisionId,
      idempotencyKey: "restore-release-fallback-post",
    });

    expect(restored).toMatchObject({
      targetVisibility: "unpublished",
      sourcePostRevisionId: postRevisionId,
    });
  });

  it("refuses a publication when there is no marker and no production base", async () => {
    await expect(
      createContentPublicationApplicationForEnvironment(
        withoutFallback(),
        workspaceId,
        actorId,
      ),
    ).rejects.toBeInstanceOf(ContentRevisionConfigurationError);
  });

  it("refuses a blog post restore when there is no marker and no production base", async () => {
    const { postRevisionId } = await withReleaseMarker(archivedPost);

    await expect(
      restoreArchivedBlogPostAsDraft({
        environment: withoutFallback(),
        actorId,
        postId,
        selectedPostRevisionId: postRevisionId,
        idempotencyKey: "restore-release-fallback-post",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConfigurationError);
  });

  it("refuses both when the production base is not a commit id", async () => {
    const environment = {
      FOUNDRY_DB: database,
      FOUNDRY_PRODUCTION_BASE: "main",
    };
    await expect(
      createContentPublicationApplicationForEnvironment(
        environment,
        workspaceId,
        actorId,
      ),
    ).rejects.toBeInstanceOf(ContentRevisionConfigurationError);
    const { postRevisionId } = await withReleaseMarker(archivedPost);
    await expect(
      restoreArchivedBlogPostAsDraft({
        environment,
        actorId,
        postId,
        selectedPostRevisionId: postRevisionId,
        idempotencyKey: "restore-release-fallback-post",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConfigurationError);
  });
});
