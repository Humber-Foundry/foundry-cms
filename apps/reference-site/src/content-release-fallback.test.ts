import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ContentPublicationReleaseCheckFailedError,
  ContentRevisionConfigurationError,
  createBlogPostOperationsApplication,
  createContentActorId,
  createContentWorkspaceId,
  createHumanMembershipId,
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
import { ReleaseMarkerUnavailableError } from "./github-content-publisher";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// The production base the installation gives when the build has no release
// marker. The test provider reports it as the production head.
const productionBase = "a".repeat(40);
const publicOrigin = "https://site.example";

let githubPrivateKey: string;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  githubPrivateKey = await exportPKCS8(pair.privateKey);
});

/** The publisher settings. The real publisher reads them. */
function publisherSettings() {
  return {
    FOUNDRY_GITHUB_APP_ID: "123",
    FOUNDRY_GITHUB_INSTALLATION_ID: "456",
    FOUNDRY_GITHUB_PRIVATE_KEY: githubPrivateKey,
    FOUNDRY_GITHUB_OWNER: "example-owner",
    FOUNDRY_GITHUB_REPOSITORY: "example-site",
    FOUNDRY_PRODUCTION_BRANCH: "main",
    FOUNDRY_PUBLIC_ORIGIN: publicOrigin,
    FOUNDRY_DEPLOYMENT_CHECK_NAME: "Cloudflare Workers",
    FOUNDRY_CLOUDFLARE_ACCOUNT_ID: "account-123",
    FOUNDRY_CLOUDFLARE_SCRIPT_TAG: "script-789",
    FOUNDRY_CLOUDFLARE_SCRIPT_NAME: "foundry-reference-site",
    FOUNDRY_CLOUDFLARE_BUILD_TRIGGER_ID: "trigger-456",
    FOUNDRY_CLOUDFLARE_API_TOKEN: "cloudflare-api-token",
    FOUNDRY_PUBLICATION_SIGNING_SECRET: "publication-signing-secret-32-bytes",
  };
}

/**
 * GitHub, Cloudflare and the live site, as the real publisher sees them on a
 * site whose build has no release marker. The live site answers 503 for its
 * release marker, as `/.well-known/foundry-release.json` does on such a
 * build. With `liveMarkerReads`, the first reads answer with `liveMarker`
 * instead. A test may set both after the call. Any other request is refused and recorded, so a test can show that
 * nothing was written.
 */
