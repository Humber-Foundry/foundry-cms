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

// Each MCP publication tool (foundry.publication.request, .schedule and
// .cancel) writes its result row through the publication store. The store
// writes the joined audit row in the same D1 write. After the store write,
// the tool writes the audit row again through recordPublicationInvocation,
// with the same invocation id. D1 keeps only the first of the two rows.
//
// This file calls each tool through the production assembly
// (createMcpProductionApplications) over one migrated D1 database, and
// counts the rows (#467). It counts rows. It does not compare D1 change
// counts, because triggers change the change counts.
//
// Stubbed, because each one reaches outside the test:
// - The GitHub content publisher. In production it calls the GitHub API.
//   foundry.publication.request uses it in publish() for three steps: it
//   reads the production head, it reads the release marker of the live
//   site, and it makes the commit. foundry.publication.schedule uses it to
//   make sure that the approved release commit is still live. The stub says
//   that the release commit is live and that the commit succeeded. The stub
//   configuration is empty, because the stub publisher reads none of it.
//   publish() calls no deploy hook and starts no build. It stops after the
//   commit. A later refresh follows the deployment.
// - The private photo bucket (R2). The tools in this file do not use it,
//   but the production assembly needs one.
// The test also sets FOUNDRY_RELEASE_COMMIT_SHA, which the deployed site
// gets from its build. Each new revision records it as its release commit.
// D1 is not stubbed. It is a real local database.
//
// Test input, not a stub: the execution context. In production the Worker
// runtime gives one to each MCP request. The test context never stops. In
// the success tests, it also reads the rows before the tool writes its own
// audit row.

const { releaseCommit } = vi.hoisted(() => ({
  releaseCommit: "b".repeat(40),
}));

vi.mock("./github-content-publisher", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./github-content-publisher")>();
  return {
    ...actual,
    readGitHubContentPublisherConfiguration: () => ({}),
    createGitHubContentPublisher: () => ({
      getChannelConfigurationHash: async () => "c".repeat(64),
      getProductionHead: async () => releaseCommit,
      isReleaseLive: async () => true,
      createCommit: async () => ({
        state: "committed",
        commitSha: "d".repeat(40),
      }),
      readPublishedArtifact: async () => null,
    }),
  };
});

const siteId = installedSiteDefinition.site.id;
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
// The test fixes the clock with fake timers. Only `Date` is fake. Timers
// run as usual. The production assembly takes no clock, and code in it
// reads the wall clock with `new Date()`. One example is the default `now`
// of createMcpPublicationApplication
// (packages/application/src/mcp-publications.ts:333). The assembly does
// not set it (apps/reference-site/src/mcp-production-runtime.ts:592). So
// the test fixes `Date` itself.
const fixedNow = "2026-12-18T12:00:00.000Z";
// One week after the fixed clock. The schedule tool refuses a time in the
// past. It also refuses a time more than one year later.
const publishAt = "2026-12-25T12:00:00.000Z";
const reportingTimeZone = "America/Toronto";

const tools = {
  request: {
    operation: "foundry.publication.request",
    idempotencyKey: "publication-request-467-0001",
    resultTable: "content_publications",
    resultIdColumn: "id",
    auditResultColumn: "publication_id",
  },
  schedule: {
    operation: "foundry.publication.schedule",
    idempotencyKey: "publication-schedule-467-0001",
    resultTable: "blog_post_schedules",
    resultIdColumn: "id",
    auditResultColumn: "schedule_id",
  },
  cancel: {
    operation: "foundry.publication.cancel",
    idempotencyKey: "publication-cancel-467-0001",
    resultTable: "blog_post_schedule_cancellations",
    resultIdColumn: "schedule_id",
    auditResultColumn: "schedule_id",
  },
} as const;
type Tool = (typeof tools)[keyof typeof tools];

type PublicationResult = Readonly<{
  operationId: string;
  state: "committed" | "active" | "cancelled";
  replayed: boolean;
}>;

/** What a tool call returns: the invocation id and the result. */
type ToolResponse = Readonly<{
  invocationId: string;
  result: PublicationResult;
}>;

/** One row of mcp_audit_events, with its SQLite row id. */
type AuditRow = Readonly<Record<string, unknown> & {
  row_id: number;
  invocation_id: string;
}>;

