import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createCampaignId,
  createCampaignRevisionId,
  createInMemoryPublishedSiteRepository,
  createMcpBlogApplication,
  createMcpCampaignApplication,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  mcpCampaignDraftScope,
  mcpContentDraftScope,
  mcpInitialScope,
  McpReadError,
  type Campaign,
  type CampaignRevision,
  type McpBlogRuntime,
  type McpCampaignRuntime,
  type McpConnectionGrant,
  type McpConnectionPrincipal,
  type McpReadAuditEvent,
  type McpRequestInterruption,
} from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import {
  createRequestExecutionContext,
  RequestCancelledError,
  RequestDeadlineExceededError,
} from "./mcp-http-support";

// #452. When run() returns, the work is finished, so the "allowed" audit row
// is written even if the deadline or a client cancel has stopped the request.
// When a write's run() throws after the request stopped, the write may or may
// not be committed: the row is "allowed" with reason DEADLINE_EXCEEDED or
// CANCELLED. A stop changes only whether the row can be written, never what a
// known result says: a write that refused with its own error code after the
// stop gets the same "denied" row it gets without a stop. See
// https://github.com/Humber-Foundry/foundry-cms/issues/452#issuecomment-7855418997.
// Every test awaits the deferred Worker work, so it proves the row
// is written, not only that the work was handed off.

const now = "2026-08-06T18:00:00.000Z";
const siteId = referenceSiteDefinition.site.id;
const requestTimeoutMs = 10;
const idempotencyKey = "33333333-3333-4333-8333-333333333333";
const campaignId = createCampaignId("11111111-1111-4111-8111-111111111111");
const revisionId = createCampaignRevisionId(
  "22222222-2222-4222-8222-222222222222",
);
const postId = "44444444-4444-4444-8444-444444444444";

function principal(scopes: ReadonlyArray<string>): McpConnectionPrincipal {
  return {
    connectionId: "connection-452",
    actorId: "agent-452",
    clientId: "https://client.example/mcp.json",
    siteId,
    scopes: [mcpInitialScope, ...scopes],
  };
}

/** A promise the test resolves or rejects at the step it chooses. */
function gate() {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  let reached: () => void = () => {};
  const isReached = new Promise<void>((done) => {
    reached = done;
  });
  return {
    async wait() {
      reached();
      await promise;
    },
    isReached,
    resolve,
    reject,
  };
}