function providerFetch(
  options: { liveMarker?: unknown; liveMarkerReads?: number } = {},
) {
  let markerReads = 0;
  const requests: string[] = [];
  const refused: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push(`${method} ${url.origin}${url.pathname}`);
    if (url.origin === publicOrigin) {
      if (url.pathname !== "/.well-known/foundry-release.json") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      markerReads += 1;
      return markerReads <= (options.liveMarkerReads ?? 0)
        ? Response.json(options.liveMarker)
        : Response.json({ error: "release_marker_unavailable" }, { status: 503 });
    }
    if (url.origin === "https://api.cloudflare.com") {
      if (url.pathname.endsWith("/environment_variables")) {
        return Response.json({
          success: true,
          result: {},
          result_info: { page: 1, total_pages: 1 },
        });
      }
      if (url.pathname.endsWith("/script-789/triggers")) {
        return Response.json({
          success: true,
          result: [
            {
              trigger_uuid: "trigger-456",
              external_script_id: "script-789",
              build_command: "npm run build",
              deploy_command: "npm run deploy",
              root_directory: "/",
              branch_includes: ["main"],
              branch_excludes: [],
              path_includes: ["*"],
              path_excludes: [],
              build_caching_enabled: true,
              repo_connection: {
                repo_connection_uuid: "connection-1",
                provider_type: "github",
                provider_account_id: "account-owner",
                provider_account_name: "example-owner",
                repo_id: "repository-1",
                repo_name: "example-site",
              },
            },
          ],
        });
      }
    }
    if (url.origin === "https://api.github.com") {
      if (
        method === "POST" &&
        url.pathname === "/app/installations/456/access_tokens"
      ) {
        return Response.json({
          token: "installation-token",
          expires_at: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
        });
      }
      const repository = "/repos/example-owner/example-site";
      if (method === "GET" && url.pathname === `${repository}/git/ref/heads/main`) {
        return Response.json({ object: { sha: productionBase } });
      }
      // No earlier published files: every page is new.
      if (method === "GET" && url.pathname.startsWith(`${repository}/contents/`)) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
    }
    refused.push(`${method} ${url.origin}${url.pathname}`);
    return Response.json({ message: "refused by the test" }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { requests, refused };
}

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
    ...publisherSettings(),
    FOUNDRY_DB: database,
    FOUNDRY_PRODUCTION_BASE: productionBase,
  });
  const withoutFallback = () => ({
    ...publisherSettings(),
    FOUNDRY_DB: database,
  });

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
    vi.unstubAllGlobals();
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
  it("gets past the configuration step, then refuses to publish because the site has no release marker", async () => {
    // A build with no release marker answers 503 for its marker, so it is
    // never reported live, and a publish from it is refused before any
    // commit (decision on #386, docs/architecture/exact-revision-publication.md).
    // FOUNDRY_PRODUCTION_BASE lets the owner edit and approve before that.
    const provider = providerFetch();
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
    const refused = publications.commands.publish({
      workspaceId,
      approvalId: approval.id,
      requestedBy: membershipId,
      idempotencyKey: "publish-release-fallback",
    });

    // Only this check, before the claim, names the refusal that the
    // dashboard shows to the owner.
    await expect(refused).rejects.toBeInstanceOf(
      ContentPublicationReleaseCheckFailedError,
    );
    await expect(refused).rejects.toThrow("release_marker_unavailable");
    await expect(
      refused.catch((error: unknown) => (error as Error).cause),
    ).resolves.toBeInstanceOf(ReleaseMarkerUnavailableError);
    expect(provider.requests).toContain(
      `GET ${publicOrigin}/.well-known/foundry-release.json`,
    );
    // Nothing was written: no GitHub write, and no publication record.
    expect(provider.refused).toEqual([]);
    expect(
      provider.requests.filter(
        (request) =>
          !request.startsWith("GET ") &&
          !request.endsWith("/access_tokens"),
      ),
    ).toEqual([]);
    await expect(
      database
        .prepare("SELECT COUNT(*) AS count FROM content_publications")
        .first(),
    ).resolves.toEqual({ count: 0 });
  });

  it("keeps the same answer after the claim as it was: not the refusal, with the claimed row", async () => {
    // The marker is live for both reads of the check before the claim. Then
    // it answers 503 when the lease is renewed after the claim. That failure
    // keeps the handling it had before #386.
    const marker: { liveMarker?: unknown; liveMarkerReads?: number } = {};
    const provider = providerFetch(marker);
    const { approval, current } = await approvedWorkspace();
    const base = /^git:([0-9a-f]{40})@content:(.+)$/u.exec(
      current.inputs.productionBase,
    )!;
    marker.liveMarker = {
      commitSha: base[1],
      contentHash: base[2],
      schemaVersion: approval.fingerprint.schemaVersion,
    };
    marker.liveMarkerReads = 2;

    const publications =
      await createContentPublicationApplicationForEnvironment(
        withFallback(),
        workspaceId,
        actorId,
      );
    const failed = publications.commands.publish({
      workspaceId,
      approvalId: approval.id,
      requestedBy: membershipId,
      idempotencyKey: "publish-release-fallback-after-claim",
    });

    await expect(failed).rejects.toBeInstanceOf(ReleaseMarkerUnavailableError);
    await expect(failed).rejects.not.toBeInstanceOf(
      ContentPublicationReleaseCheckFailedError,
    );
    expect(
      provider.requests.filter((request) =>
        request.endsWith("/.well-known/foundry-release.json"),
      ),
    ).toHaveLength(3);
    // The claim wrote its row, and no commit was made.
    expect(provider.refused).toEqual([]);
    const rows = await database
      .prepare(
        "SELECT approval_id, status, commit_sha FROM content_publications",
      )
      .all();
    expect(rows.results).toEqual([
      expect.objectContaining({
        approval_id: approval.id,
        status: "requested",
        commit_sha: null,
      }),
    ]);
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