function resultOf<Result>(value: unknown): Result {
  return (value as { result: Result }).result;
}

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
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(fixedNow) });
    vi.stubEnv("FOUNDRY_RELEASE_COMMIT_SHA", releaseCommit);
    await database.batch([
      database
        .prepare(
          `INSERT INTO human_users (id, email, created_at)
           VALUES ('user-owner', 'owner@example.test', ?1)`,
        )
        .bind(fixedNow),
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
        .bind(siteId, fixedNow),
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
        .bind(principal.connectionId, principal.actorId, siteId, fixedNow),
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
    vi.useRealTimers();
  });

  async function count(sql: string, ...values: unknown[]) {
    return (await database
      .prepare(sql)
      .bind(...values)
      .first<{ count: number }>())!.count;
  }

  /**
   * Every audit row in the database, in the order D1 wrote them. The tests
   * read all of them, not only the rows with one operation or retry key. So
   * an extra row that a call writes is found, whatever it holds.
   */
  async function auditTable(): Promise<ReadonlyArray<AuditRow>> {
    return (
      await database
        .prepare(
          "SELECT rowid AS row_id, * FROM mcp_audit_events ORDER BY rowid",
        )
        .all<AuditRow>()
    ).results;
  }

  /**
   * The audit rows written after `before` was read. The rows in `before`
   * must still be there, with no change.
   */
  async function auditRowsAfter(before: ReadonlyArray<AuditRow>) {
    const after = await auditTable();
    expect(after.slice(0, before.length)).toStrictEqual(before);
    return after.slice(before.length);
  }

  /** The number of result rows of one tool. */
  async function resultRows(tool: Tool) {
    return count(`SELECT COUNT(*) AS count FROM ${tool.resultTable}`);
  }

  /** The number of result rows of one tool with this id. */
  async function resultRowsWithId(tool: Tool, operationId: string) {
    return count(
      `SELECT COUNT(*) AS count FROM ${tool.resultTable}
       WHERE ${tool.resultIdColumn} = ?1`,
      operationId,
    );
  }

  /** The fields of the one allowed audit row that a call must write. */
  function allowedAuditRow(
    tool: Tool,
    invocationId: string,
    result: PublicationResult,
    replayed: 0 | 1,
  ) {
    return {
      invocation_id: invocationId,
      site_id: siteId,
      connection_id: principal.connectionId,
      operation: tool.operation,
      outcome: "allowed",
      reason: null,
      occurred_at: fixedNow,
      idempotency_key: tool.idempotencyKey,
      replayed,
      [tool.auditResultColumn]: result.operationId,
    };
  }

  /**
   * The execution context that the Worker runtime gives each MCP request in
   * production. This one never stops and runs each operation as given.
   * `beforeDurableWrite` runs before each write that must finish even if the
   * request stops.
   */
  function executionContext(beforeDurableWrite?: () => Promise<void>) {
    return {
      throwIfExpired() {},
      interruption: () => null,
      run: <Result>(operation: () => Promise<Result>) => operation(),
      finishDurably: async <Result>(operation: () => Promise<Result>) => {
        await beforeDurableWrite?.();
        return operation();
      },
    };
  }

  /**
   * An execution context that reads the rows before each write that must
   * finish even if the request stops. On a success, the only such write is
   * the audit row from recordPublicationInvocation. So the first reading
   * shows the rows that the store wrote, before that second write.
   */
  function contextReading(tool: Tool) {
    const readings: Array<
      Readonly<{ results: number; audit: ReadonlyArray<AuditRow> }>
    > = [];
    return {
      readings,
      context: executionContext(async () => {
        readings.push({
          results: await resultRows(tool),
          audit: await auditTable(),
        });
      }),
    };
  }

  const context = executionContext();

  /**
   * A draft with one new blog post, a preview of it that the agent prepared,
   * and the Owner's approval of that revision. This copies what the preview
   * review route does when the Owner approves: it approves the exact
   * revision, then records the decision for the preview. The three tools do
   * not read the review row. It is here so that the approval is the one a
   * person gives in production.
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
        fixedNow,
      )
      .run();
    return {
      workspaceId,
      revision: created.revision,
      approvalId: approval.id as string,
    };
  }

  type ApprovedDraft = Awaited<ReturnType<typeof approvedDraft>>;

  async function requestPublication(
    draft: ApprovedDraft,
    options: { approvalId?: string; context?: typeof context } = {},
  ) {
    return (await applications().publicationApplication.requestPublication(
      principal,
      {
        workspaceId: draft.workspaceId,
        revision: draft.revision,
        approvalId: options.approvalId ?? draft.approvalId,
        idempotencyKey: tools.request.idempotencyKey,
      },
      options.context ?? context,
    )) as unknown as ToolResponse;
  }

  async function schedulePublication(
    draft: ApprovedDraft,
    options: { publishAt?: string; context?: typeof context } = {},
  ) {
    return (await applications().publicationApplication.schedulePublication(
      principal,
      {
        workspaceId: draft.workspaceId,
        revision: draft.revision,
        approvalId: draft.approvalId,
        publishAt: options.publishAt ?? publishAt,
        reportingTimeZone,
        idempotencyKey: tools.schedule.idempotencyKey,
      },
      options.context ?? context,
    )) as unknown as ToolResponse;
  }

  async function cancelSchedule(
    draft: ApprovedDraft,
    scheduleId: string,
    options: { context?: typeof context } = {},
  ) {
    return (await applications().publicationApplication
      .cancelPublicationSchedule(
        principal,
        {
          workspaceId: draft.workspaceId,
          revision: draft.revision,
          scheduleId,
          idempotencyKey: tools.cancel.idempotencyKey,
        },
        options.context ?? context,
      )) as unknown as ToolResponse;
  }

  /** The error of a call that must be refused. */
  async function refusalOf(call: Promise<unknown>) {
    try {
      await call;
    } catch (error) {
      return error as { code: string; invocationId: string | null };
    }
    throw new Error("The call was not refused.");
  }

  /**
   * One success wrote one result row, with the result id, and one audit
   * row. The audit row is the allowed row of this invocation, and it names
   * the result. The store wrote both rows in one D1 write: they were there
   * before the tool wrote the audit row a second time. That second write
   * added no row and changed no row.
   */
  async function expectOneJoinedSuccess(
    tool: Tool,
    before: ReadonlyArray<AuditRow>,
    response: ToolResponse,
    readings: ReturnType<typeof contextReading>["readings"],
  ) {
    const joinedRow = [
      expect.objectContaining(
        allowedAuditRow(tool, response.invocationId, response.result, 0),
      ),
    ];
    expect(readings).toHaveLength(1);
    expect(readings[0]!.results).toBe(1);
    expect(readings[0]!.audit.slice(0, before.length)).toStrictEqual(before);
    const storeRows = readings[0]!.audit.slice(before.length);
    expect(storeRows).toEqual(joinedRow);
    expect(await auditRowsAfter(before)).toStrictEqual(storeRows);
    expect(await resultRows(tool)).toBe(1);
    expect(await resultRowsWithId(tool, response.result.operationId)).toBe(1);
  }

  /**
   * A same-key retry replayed the first result. The audit row of the first
   * call is still there, with no change. The retry wrote one new audit row
   * for its own invocation, marked as a replay. It wrote no result row.
   */
  async function expectReplayedRetry(
    tool: Tool,
    call: () => Promise<ToolResponse>,
  ) {
    const before = await auditTable();
    const first = await call();
    const afterFirst = await auditTable();
    expect(afterFirst.slice(0, before.length)).toStrictEqual(before);
    expect(afterFirst.slice(before.length)).toEqual([
      expect.objectContaining(
        allowedAuditRow(tool, first.invocationId, first.result, 0),
      ),
    ]);

    const retried = await call();

    expect(retried.result).toStrictEqual({ ...first.result, replayed: true });
    expect(retried.invocationId).not.toBe(first.invocationId);
    expect(await auditRowsAfter(afterFirst)).toEqual([
      expect.objectContaining(
        allowedAuditRow(tool, retried.invocationId, first.result, 1),
      ),
    ]);
    expect(await resultRows(tool)).toBe(1);
    expect(await resultRowsWithId(tool, first.result.operationId)).toBe(1);
  }

  /**
   * A refused call wrote no result row and one audit row: the denied row of
   * this invocation, with the error code as its reason.
   */
  async function expectOneDenial(
    tool: Tool,
    code: string,
    call: () => Promise<unknown>,
  ) {
    const before = await auditTable();

    const error = await refusalOf(call());

    expect(error.code).toBe(code);
    expect(error.invocationId).toEqual(expect.any(String));
    expect(await auditRowsAfter(before)).toEqual([
      expect.objectContaining({
        invocation_id: error.invocationId,
        site_id: siteId,
        connection_id: principal.connectionId,
        operation: tool.operation,
        outcome: "denied",
        reason: code,
        occurred_at: fixedNow,
        idempotency_key: tool.idempotencyKey,
        replayed: 0,
      }),
    ]);
    expect(await resultRows(tool)).toBe(0);
  }

  describe("foundry.publication.request", () => {
    const tool = tools.request;

    it("records one publication row and one joined audit row for a success", async () => {
      const draft = await approvedDraft();
      const before = await auditTable();
      const { context: reading, readings } = contextReading(tool);

      const response = await requestPublication(draft, { context: reading });

      expect(response.result).toMatchObject({
        state: "committed",
        replayed: false,
      });
      await expectOneJoinedSuccess(tool, before, response, readings);
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const draft = await approvedDraft();

      await expectReplayedRetry(tool, () => requestPublication(draft));
    });

    it("records a refused request as one denied row", async () => {
      const draft = await approvedDraft();

      await expectOneDenial(tool, "APPROVAL_REQUIRED", () =>
        requestPublication(draft, { approvalId: `approval_${"0".repeat(32)}` }),
      );
    });
  });

  describe("foundry.publication.schedule", () => {
    const tool = tools.schedule;

    it("records one schedule row and one joined audit row for a success", async () => {
      const draft = await approvedDraft();
      const before = await auditTable();
      const { context: reading, readings } = contextReading(tool);

      const response = await schedulePublication(draft, { context: reading });

      expect(response.result).toMatchObject({
        state: "active",
        replayed: false,
      });
      await expectOneJoinedSuccess(tool, before, response, readings);
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const draft = await approvedDraft();

      await expectReplayedRetry(tool, () => schedulePublication(draft));
    });

    it("records a refused schedule as one denied row", async () => {
      const draft = await approvedDraft();

      await expectOneDenial(tool, "VALIDATION_FAILED", () =>
        schedulePublication(draft, { publishAt: "2026-12-17T12:00:00.000Z" }),
      );
    });
  });

  describe("foundry.publication.cancel", () => {
    const tool = tools.cancel;

    /** A draft with an active schedule, made by the schedule tool. */
    async function scheduledDraft() {
      const draft = await approvedDraft();
      const schedule = await schedulePublication(draft);
      return { draft, scheduleId: schedule.result.operationId };
    }

    async function scheduleStates() {
      return (
        await database
          .prepare("SELECT state FROM blog_post_schedules")
          .all<{ state: string }>()
      ).results.map((row: { state: string }) => row.state);
    }

    it("records one cancellation row and one joined audit row for a success", async () => {
      const { draft, scheduleId } = await scheduledDraft();
      const before = await auditTable();
      const { context: reading, readings } = contextReading(tool);

      const response = await cancelSchedule(draft, scheduleId, {
        context: reading,
      });

      expect(response.result).toStrictEqual({
        operationId: scheduleId,
        state: "cancelled",
        replayed: false,
      });
      await expectOneJoinedSuccess(tool, before, response, readings);
      expect(await scheduleStates()).toStrictEqual(["cancelled"]);
    });

    it("replays a same-key retry with one allowed audit row per call", async () => {
      const { draft, scheduleId } = await scheduledDraft();

      await expectReplayedRetry(tool, () => cancelSchedule(draft, scheduleId));
      expect(await scheduleStates()).toStrictEqual(["cancelled"]);
    });

    it("records a refused cancellation as one denied row", async () => {
      const { draft } = await scheduledDraft();

      await expectOneDenial(tool, "OBJECT_NOT_FOUND", () =>
        cancelSchedule(draft, "schedule-467-missing"),
      );
      expect(await scheduleStates()).toStrictEqual(["active"]);
    });
  });
});