function sampleCampaign(): Campaign {
  return {
    id: campaignId,
    siteId,
    lifecycleState: "draft",
    currentRevisionId: revisionId,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function sampleRevision(): CampaignRevision {
  return {
    id: revisionId,
    siteId,
    campaignId,
    revisionNumber: 1,
    provenance: { kind: "standalone" },
    subject: "August news",
    previewText: "What changed this month",
    headerImage: null,
    shareImage: null,
    callToAction: { label: "Read more", href: "/blog/august" },
    emailContent: {
      type: "doc",
      content: [],
    } as unknown as CampaignRevision["emailContent"],
    senderIdentityId: "sender_primary",
    complianceFooter: {
      version: "footer-v1",
      content: "Unsubscribe",
      unsubscribePlaceholder: "https://example.test/u?token={{token}}",
    },
    audienceDefinition: {
      id: "canonical-consent-and-suppression",
      version: 1,
    },
    schemaVersion: referenceSiteDefinition.schemaVersion,
    rendererVersion: "renderer-452",
    createdAt: now,
    createdByActorId: "mcp-agent-452",
  };
}

function fixture(
  options: Readonly<{
    beforeRecordInvocation?: () => Promise<void>;
    beforeFindConnection?: () => Promise<void>;
    createStandalone?: McpCampaignRuntime["createStandalone"];
    archivePost?: McpBlogRuntime["archivePost"];
  }> = {},
) {
  const audit: McpReadAuditEvent[] = [];
  let auditsStarted = 0;
  let unexpectedFailures = 0;
  const grant: McpConnectionGrant = {
    ...principal([mcpCampaignDraftScope, mcpContentDraftScope]),
    status: "active",
  };
  const read = createMcpReadApplication({
    site: createSiteApplication({
      siteId,
      publishedSites: createInMemoryPublishedSiteRepository([
        createPublishedSiteBundle(referenceSiteDefinition),
      ]),
    }),
    siteMetadata: {
      canonicalUrl: "https://foundry.example",
      locale: "en-CA",
      timeZone: "America/Vancouver",
      async getLiveRelease() {
        return null;
      },
    },
    connections: {
      async findCurrentConnection() {
        await options.beforeFindConnection?.();
        return grant;
      },
      async recordInvocation(event) {
        auditsStarted += 1;
        await options.beforeRecordInvocation?.();
        audit.push(event);
      },
    },
    cursors: {
      async encode() {
        return "unused";
      },
      async decode() {
        throw new Error("unused");
      },
    },
    createInvocationId: () => "invocation-452",
    now: () => now,
    reportUnexpectedFailure() {
      unexpectedFailures += 1;
    },
  });
  const campaigns = createMcpCampaignApplication({
    base: read,
    runtime: {
      createStandalone:
        options.createStandalone ??
        (async () => ({
          campaign: sampleCampaign(),
          revision: sampleRevision(),
          replayed: false,
        })),
    } as McpCampaignRuntime,
  });
  const blog = createMcpBlogApplication({
    base: read,
    runtime: {
      async findPost() {
        return {
          siteId,
          postId,
          workspaceId: "workspace_blog_452",
          contentRevision: 4,
          postRevision: 2,
          postRevisionId: "post_revision_2",
          collectionState: "active",
          workflowState: "editing",
          liveRevisionId: null,
          version: 3,
        };
      },
      archivePost:
        options.archivePost ??
        (async () => {
          throw new Error("unused");
        }),
    } as unknown as McpBlogRuntime,
  });
  const deferred: Promise<unknown>[] = [];
  const request = createRequestExecutionContext(requestTimeoutMs, (work) => {
    deferred.push(work);
  });
  return {
    read,
    campaigns,
    blog,
    audit,
    deferred,
    request,
    auditsStarted: () => auditsStarted,
    unexpectedFailures: () => unexpectedFailures,
  };
}

function createCampaign(state: ReturnType<typeof fixture>) {
  return state.campaigns.createCampaign(
    principal([mcpCampaignDraftScope]),
    {
      idempotencyKey,
      subject: "August news",
      previewText: "What changed this month",
      callToAction: { label: "Read more", href: "/blog/august" },
      emailContent: {
        type: "doc",
        content: [],
      } as unknown as CampaignRevision["emailContent"],
    },
    state.request.context,
  );
}

function archivePost(state: ReturnType<typeof fixture>) {
  return state.blog.archiveBlogPost(
    principal([mcpContentDraftScope]),
    { postId, idempotencyKey },
    state.request.context,
  );
}

function archivedResult(input: Parameters<McpBlogRuntime["archivePost"]>[0]) {
  return {
    archiveRequestId: input.idempotencyKey,
    archived: {
      siteId,
      postId,
      workspaceId: "workspace_blog_452",
      contentRevision: 5,
      postRevision: 2,
      postRevisionId: "post_revision_2",
      collectionState: "archived",
      workflowState: "editing",
      liveRevisionId: null,
      version: 4,
      selectedPostRevisionId: input.selectedPostRevisionId,
      withdrawalRequired: false,
    },
  } as Awaited<ReturnType<McpBlogRuntime["archivePost"]>>;
}

async function interrupt(
  state: ReturnType<typeof fixture>,
  interruption: McpRequestInterruption,
) {
  if (interruption === "deadline") {
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
  } else {
    state.request.context.cancel();
  }
}

const interruptionError = {
  deadline: RequestDeadlineExceededError,
  cancelled: RequestCancelledError,
} as const;

const unknownResultReason = {
  deadline: "DEADLINE_EXCEEDED",
  cancelled: "CANCELLED",
} as const;

function expectOneAllowedRow(
  state: ReturnType<typeof fixture>,
  operation: string,
  reason: string | null,
) {
  expect(state.audit).toHaveLength(1);
  expect(state.audit[0]).toMatchObject({
    invocationId: "invocation-452",
    operation,
    outcome: "allowed",
    reason,
  });
}

describe("MCP write audit when the request stops (#452)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const interruption of ["deadline", "cancelled"] as const) {
    describe(`stopped by ${interruption}`, () => {
      it("records allowed with no reason when a campaign create stops after the write", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const auditWrite = gate();
        const state = fixture({
          beforeRecordInvocation: () => auditWrite.wait(),
        });
        const pending = createCampaign(state);
        const settled = pending.catch((error: unknown) => error);
        await auditWrite.isReached;
        await interrupt(state, interruption);
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        expect(state.deferred).toHaveLength(1);
        expect(state.audit).toEqual([]);
        auditWrite.resolve();
        await Promise.all(state.deferred);
        expectOneAllowedRow(state, "foundry.campaign.create", null);
        state.request.dispose();
      });

      it("records allowed with the unknown-result reason when a campaign create stops during the write", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const write = gate();
        const state = fixture({
          async createStandalone() {
            await write.wait();
            return {
              campaign: sampleCampaign(),
              revision: sampleRevision(),
              replayed: false,
            };
          },
        });
        const settled = createCampaign(state).catch((error: unknown) => error);
        await write.isReached;
        await interrupt(state, interruption);
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        // The write may still commit after the response. The row says the
        // call was admitted and that its result is not known.
        write.resolve();
        await Promise.all(state.deferred);
        expectOneAllowedRow(
          state,
          "foundry.campaign.create",
          unknownResultReason[interruption],
        );
        state.request.dispose();
      });

      it("records allowed with no reason when a blog archive write finishes after the request stopped", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const write = gate();
        const state = fixture({
          async archivePost(input) {
            await write.wait();
            return archivedResult(input);
          },
        });
        const settled = archivePost(state).catch((error: unknown) => error);
        await write.isReached;
        await interrupt(state, interruption);
        // The archive call is not cut off by the request context, so run()
        // returns once the write is finished. The work is done, so the row
        // has no reason.
        write.resolve();
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        await Promise.all(state.deferred);
        expectOneAllowedRow(state, "foundry.blog.archive", null);
        state.request.dispose();
      });

      it("records allowed with the unknown-result reason when a blog archive write fails after the request stopped", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const write = gate();
        const state = fixture({
          async archivePost() {
            await write.wait();
            throw new Error("storage_unavailable");
          },
        });
        const settled = archivePost(state).catch((error: unknown) => error);
        await write.isReached;
        await interrupt(state, interruption);
        write.reject(new Error("storage_unavailable"));
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        await Promise.all(state.deferred);
        expectOneAllowedRow(
          state,
          "foundry.blog.archive",
          unknownResultReason[interruption],
        );
        state.request.dispose();
      });

      it("records the refusal when a blog archive write refuses with its own code after the request stopped", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const write = gate();
        const state = fixture({
          async archivePost() {
            await write.wait();
            throw new McpReadError(
              "VALIDATION_FAILED",
              "The blog command is not valid in the post's current state.",
            );
          },
        });
        const settled = archivePost(state).catch((error: unknown) => error);
        await write.isReached;
        await interrupt(state, interruption);
        write.resolve();
        // The client still gets the interruption error.
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        // The refusal is a known result: nothing changed. The row is the
        // same "denied" row the refusal gets without a stop, and it is still
        // written as deferred Worker work.
        expect(state.deferred).toHaveLength(1);
        await Promise.all(state.deferred);
        expect(state.audit).toHaveLength(1);
        expect(state.audit[0]).toMatchObject({
          invocationId: "invocation-452",
          operation: "foundry.blog.archive",
          outcome: "denied",
          reason: "VALIDATION_FAILED",
          scopesEvaluated: [mcpContentDraftScope],
        });
        state.request.dispose();
      });

      it("records allowed with the unknown-result reason when a write throws an unexpected error after the request stopped", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const write = gate();
        const state = fixture();
        const settled = state.read
          .executeScoped({
            principal: principal([mcpContentDraftScope]),
            operation: "foundry.blog.archive",
            auditInput: {},
            requiredScopes: [mcpContentDraftScope],
            context: state.request.context,
            changesStoredData: true,
            async run() {
              await write.wait();
              throw new Error("storage_unavailable");
            },
          })
          .catch((error: unknown) => error);
        await write.isReached;
        await interrupt(state, interruption);
        write.resolve();
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        await Promise.all(state.deferred);
        expectOneAllowedRow(
          state,
          "foundry.blog.archive",
          unknownResultReason[interruption],
        );
        state.request.dispose();
      });

      it("writes no row for a write that the request stopped before it was admitted", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const lookup = gate();
        let writes = 0;
        const state = fixture({
          beforeFindConnection: () => lookup.wait(),
          async archivePost() {
            writes += 1;
            throw new Error("unused");
          },
        });
        const settled = archivePost(state).catch((error: unknown) => error);
        await lookup.isReached;
        await interrupt(state, interruption);
        lookup.resolve();
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        await Promise.all(state.deferred);
        expect(writes).toBe(0);
        // The stop is not a fault, so it is not reported as one.
        expect(state.unexpectedFailures()).toBe(0);
        expect(state.auditsStarted()).toBe(0);
        expect(state.deferred).toEqual([]);
        state.request.dispose();
      });

      it("records a read whose run() returns after the request stopped", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const step = gate();
        const state = fixture();
        const settled = state.read
          .executeScoped({
            principal: principal([]),
            operation: "foundry.site.get",
            auditInput: {},
            context: state.request.context,
            changesStoredData: false,
            async run() {
              await step.wait();
              return { ok: true };
            },
          })
          .catch((error: unknown) => error);
        await step.isReached;
        await interrupt(state, interruption);
        step.resolve();
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        await Promise.all(state.deferred);
        expectOneAllowedRow(state, "foundry.site.get", null);
        state.request.dispose();
      });

      it("writes no row for a read cut off before run() returns", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const step = gate();
        const state = fixture();
        const settled = state.read
          .executeScoped({
            principal: principal([]),
            operation: "foundry.site.get",
            auditInput: {},
            context: state.request.context,
            changesStoredData: false,
            run: (execution) => execution.run(() => step.wait()),
          })
          .catch((error: unknown) => error);
        await step.isReached;
        await interrupt(state, interruption);
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        step.resolve();
        await Promise.all(state.deferred);
        expect(state.auditsStarted()).toBe(0);
        expect(state.audit).toEqual([]);
        expect(state.deferred).toEqual([]);
        state.request.dispose();
      });

      it("leaves a joined write as before: no invocation row from execute", async () => {
        // A tool with joinedAudit records its row inside its own write.
        // #452 does not change that path.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const step = gate();
        const state = fixture();
        let joinedFailures = 0;
        const settled = state.read
          .executeScoped({
            principal: principal([mcpContentDraftScope]),
            operation: "foundry.content.patch",
            auditInput: {},
            requiredScopes: [mcpContentDraftScope],
            context: state.request.context,
            joinedAudit: true,
            async recordJoinedFailure() {
              joinedFailures += 1;
            },
            run: (execution) => execution.run(() => step.wait()),
          })
          .catch((error: unknown) => error);
        await step.isReached;
        await interrupt(state, interruption);
        expect(await settled).toBeInstanceOf(interruptionError[interruption]);
        step.resolve();
        await Promise.all(state.deferred);
        expect(joinedFailures).toBe(0);
        expect(state.auditsStarted()).toBe(0);
        expect(state.deferred).toEqual([]);
        state.request.dispose();
      });
    });
  }
});
