import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRichTextDocumentFromPlainText } from "@humber-foundry/site-definition";
import {
  createContentWorkspaceId,
  createHumanMembershipId,
  createMcpContentActorId,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpInitialScope,
  mcpPublicationPublishScope,
  mcpPublicationScheduleScope,
  type ContentWorkspaceId,
  type McpConnectionPrincipal,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";
import { createContentPublicationApplicationForEnvironment } from "./content-publication-environment-runtime";
import { createMcpProductionApplications } from "./mcp-production-runtime";
import type { PrivateMediaBucket } from "./r2-media-source-store";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// The production commit the approved draft starts from. The test sets it as
// FOUNDRY_RELEASE_COMMIT_SHA, and the stub publisher reports it as the live
// production head.
const { productionCommit } = vi.hoisted(() => ({
  productionCommit: "b".repeat(40),
}));

// Stubbed, because it reaches outside the test: the GitHub content
// publisher. In production it calls the GitHub API and reads the release
// marker of the live site. publication.request reaches it in publish() (the
// production head, the release marker and the commit). publication.schedule
// reaches it in the check that the approved production base is still live.
// The stub reports that the approved base is live and that the commit
// succeeded. No deploy hook and no build is called: publish() stops at the
// commit, and the deployment is followed later by a refresh. D1 is not
// stubbed. It is a real local database.
vi.mock("./github-content-publisher", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./github-content-publisher")>();
  return {
    ...actual,
    readGitHubContentPublisherConfiguration: () => ({}),
    createGitHubContentPublisher: () => ({
      getChannelConfigurationHash: async () => "c".repeat(64),
      getProductionHead: async () => productionCommit,
      isReleaseLive: async () => true,
      createCommit: async () => ({
        state: "committed",
        commitSha: "d".repeat(40),
      }),
      readPublishedArtifact: async () => null,
    }),
  };
});

// Each MCP publication tool (foundry.publication.request, .schedule and
// .cancel) writes its result row through the publication store, and its
// audit row through recordPublicationInvocation. The store also writes a
// linked audit row with the same invocation id in the same D1 write. This
// file calls each tool through the production assembly
// (createMcpProductionApplications) over one migrated D1 database, and counts
// the rows (#467). It counts rows, not D1 change counts, because triggers
// change the change counts.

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
const scopes = [
  mcpInitialScope,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpPublicationPublishScope,
  mcpPublicationScheduleScope,
];
const principal: McpConnectionPrincipal = {
  connectionId: "connection-publication-467",
  actorId: "agent-publication-467",
  clientId: "client-publication",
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
// A schedule time one week after the real clock. The schedule tool refuses
// a time in the past and a time more than one year ahead.
const publishAt = new Date(
  Math.ceil(Date.now() / 60_000) * 60_000 + 7 * 24 * 60 * 60 * 1_000,
).toISOString();
const reportingTimeZone = "America/Toronto";

function resultOf<Result>(value: unknown): Result {
  return (value as { result: Result }).result;
}

type PublicationResult = Readonly<{
  operationId: string;
  state: string;
  replayed: boolean;
}>;

describe("each MCP publication tool records one result row and one audit row in D1 (#467)", () => {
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

  function environment() {
    return {
      FOUNDRY_DB: database,
      FOUNDRY_MEDIA: bucket,
      FOUNDRY_CANONICAL_ORIGIN: "https://foundry.example",
      FOUNDRY_MCP_OAUTH_SIGNING_KEY:
        "publication-audit-test-signing-secret-at-least-32-bytes",
    } as never;
  }

  function applications() {
    return createMcpProductionApplications(environment());
  }

  beforeEach(async () => {
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", productionCommit);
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
             ?1, ?2, ?3, 'client-publication',
             'https://client.example/callback', '["site.read"]', 'active',
             'membership-owner', ?4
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

  /** The audit rows the calls left for this operation and retry key. */
  async function auditFor(operation: string, idempotencyKey: string) {
    const count = async (outcome: "allowed" | "denied") =>
      (await database
        .prepare(
          `SELECT COUNT(*) AS count FROM mcp_audit_events
           WHERE site_id = ?1 AND operation = ?2 AND idempotency_key = ?3
             AND outcome = ?4`,
        )
        .bind(siteId, operation, idempotencyKey, outcome)
        .first<{ count: number }>())!.count;
    return { allowed: await count("allowed"), denied: await count("denied") };
  }

  /** The number of rows in one result table. */
  async function rowsIn(
    table:
      | "content_publications"
      | "blog_post_schedules"
      | "blog_post_schedule_cancellations",
  ) {
    return (await database
      .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
      .first<{ count: number }>())!.count;
  }

  /**
   * A draft with one new blog post, a preview the agent prepared of it, and
   * the Owner's approval of that preview. This is what the preview review
   * route does when the Owner approves: it approves the exact revision and
   * records the decision against the preview.
   */
  async function approvedDraft() {
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await applications().draftApplication.openWorkspace(
        principal,
        { expectedRevision: 0, idempotencyKey: "open-publication-467-0001" },
        context,
      ),
    );
    const workspaceId = createContentWorkspaceId(opened.workspaceId);
    const created = resultOf<{ revision: number }>(
      await applications().draftApplication.createBlogPost(
        principal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-467-0001",
          post,
        },
        context,
      ),
    );
    const preview = resultOf<{ previewId: string }>(
      await applications().draftApplication.preparePreview(
        principal,
        {
          workspaceId,
          expectedRevision: created.revision,
          idempotencyKey: "preview-467-0001",
        },
        context,
      ),
    );
    const approval = await (
      await createContentPublicationApplicationForEnvironment(
        environment(),
        workspaceId,
        createMcpContentActorId(principal),
      )
    ).commands.approve({
      workspaceId,
      revision: created.revision,
      approvedBy: createHumanMembershipId("membership-owner"),
      previewConfirmed: true,
    });
    await database
      .prepare(
        `INSERT INTO mcp_preview_reviews (
           preview_id, site_id, workspace_id, revision, decision,
           approval_id, reason, decided_by, decided_at
         ) VALUES (?1, ?2, ?3, ?4, 'approved', ?5, NULL,
           'membership-owner', ?6)`,
      )
      .bind(
        preview.previewId,
        siteId,
        workspaceId,
        created.revision,
        approval.id,
        now,
      )
      .run();
    return {
      workspaceId,
      revision: created.revision,
      approvalId: approval.id as string,
    };
  }

  function requestPublication(
    draft: Awaited<ReturnType<typeof approvedDraft>>,
    approvalId = draft.approvalId,
  ) {
    return applications().publicationApplication.requestPublication(
      principal,
      {
        workspaceId: draft.workspaceId,
        revision: draft.revision,
        approvalId,
        idempotencyKey: "publication-request-467-0001",
      },
      context,
    );
  }

  function schedulePublication(
    draft: Awaited<ReturnType<typeof approvedDraft>>,
    at = publishAt,
  ) {
    return applications().publicationApplication.schedulePublication(
      principal,
      {
        workspaceId: draft.workspaceId,
        revision: draft.revision,
        approvalId: draft.approvalId,
        publishAt: at,
        reportingTimeZone,
        idempotencyKey: "publication-schedule-467-0001",
      },
      context,
    );
  }

  function cancelSchedule(
    draft: Awaited<ReturnType<typeof approvedDraft>>,
    scheduleId: string,
  ) {
    return applications().publicationApplication.cancelPublicationSchedule(
      principal,
      {
        workspaceId: draft.workspaceId,
        revision: draft.revision,
        scheduleId,
        idempotencyKey: "publication-cancel-467-0001",
      },
      context,
    );
  }

  describe("foundry.publication.request", () => {
    const operation = "foundry.publication.request";
    const key = "publication-request-467-0001";

    it("records one publication row and one audit row for a success", async () => {
      const draft = await approvedDraft();

      const result = resultOf<PublicationResult>(
        await requestPublication(draft),
      );

      expect(result).toMatchObject({ state: "committed", replayed: false });
      expect(await rowsIn("content_publications")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 1,
        denied: 0,
      });
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const draft = await approvedDraft();
      const first = resultOf<PublicationResult>(
        await requestPublication(draft),
      );

      const retried = resultOf<PublicationResult>(
        await requestPublication(draft),
      );

      expect(retried).toStrictEqual({ ...first, replayed: true });
      expect(await rowsIn("content_publications")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 2,
        denied: 0,
      });
    });

    it("records a refused request as one denied row", async () => {
      const draft = await approvedDraft();

      await expect(
        requestPublication(draft, `approval_${"0".repeat(32)}`),
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });

      expect(await rowsIn("content_publications")).toBe(0);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 0,
        denied: 1,
      });
    });
  });

  describe("foundry.publication.schedule", () => {
    const operation = "foundry.publication.schedule";
    const key = "publication-schedule-467-0001";

    it("records one schedule row and one audit row for a success", async () => {
      const draft = await approvedDraft();

      const result = resultOf<PublicationResult>(
        await schedulePublication(draft),
      );

      expect(result).toMatchObject({ state: "active", replayed: false });
      expect(await rowsIn("blog_post_schedules")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 1,
        denied: 0,
      });
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const draft = await approvedDraft();
      const first = resultOf<PublicationResult>(
        await schedulePublication(draft),
      );

      const retried = resultOf<PublicationResult>(
        await schedulePublication(draft),
      );

      expect(retried).toStrictEqual({ ...first, replayed: true });
      expect(await rowsIn("blog_post_schedules")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 2,
        denied: 0,
      });
    });

    it("records a refused schedule as one denied row", async () => {
      const draft = await approvedDraft();

      await expect(
        schedulePublication(draft, "2020-01-01T09:00:00.000Z"),
      ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

      expect(await rowsIn("blog_post_schedules")).toBe(0);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 0,
        denied: 1,
      });
    });
  });

  describe("foundry.publication.cancel", () => {
    const operation = "foundry.publication.cancel";
    const key = "publication-cancel-467-0001";

    /** A draft with a pending schedule, made by the schedule tool. */
    async function scheduledDraft() {
      const draft = await approvedDraft();
      const schedule = resultOf<PublicationResult>(
        await schedulePublication(draft),
      );
      return { draft, scheduleId: schedule.operationId };
    }

    it("records one cancellation row and one audit row for a success", async () => {
      const { draft, scheduleId } = await scheduledDraft();

      const result = resultOf<PublicationResult>(
        await cancelSchedule(draft, scheduleId),
      );

      expect(result).toMatchObject({
        operationId: scheduleId,
        state: "cancelled",
        replayed: false,
      });
      expect(await rowsIn("blog_post_schedule_cancellations")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 1,
        denied: 0,
      });
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const { draft, scheduleId } = await scheduledDraft();
      const first = resultOf<PublicationResult>(
        await cancelSchedule(draft, scheduleId),
      );

      const retried = resultOf<PublicationResult>(
        await cancelSchedule(draft, scheduleId),
      );

      expect(retried).toStrictEqual({ ...first, replayed: true });
      expect(await rowsIn("blog_post_schedule_cancellations")).toBe(1);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 2,
        denied: 0,
      });
    });

    it("records a refused cancellation as one denied row", async () => {
      const { draft } = await scheduledDraft();

      await expect(
        cancelSchedule(draft, "schedule-467-missing"),
      ).rejects.toMatchObject({ code: "OBJECT_NOT_FOUND" });

      expect(await rowsIn("blog_post_schedule_cancellations")).toBe(0);
      expect(await auditFor(operation, key)).toStrictEqual({
        allowed: 0,
        denied: 1,
      });
    });
  });
});
