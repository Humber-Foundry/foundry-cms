import { describe, expect, it } from "vitest";

import {
  createPageComponentRegistry,
  createRegisteredPageComponent,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSiteId,
  findPageById,
  findTranslation,
  foundationPageComponentRegistry,
  homePage,
  isMintedPageId,
  languageView,
  listEditableSiteFields,
  listTranslatableSiteFields,
  mintedPageId,
  referenceSiteDefinition,
  setTranslationEntry,
  translationWork,
  type PageComponentRegistry,
  type PageSection,
  type RegisteredPageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  ContentWorkspaceAccessError,
  createCanonicalPreviewArtifactHash,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  createInMemoryPublishedSiteRepository,
  createMcpDraftApplication,
  createMcpReadApplication,
  createPublishedSiteBundle,
  createSiteApplication,
  McpMediaValidationError,
  McpReadError,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpDraftBaseOutdatedReason,
  mcpInitialScope,
  mcpMediaListMaxPageSize,
  mcpMediaUploadMaxByteLength,
  mcpRestructureScopes,
  mcpRevisionScopes,
  sha256CanonicalJson,
  type McpMediaAsset,
  type McpMutationFailure,
  type ContentRevision,
  type ContentRevisionApplication,
  type ContentWorkspaceId,
  type JoinedMcpMutationAudit,
  type JoinedMcpMutationResult,
  type McpConnectionPrincipal,
  type McpReadAuditEvent,
} from "./index";

const now = "2026-07-29T20:00:00.000Z";
const productionBase = "a".repeat(40);
const rendererVersion = "renderer-55";

function principal(
  scopes: ReadonlyArray<string>,
  siteId = referenceSiteDefinition.site.id,
): McpConnectionPrincipal {
  return {
    connectionId: "connection-55",
    actorId: "agent-55",
    clientId: "https://client.example/mcp.json",
    siteId,
    scopes,
  };
}

/**
 * `siteDefinition` replaces the published site and the start of every draft.
 * `pageComponents` is the installation's section registry, given to the read,
 * draft and content revision applications alike, as the real runtime does.
 */
function fixture(
  scopes: ReadonlyArray<string>,
  {
    siteDefinition = referenceSiteDefinition,
    pageComponents,
  }: Readonly<{
    siteDefinition?: SiteDefinition;
    pageComponents?: PageComponentRegistry;
  }> = {},
) {
  let activePrincipal = principal(scopes);
  const workspaces = new Map<ContentWorkspaceId, ContentRevisionApplication>();
  // What this installation runs. `install` changes it, as a publish does: a
  // new draft starts from it, and an older draft is loaded against it.
  let installed = { siteDefinition, productionBase };
  const workspaceStores = new Map<
    ContentWorkspaceId,
    ReturnType<typeof createInMemoryContentRevisionStore>
  >();
  const workspaceBases = new Map<ContentWorkspaceId, string>();
  const revisionApplication = (
    workspaceId: ContentWorkspaceId,
    actorId: Parameters<typeof createContentRevisionApplication>[0]["actorId"],
  ) => {
    let store = workspaceStores.get(workspaceId);
    if (store === undefined) {
      store = storeWithReceipts();
      workspaceStores.set(workspaceId, store);
    }
    const application = createContentRevisionApplication({
      siteDefinition: installed.siteDefinition,
      ...(pageComponents === undefined ? {} : { pageComponents }),
      store,
      workspaceId,
      actorId,
      rendererVersion,
      productionBase: installed.productionBase,
      now: () => now,
    });
    workspaces.set(workspaceId, application);
    workspaceBases.set(workspaceId, installed.productionBase);
    return application;
  };
  const workspaceByKey = new Map<string, ContentWorkspaceId>();
  const audit: string[] = [];
  const auditEvents: McpReadAuditEvent[] = [];
  // Failures discovered after a command is admitted go to the joined mutation
  // recorder rather than the read-audit list, so their evidence is captured
  // here to keep it assertable.
  const failureEvents: McpReadAuditEvent[] = [];
  const previewScopesEvaluated: string[][] = [];
  const previews = new Map<
    string,
    Readonly<{ requestHash: string; previewId: string }>
  >();
  const failures = new Map<
    string,
    Readonly<{
      inputHash: string;
      observedAt: string;
      error: McpMutationFailure;
    }>
  >();
  // The MCP success receipts. D1 writes one inside the draft write that
  // carries the joined audit (d1-content-revision-store.ts,
  // prepareMcpMutationReceiptInsert at :85, written by persist at :773 and
  // by recordJoinedMcpAudit at :1210). A repeated write of the same input
  // keeps the first receipt.
  const successes = new Map<
    string,
    Readonly<{
      inputHash: string;
      resultHash: string;
      workspaceId: ContentWorkspaceId;
      revision: number;
      contentHash: string;
      previewId: string | null;
    }>
  >();
  // The replay count of each success receipt, keyed as `successes`. As D1
  // (replay_count), each replay of a success adds one.
  const replayCounts = new Map<string, number>();
  const recordSuccess = (
    audit: JoinedMcpMutationAudit,
    result: JoinedMcpMutationResult,
  ) => {
    const key =
      `${audit.siteId}:${audit.actorId}:${audit.operation}:` +
      `${audit.idempotencyKey}`;
    if (successes.has(key)) return;
    successes.set(key, {
      inputHash: audit.inputHash,
      resultHash: result.resultHash,
      workspaceId: result.workspaceId,
      revision: result.revision,
      contentHash: result.contentHash,
      previewId: result.previewId ?? null,
    });
  };
  /** The in-memory draft store, writing the success receipt D1 writes. */
  const storeWithReceipts = (): ReturnType<
    typeof createInMemoryContentRevisionStore
  > => {
    const base = createInMemoryContentRevisionStore();
    return {
      ...base,
      async initialize(initialRevision, ownerActorId, joinedAudit) {
        const created = await base.initialize(initialRevision, ownerActorId);
        if (created && joinedAudit !== undefined) {
          recordSuccess(joinedAudit, {
            resultHash: initialRevision.inputs.contentHash,
            workspaceId: initialRevision.workspaceId,
            revision: initialRevision.revision,
            contentHash: initialRevision.inputs.contentHash,
          });
        }
        return created;
      },
      async persist(command) {
        const persisted = await base.persist(command);
        if (command.joinedAudit !== undefined) {
          recordSuccess(command.joinedAudit, {
            resultHash: persisted.revision.inputs.contentHash,
            workspaceId: persisted.revision.workspaceId,
            revision: persisted.revision.revision,
            contentHash: persisted.revision.inputs.contentHash,
          });
        }
        return persisted;
      },
      async recordJoinedMcpAudit(audit, result) {
        recordSuccess(audit, result);
      },
    };
  };
  let deploymentCurrent = true;
  // The photos this site's media library already holds. An agent may name
  // one of these in a blog post, place one on a page, and no other picture.
  const mediaLibrary = new Map<string, McpMediaAsset>([
    [
      "asset_open_day",
      {
        assetId: "asset_open_day",
        mediaPath: "/api/media/asset_open_day",
        fileName: "open-day.jpg",
        contentType: "image/jpeg",
        byteLength: 20_480,
        width: 1_600,
        height: 900,
        createdAt: now,
      },
    ],
  ]);
  // Every occurrence this draft's media side holds, and the revision each is
  // at. The content revision store requires the occurrence head to be there
  // already, exactly as the dashboard's own Photos page arranges.
  const occurrenceRevisions = new Map<string, number>();
  const occurrenceReceipts = new Map<string, number>();
  // Every placement that reached the media side, in order. A refusal the
  // draft can know in advance must leave this empty (#446).
  const placements: string[] = [];
  // Every call that reached any media method of the runtime, by name.
  const mediaCalls: string[] = [];
  const uploads: Array<
    Readonly<{ fileName: string; byteLength: number; idempotencyKey: string }>
  > = [];
  const read = createMcpReadApplication({
    site: createSiteApplication({
      siteId: referenceSiteDefinition.site.id,
      publishedSites: createInMemoryPublishedSiteRepository([
        createPublishedSiteBundle(siteDefinition),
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
      async findCurrentConnection(input) {
        return input.connectionId === activePrincipal.connectionId &&
          input.siteId === activePrincipal.siteId
          ? { ...activePrincipal, status: "active" as const }
          : null;
      },
      async recordInvocation(event) {
        auditEvents.push(event);
        audit.push(`${event.operation}:${event.outcome}`);
      },
    },
    cursors: {
      async encode() {
        return "cursor";
      },
      async decode() {
        throw new Error("unused");
      },
    },
    createInvocationId: () => `invocation-${audit.length + 1}`,
    now: () => now,
    ...(pageComponents === undefined ? {} : { pageComponents }),
  });
  const drafts = createMcpDraftApplication({
    base: read,
    ...(pageComponents === undefined ? {} : { pageComponents }),
    runtime: {
      async replayMutation({ principal: replayPrincipal, audit: event }) {
        const key =
          `${replayPrincipal.siteId}:${replayPrincipal.actorId}:` +
          `${event.operation}:${event.idempotencyKey}`;
        // As D1 (d1-mcp-preview-store.ts replayMutation at :236): a success
        // replays with its stored result, a different input under the same
        // key is refused, and a failure replays as before.
        const success = successes.get(key);
        if (success !== undefined) {
          if (success.inputHash !== event.inputHash) {
            throw new McpReadError(
              "IDEMPOTENCY_KEY_REUSED",
              "The idempotency key was already used for different input.",
            );
          }
          replayCounts.set(key, (replayCounts.get(key) ?? 0) + 1);
          audit.push(`${event.operation}:allowed`);
          return {
            state: "succeeded" as const,
            workspaceId: success.workspaceId,
            revision: success.revision,
            contentHash: success.contentHash,
            resultHash: success.resultHash,
            previewId: success.previewId,
          };
        }
        const failure = failures.get(key);
        if (failure === undefined) return null;
        if (failure.inputHash !== event.inputHash) {
          throw new McpReadError(
            "IDEMPOTENCY_KEY_REUSED",
            "The idempotency key was reused.",
          );
        }
        audit.push(`${event.operation}:denied`);
        throw new McpReadError(
          failure.error.code,
          failure.error.message,
          {
            observedAt: failure.observedAt,
            reason: failure.error.reason ?? undefined,
            latestRevision:
              failure.error.latestRevision ?? undefined,
            conflictResource:
              failure.error.conflictResource ?? undefined,
            replayed: true,
            auditRecorded: true,
          },
        );
      },
      async recordMutationFailure({
        principal: failurePrincipal,
        audit: event,
        error,
      }) {
        const key =
          `${failurePrincipal.siteId}:${failurePrincipal.actorId}:` +
          `${event.operation}:${event.idempotencyKey}`;
        failures.set(key, {
          inputHash: event.inputHash,
          observedAt: event.occurredAt,
          error,
        });
        audit.push(`${event.operation}:denied`);
        failureEvents.push(event);
        return {
          error,
          observedAt: event.occurredAt,
          replayed: false,
        };
      },
      async open({ actorId, idempotencyKey }) {
        let workspaceId = workspaceByKey.get(idempotencyKey);
        if (workspaceId === undefined) {
          workspaceId = createContentWorkspaceId(
            `workspace_mcp_${workspaceByKey.size + 1}`,
          );
          workspaceByKey.set(idempotencyKey, workspaceId);
        }
        return (
          workspaces.get(workspaceId) ??
          revisionApplication(workspaceId, actorId)
        );
      },
      async load({ actorId, workspaceId }) {
        let application = workspaces.get(workspaceId);
        if (application === undefined) {
          throw new ContentWorkspaceAccessError();
        }
        // The real runtime loads every draft against the installation it
        // runs in. After a publish, an older draft meets the new base.
        if (workspaceBases.get(workspaceId) !== installed.productionBase) {
          application = revisionApplication(workspaceId, actorId);
        }
        await application.queries.getCurrent();
        expect(actorId).toEqual(createContentActorId("mcp-agent-55"));
        return {
          ...application,
          queries: {
            ...application.queries,
            async isRevisionCurrent(revision) {
              return deploymentCurrent &&
                application.queries.isRevisionCurrent(revision);
            },
          },
        };
      },
      async mediaLibraryHoldsAsset({ assetId }) {
        mediaCalls.push("mediaLibraryHoldsAsset");
        return mediaLibrary.has(assetId);
      },
      async listMediaAssets() {
        mediaCalls.push("listMediaAssets");
        return [...mediaLibrary.values()];
      },
      async uploadMediaAsset({ fileName, source, idempotencyKey }) {
        mediaCalls.push("uploadMediaAsset");
        uploads.push({
          fileName,
          byteLength: source.byteLength,
          idempotencyKey,
        });
        // The real runtime reads the type and the size from the bytes. This
        // stub stands in for that: a picture it cannot read is refused with
        // the same named reason.
        if (source[0] !== 0xff || source[1] !== 0xd8) {
          throw new McpMediaValidationError(
            "media_not_an_image",
            "That file is not a JPEG, PNG or WebP picture.",
          );
        }
        const assetId = `asset_${idempotencyKey.replace(/[^a-z0-9]/gu, "")}`;
        const asset: McpMediaAsset = {
          assetId,
          mediaPath: `/api/media/${assetId}`,
          fileName,
          contentType: "image/jpeg",
          byteLength: source.byteLength,
          width: 1_200,
          height: 800,
          createdAt: now,
        };
        mediaLibrary.set(assetId, asset);
        return asset;
      },
      async placeMediaOccurrence({
        workspaceId,
        occurrenceId,
        assetId,
        idempotencyKey,
      }) {
        placements.push(`${workspaceId}:${occurrenceId}:${idempotencyKey}`);
        mediaCalls.push("placeMediaOccurrence");
        const asset = mediaLibrary.get(assetId);
        if (asset === undefined) {
          throw new McpMediaValidationError(
            "media_asset_not_found",
            "This site holds no photo with that id.",
          );
        }
        // The real media library answers a repeated request from its own
        // receipt, so the same call twice leaves one occurrence revision.
        const key = `${workspaceId}:${occurrenceId}`;
        const receiptKey = `${key}:${idempotencyKey}`;
        const recorded = occurrenceReceipts.get(receiptKey);
        const revision =
          recorded ?? (occurrenceRevisions.get(key) ?? 0) + 1;
        occurrenceRevisions.set(key, revision);
        occurrenceReceipts.set(receiptKey, revision);
        return {
          occurrenceId,
          revision,
          asset: {
            assetId: asset.assetId,
            width: asset.width,
            height: asset.height,
            contentType: "image/jpeg" as const,
          },
        };
      },
      cursors: {
        async encode(binding) {
          return `cursor:${binding.offset}`;
        },
        async decode(cursor) {
          const offset = Number(cursor.replace("cursor:", ""));
          if (!Number.isInteger(offset)) throw new Error("bad cursor");
          return {
            siteId: activePrincipal.siteId,
            actorId: activePrincipal.actorId,
            query: "media:all",
            offset,
          };
        },
      },
      humanReviewUrl(previewId) {
        return `https://foundry.example/dash/review/${previewId}`;
      },
      async replayPreview(input) {
        const key = `${input.principal.connectionId}:${input.idempotencyKey}`;
        const existing = previews.get(key);
        if (existing === undefined) return null;
        if (existing.requestHash !== input.requestHash) {
          throw new McpReadError(
            "IDEMPOTENCY_KEY_REUSED",
            "The idempotency key was reused.",
          );
        }
        return { previewId: existing.previewId, replayed: true };
      },
      async preparePreview(input) {
        previewScopesEvaluated.push([...input.audit.scopesEvaluated]);
        const key = `${input.principal.connectionId}:${input.idempotencyKey}`;
        const existing = previews.get(key);
        if (existing !== undefined) {
          if (existing.requestHash !== input.requestHash) {
            throw new McpReadError(
              "IDEMPOTENCY_KEY_REUSED",
              "The idempotency key was reused.",
            );
          }
          return { previewId: existing.previewId, replayed: true };
        }
        const previewId = `preview-${previews.size + 1}`;
        previews.set(key, { requestHash: input.requestHash, previewId });
        return { previewId, replayed: false };
      },
    },
  });
  return {
    application: Object.assign(read, drafts),
    activePrincipal,
    audit,
    auditEvents,
    failureEvents,
    replayCounts,
    driftDeployment() {
      deploymentCurrent = false;
    },
    /** A publish went live: a new installed site at a new production base. */
    install(next: Readonly<{ siteDefinition: SiteDefinition; productionBase: string }>) {
      installed = { ...next };
    },
    previewScopesEvaluated,
    setActivePrincipal(next: McpConnectionPrincipal) {
      activePrincipal = next;
    },
    mediaLibrary,
    mediaCalls,
    occurrenceReceipts,
    occurrenceRevisions,
    placements,
    uploads,
    workspaces,
  };
}

const context = {
  throwIfExpired() {},
  interruption: () => null,
  run: <Result>(operation: () => Promise<Result>) => operation(),
  finishDurably: <Result>(operation: () => Promise<Result>) => operation(),
};

function resultOf<Result>(value: unknown): Result {
  return (value as { result: Result }).result;
}

describe("MCP canonical draft application", () => {
  it("requires an explicit one-site draft scope and rejects cross-site work", async () => {
    const readOnly = fixture([mcpInitialScope]);
    await expect(
      readOnly.application.openWorkspace(
        readOnly.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-read-only-0001",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });

    const scoped = fixture([mcpInitialScope, mcpContentDraftScope]);
    const foreign = principal(
      [mcpInitialScope, mcpContentDraftScope],
      "site_foreign" as typeof referenceSiteDefinition.site.id,
    );
    await expect(
      scoped.application.openWorkspace(
        foreign,
        {
          expectedRevision: 0,
          idempotencyKey: "open-foreign-site-1",
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_REQUIRED" });

    const contentWorkspace = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await scoped.application.openWorkspace(
        scoped.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-content-scope-1",
        },
        context,
      ),
    );
    await expect(
      scoped.application.patchDesign(
        scoped.activePrincipal,
        {
          workspaceId: contentWorkspace.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "deny-design-scope-1",
          operations: [
            {
              op: "set_token",
              token: "colour.accent",
              value: "clay",
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpDesignDraftScope],
    });
  });

  it("returns canonical workspace state and immutable revision data for recovery", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-resource-recovery-1",
        },
        context,
      ),
    );
    await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-resource-recovery-1",
        operations: [{
          op: "set",
          field: `${referenceSiteDefinition.site.id}.name`,
          value: "Concurrent canonical name",
        }],
      },
      context,
    );

    const workspace = resultOf<{
      manifest: {
        siteId: string;
        schemaVersion: string;
        rendererVersion: string;
        productionBase: string;
      };
      base: {
        revision: number;
        definition: typeof referenceSiteDefinition;
      };
      current: {
        revision: number;
        definition: typeof referenceSiteDefinition;
      };
      state: {
        status: string;
        baseRevision: number;
        currentRevision: number;
        contentHash: string;
      };
    }>(
      await fixtureValue.application.getWorkspace(
        fixtureValue.activePrincipal,
        opened.workspaceId,
        context,
      ),
    );
    expect(workspace).toMatchObject({
      manifest: {
        siteId: referenceSiteDefinition.site.id,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        rendererVersion,
        productionBase,
      },
      base: {
        revision: 0,
        definition: referenceSiteDefinition,
      },
      current: {
        revision: 1,
        definition: {
          site: { name: "Concurrent canonical name" },
        },
      },
      state: {
        status: "draft",
        baseRevision: 0,
        currentRevision: 1,
      },
    });
    const currentRevision = resultOf<{ contentHash: string }>(
      await fixtureValue.application.getWorkspaceRevision(
        fixtureValue.activePrincipal,
        opened.workspaceId,
        1,
        context,
      ),
    );
    expect(workspace.state.contentHash).toBe(currentRevision.contentHash);

    await expect(
      fixtureValue.application.getWorkspaceRevision(
        fixtureValue.activePrincipal,
        opened.workspaceId,
        0,
        context,
      ),
    ).resolves.toMatchObject({
      result: {
        workspaceId: opened.workspaceId,
        revision: 0,
        definition: referenceSiteDefinition,
        rendererVersion,
        productionBase,
        createdAt: now,
        createdBy: expect.any(String),
      },
    });
  });

  it("uses revision CAS and actor-bound idempotency for every draft mutation", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-content-draft-1",
        },
        context,
      ),
    );
    const input = {
      workspaceId: opened.workspaceId,
      expectedRevision: 0,
      idempotencyKey: "patch-content-name-1",
      operations: [
        {
          op: "set" as const,
          field: `${referenceSiteDefinition.site.id}.name`,
          value: "One canonical edit",
        },
      ],
    };
    const first = await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      input,
      context,
    );
    const replay = await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      input,
      context,
    );
    expect(first).toMatchObject({
      result: { revision: 1, replayed: false },
      meta: { replayed: false },
    });
    expect(replay).toMatchObject({
      result: { revision: 1, replayed: true },
      meta: { replayed: true },
    });
    const advanced = resultOf<{ revision: number }>(
      await fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          ...input,
          expectedRevision: 1,
          idempotencyKey: "patch-content-name-2",
          operations: [
            { ...input.operations[0]!, value: "A later canonical edit" },
          ],
        },
        context,
      ),
    );
    expect(advanced.revision).toBe(2);
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        input,
        context,
      ),
    ).resolves.toMatchObject({
      result: { revision: 1, replayed: true },
      meta: { replayed: true },
    });
    await expect(
      fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-content-draft-1",
        },
        context,
      ),
    ).resolves.toMatchObject({
      result: { revision: 0, replayed: true },
      meta: { replayed: true },
    });
    const staleInput = {
      ...input,
      idempotencyKey: "stale-content-name-1",
    };
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        staleInput,
        context,
      ),
    ).rejects.toMatchObject({
      code: "STALE_REVISION",
      latestRevision: 2,
      conflictResource:
        `foundry://workspaces/${opened.workspaceId}/revisions/2`,
      replayed: false,
    });
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        staleInput,
        context,
      ),
    ).rejects.toMatchObject({
      code: "STALE_REVISION",
      latestRevision: 2,
      conflictResource:
        `foundry://workspaces/${opened.workspaceId}/revisions/2`,
      replayed: true,
    });
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          ...input,
          operations: [{ ...input.operations[0]!, value: "Changed intent" }],
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("generates isolated workspace and preview sequences with CAS and actor-bound replay", async () => {
    const generatedCases = ["name", "description"].flatMap((field) =>
      [false, true].map((previewReplayAfterActorDenials, offset) => ({
        field,
        previewReplayAfterActorDenials,
        suffix: `${field}-${offset}`,
      })),
    );
    expect(generatedCases).toHaveLength(4);
    for (const generated of generatedCases) {
      const value = fixture([mcpInitialScope, mcpContentDraftScope]);
      const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
        await value.application.openWorkspace(
          value.activePrincipal,
          {
            expectedRevision: 0,
            idempotencyKey: `generated-open-${generated.suffix}`,
          },
          context,
        ),
      );
      const input = {
        workspaceId: opened.workspaceId,
        expectedRevision: 0,
        idempotencyKey: `generated-patch-${generated.suffix}`,
        operations: [
          {
            op: "set" as const,
            field: `${referenceSiteDefinition.site.id}.${generated.field}`,
            value: `Generated canonical value ${generated.suffix}`,
          },
        ],
      };
      await value.application.patchContent(
        value.activePrincipal,
        input,
        context,
      );
      await expect(
        value.application.patchContent(value.activePrincipal, input, context),
      ).resolves.toMatchObject({
        result: { revision: 1, replayed: true },
        meta: { replayed: true },
      });
      await expect(
        value.application.patchContent(
          value.activePrincipal,
          {
            ...input,
            operations: [{ ...input.operations[0], value: "substituted" }],
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
      await expect(
        value.application.patchContent(
          value.activePrincipal,
          {
            ...input,
            idempotencyKey: `generated-stale-${generated.suffix}`,
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "STALE_REVISION", latestRevision: 1 });

      const preview = {
        workspaceId: opened.workspaceId,
        expectedRevision: 1,
        idempotencyKey: `generated-preview-${generated.suffix}`,
      };
      await value.application.preparePreview(
        value.activePrincipal,
        preview,
        context,
      );
      const assertPreviewReplay = () => expect(
        value.application.preparePreview(
          value.activePrincipal,
          preview,
          context,
        ),
      ).resolves.toMatchObject({
        result: { replayed: true },
        meta: { replayed: true },
      });
      if (!generated.previewReplayAfterActorDenials) {
        await assertPreviewReplay();
      }
      for (const actorId of [
        `agent-substituted-${generated.suffix}`,
        `agent-replay-${generated.suffix}`,
      ]) {
        const substituted = { ...value.activePrincipal, actorId };
        await expect(
          value.application.getWorkspace(
            substituted,
            opened.workspaceId,
            context,
          ),
        ).rejects.toBeInstanceOf(McpReadError);
        await expect(
          value.application.preparePreview(substituted, preview, context),
        ).rejects.toBeInstanceOf(McpReadError);
      }
      if (generated.previewReplayAfterActorDenials) {
        await assertPreviewReplay();
      }
    }
  });

  it("conceals a real foreign-site workspace and preview without changing state", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await value.application.openWorkspace(
        value.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "pairwise-site-workspace-open",
        },
        context,
      ),
    );
    const foreign = principal(
      [mcpInitialScope, mcpContentDraftScope],
      createSiteId("site_pairwise_foreign"),
    );
    value.setActivePrincipal(foreign);
    const beforeRevision = await value.workspaces
      .get(opened.workspaceId)!
      .queries.getCurrent();
    await expect(
      value.application.getWorkspace(foreign, opened.workspaceId, context),
    ).rejects.toMatchObject({ code: "OBJECT_NOT_FOUND" });
    await expect(
      value.application.preparePreview(
        foreign,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "pairwise-site-preview",
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "OBJECT_NOT_FOUND" });
    await expect(
      value.workspaces.get(opened.workspaceId)!.queries.getCurrent(),
    ).resolves.toEqual(beforeRevision);
    expect(value.auditEvents).toEqual([
      expect.objectContaining({
        siteId: foreign.siteId,
        outcome: "denied",
        reason: "OBJECT_NOT_FOUND",
      }),
    ]);
    expect(JSON.stringify(value.auditEvents)).not.toContain(opened.workspaceId);
  });

  it("accepts canonical rich-text data and rejects malformed nodes as validation errors", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-rich-text-draft",
        },
        context,
      ),
    );
    const field = listEditableSiteFields(referenceSiteDefinition).find(
      ({ format, group }) =>
        format === "richText" && group !== "Design",
    )!.path;
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-rich-text-01",
          operations: [{
            op: "set",
            field,
            format: "richText",
            value: createRichTextDocumentFromPlainText("Canonical copy."),
          }],
        },
        context,
      ),
    ).resolves.toMatchObject({
      result: { revision: 1, validation: { valid: true, issues: [] } },
    });
    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 1,
          idempotencyKey: "patch-rich-text-02",
          operations: [{
            op: "set",
            field,
            format: "richText",
            value: {
              version: "1.0.0",
              type: "document",
              children: [{ type: "script" }],
            } as never,
          }],
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("produces the same canonical revision, validation, hash and preview artifact as a human edit", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-parity-draft-1",
        },
        context,
      ),
    );
    const field = `${referenceSiteDefinition.site.id}.description`;
    const mcp = resultOf<{
      revision: number;
      contentHash: string;
      validation: unknown;
      previewArtifact: string;
    }>(
      await fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-parity-text-1",
          operations: [
            { op: "set", field, value: "Shared canonical meaning." },
          ],
        },
        context,
      ),
    );

    const humanActor = createContentActorId("membership-human-55");
    const human = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      workspaceId: createContentWorkspaceId("workspace_human_55"),
      actorId: humanActor,
      rendererVersion,
      productionBase,
      now: () => now,
    });
    await human.commands.create({
      actorId: humanActor,
      workspaceId: human.workspaceId,
      idempotencyKey: "open-human-parity-1",
    });
    const humanRevision = await human.commands.save({
      actorId: humanActor,
      workspaceId: human.workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: field, value: "Shared canonical meaning." }],
      idempotencyKey: "patch-human-parity-1",
    });

    expect({
      revision: mcp.revision,
      contentHash: mcp.contentHash,
      validation: mcp.validation,
      previewArtifact: mcp.previewArtifact,
    }).toEqual({
      revision: humanRevision.revision,
      contentHash: humanRevision.inputs.contentHash,
      validation: { valid: true, issues: [] },
      previewArtifact:
        await createCanonicalPreviewArtifactHash(humanRevision),
    });
  });

  it("limits design writes to registered tokens and variants and never creates approval", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpDesignDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-design-draft-1",
        },
        context,
      ),
    );
    const patched = resultOf<{ revision: number }>(
      await fixtureValue.application.patchDesign(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-design-token-1",
          operations: [
            {
              op: "set_token",
              token: "colour.accent",
              value: "clay",
            },
          ],
        },
        context,
      ),
    );
    const preview = resultOf<{
      approvalStatus: string;
      humanReviewUrl: string;
    }>(
      await fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: patched.revision,
          idempotencyKey: "prepare-design-view-1",
        },
        context,
      ),
    );
    expect(preview).toMatchObject({
      approvalStatus: "pending_human_review",
      humanReviewUrl:
        "https://foundry.example/dash/review/preview-1",
    });
    await fixtureValue.application.patchDesign(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: patched.revision,
        idempotencyKey: "patch-design-token-2",
        operations: [
          {
            op: "set_token",
            token: "colour.accent",
            value: "moss",
          },
        ],
      },
      context,
    );
    fixtureValue.driftDeployment();
    const replay = resultOf<{ previewId: string; replayed: boolean }>(
      await fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: patched.revision,
          idempotencyKey: "prepare-design-view-1",
        },
        context,
      ),
    );
    expect(replay).toMatchObject({
      previewId: "preview-1",
      replayed: true,
    });
    expect(preview).not.toHaveProperty("approvalId");
    await expect(
      fixtureValue.application.patchDesign(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: patched.revision,
          idempotencyKey: "patch-unknown-design-1",
          operations: [
            {
              op: "set_variant",
              componentId: "unknown-component",
              value: "javascript:alert(1)",
            },
          ],
        },
        context,
      ),
    ).rejects.toBeInstanceOf(McpReadError);
  });

  it("requires every draft scope represented by a mixed preview", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
      mcpDesignDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-mixed-preview-1",
        },
        context,
      ),
    );
    await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 0,
        idempotencyKey: "mixed-preview-content-1",
        operations: [{
          op: "set",
          field: `${referenceSiteDefinition.site.id}.description`,
          value: "Mixed preview content.",
        }],
      },
      context,
    );
    await fixtureValue.application.patchDesign(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 1,
        idempotencyKey: "mixed-preview-design-1",
        operations: [{
          op: "set_token",
          token: "colour.accent",
          value: "clay",
        }],
      },
      context,
    );
    const narrowPrincipal = principal([
      mcpInitialScope,
      mcpDesignDraftScope,
    ]);
    await expect(
      fixtureValue.application.getWorkspace(
        narrowPrincipal,
        opened.workspaceId,
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [
        mcpContentDraftScope,
        mcpDesignDraftScope,
      ],
    });
    await expect(
      fixtureValue.application.getWorkspaceRevision(
        narrowPrincipal,
        opened.workspaceId,
        2,
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [
        mcpContentDraftScope,
        mcpDesignDraftScope,
      ],
    });
    await expect(
      fixtureValue.application.getWorkspace(
        fixtureValue.activePrincipal,
        opened.workspaceId,
        context,
      ),
    ).resolves.toMatchObject({
      result: { state: { currentRevision: 2 } },
    });
    await expect(
      fixtureValue.application.getWorkspaceRevision(
        fixtureValue.activePrincipal,
        opened.workspaceId,
        2,
        context,
      ),
    ).resolves.toMatchObject({
      result: { revision: 2 },
    });
    for (const operation of [
      "foundry.workspace.get",
      "foundry.workspace.revision.get",
    ]) {
      expect(fixtureValue.auditEvents).toContainEqual(
        expect.objectContaining({
          operation,
          outcome: "allowed",
          scopesEvaluated: [
            mcpContentDraftScope,
            mcpDesignDraftScope,
          ],
        }),
      );
    }

    await expect(
      fixtureValue.application.preparePreview(
        narrowPrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 2,
          idempotencyKey: "mixed-preview-prepare-1",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [
        mcpContentDraftScope,
        mcpDesignDraftScope,
      ],
    });
    // The denial is recorded through the joined mutation recorder, not the
    // read-audit list, and it still carries the exact scopes evaluated.
    expect(fixtureValue.auditEvents).not.toContainEqual(
      expect.objectContaining({
        operation: "foundry.preview.prepare",
      }),
    );
    expect(fixtureValue.failureEvents).toContainEqual(
      expect.objectContaining({
        operation: "foundry.preview.prepare",
        outcome: "denied",
        reason: "INSUFFICIENT_SCOPE",
        scopesEvaluated: [
          mcpContentDraftScope,
          mcpDesignDraftScope,
        ],
      }),
    );
    await expect(
      fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 2,
          idempotencyKey: "mixed-preview-prepare-2",
        },
        context,
      ),
    ).resolves.toMatchObject({
      result: {
        revision: 2,
        approvalStatus: "pending_human_review",
      },
    });
    expect(fixtureValue.previewScopesEvaluated).toContainEqual([
      mcpContentDraftScope,
      mcpDesignDraftScope,
    ]);
  });

  it("rejects and replays preview preparation after deployment drift", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
    ]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        {
          expectedRevision: 0,
          idempotencyKey: "open-preview-drift-1",
        },
        context,
      ),
    );
    await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-preview-drift-1",
        operations: [{
          op: "set",
          field: `${referenceSiteDefinition.site.id}.description`,
          value: "Preview created before deployment drift.",
        }],
      },
      context,
    );
    fixtureValue.driftDeployment();
    const input = {
      workspaceId: opened.workspaceId,
      expectedRevision: 1,
      idempotencyKey: "prepare-preview-drift-1",
    };

    await expect(
      fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        input,
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      replayed: false,
    });
    await expect(
      fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        input,
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      replayed: true,
    });
  });
});

describe("MCP page tools", () => {
  async function openedDraft(scopes: ReadonlyArray<string>, key: string) {
    const fixtureValue = fixture(scopes);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    );
    return { fixtureValue, workspaceId: opened.workspaceId };
  }

  function definitionOf(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
  ) {
    return fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent()
      .then(({ definition }) => definition);
  }

  it("adds, edits, copies and removes a page inside one draft", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-journey-1",
    );
    const principalValue = fixtureValue.activePrincipal;

    const created = resultOf<{ pageId: string; revision: number }>(
      await fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-create-journey-1",
          title: "About us",
          slug: "about-us",
          startingLayout: "introduction",
        },
        context,
      ),
    );
    expect(created.revision).toBe(1);
    expect(isMintedPageId(created.pageId)).toBe(true);
    const afterCreate = await definitionOf(fixtureValue, workspaceId);
    expect(findPageById(afterCreate, created.pageId)).toMatchObject({
      title: "About us",
      slug: "about-us",
    });

    // The new page's own fields are editable in the same draft, even though
    // the installed definition never held them.
    const patched = resultOf<{ revision: number }>(
      await fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "page-journey-patch-1",
          operations: [
            {
              op: "set",
              field: `${created.pageId}.seo.description`,
              value: "What this studio does and why.",
            },
          ],
        },
        context,
      ),
    );
    expect(patched.revision).toBe(2);
    expect(
      findPageById(
        await definitionOf(fixtureValue, workspaceId),
        created.pageId,
      )?.seo.description,
    ).toBe("What this studio does and why.");

    const renamed = resultOf<{ pageId: string }>(
      await fixtureValue.application.renamePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 2,
          idempotencyKey: "page-rename-journey-1",
          pageId: created.pageId,
          title: "Our approach",
          slug: "our-approach",
        },
        context,
      ),
    );
    expect(renamed.pageId).toBe(created.pageId);
    expect(
      findPageById(
        await definitionOf(fixtureValue, workspaceId),
        created.pageId,
      ),
    ).toMatchObject({ title: "Our approach", slug: "our-approach" });

    const copied = resultOf<{ pageId: string }>(
      await fixtureValue.application.duplicatePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 3,
          idempotencyKey: "page-duplicate-journey-1",
          pageId: created.pageId,
          title: "Our approach in detail",
          slug: "our-approach-in-detail",
        },
        context,
      ),
    );
    expect(copied.pageId).not.toBe(created.pageId);
    const afterCopy = await definitionOf(fixtureValue, workspaceId);
    expect(afterCopy.pages.map(({ slug }) => slug)).toEqual([
      "",
      "our-approach",
      "our-approach-in-detail",
    ]);
    // No two pages share a section id, so no two pages share a field path.
    const sectionIds = afterCopy.pages.flatMap(({ sections }) =>
      sections.map(({ id }) => id),
    );
    expect(new Set(sectionIds).size).toBe(sectionIds.length);

    const deleted = resultOf<{ pageId: string; revision: number }>(
      await fixtureValue.application.deletePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 4,
          idempotencyKey: "page-delete-journey-1",
          pageId: copied.pageId,
        },
        context,
      ),
    );
    expect(deleted).toMatchObject({ pageId: copied.pageId, revision: 5 });
    expect(
      findPageById(
        await definitionOf(fixtureValue, workspaceId),
        copied.pageId,
      ),
    ).toBeUndefined();
  });

  it("names the field a content edit was refused for", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-field-refusal-1",
    );
    const principalValue = fixtureValue.activePrincipal;
    const missing = "page_0123456789abcdef0123.seo.description";

    await expect(
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-missing-field-1",
          operations: [{ op: "set", field: missing, value: "Words." }],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "content_field_not_editable",
      message: `This draft has no field at ${missing}.`,
    });

    // A design setting is in the draft, so the refusal says which tool
    // changes it rather than claiming the field does not exist.
    await expect(
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-design-field-1",
          operations: [
            { op: "set", field: "design.colour.accent", value: "moss" },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "design_field_not_content",
      message:
        "The field design.colour.accent is a design setting, not content. Use foundry.design.patch for a design change.",
    });

    await expect(
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-wrong-format-1",
          operations: [
            {
              op: "set",
              field: `${referenceSiteDefinition.site.id}.name`,
              value: createRichTextDocumentFromPlainText("Words."),
              format: "richText",
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "content_field_format_mismatch",
    });
  });

  it("carries a page the whole way on the content draft scope alone", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-scope-journey-1",
    );
    const principalValue = fixtureValue.activePrincipal;

    // A starting point places sections, and a section carries a design
    // variant field. Those fields are new, not changed, so adding a page
    // stays a content change and the agent can still preview its own work.
    const created = resultOf<{ pageId: string }>(
      await fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-create-scope-journey-1",
          title: "What we offer",
          slug: "what-we-offer",
          startingLayout: "what_you_offer",
        },
        context,
      ),
    );
    await expect(
      fixtureValue.application.getWorkspace(
        principalValue,
        workspaceId,
        context,
      ),
    ).resolves.toBeDefined();
    const prepared = resultOf<{ previewId: string }>(
      await fixtureValue.application.preparePreview(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "page-preview-scope-journey-1",
        },
        context,
      ),
    );
    expect(prepared.previewId).toEqual(expect.any(String));
    expect(
      fixtureValue.previewScopesEvaluated.at(-1),
    ).toEqual([mcpContentDraftScope]);

    // Removing a page changes no field and removes many, so it is a content
    // change too rather than a revision that looks unchanged.
    await fixtureValue.application.deletePage(
      principalValue,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "page-delete-scope-journey-1",
        pageId: created.pageId,
      },
      context,
    );
    await fixtureValue.application.preparePreview(
      principalValue,
      {
        workspaceId,
        expectedRevision: 2,
        idempotencyKey: "page-preview-scope-journey-2",
      },
      context,
    );
    expect(
      fixtureValue.previewScopesEvaluated.at(-1),
    ).toEqual([mcpContentDraftScope]);
  });

  it("refuses a page operation with a named reason an agent can act on", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-refusal-1",
    );
    const principalValue = fixtureValue.activePrincipal;
    const home = homePage(referenceSiteDefinition);

    await expect(
      fixtureValue.application.deletePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-delete-home-1",
          pageId: home.id,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_is_home",
      message:
        "The home page cannot be deleted. Every site needs a home page.",
    });

    // Sending that same refused request again says the same thing, because
    // the reason is recorded with the code and the message.
    await expect(
      fixtureValue.application.deletePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-delete-home-1",
          pageId: home.id,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_is_home",
      replayed: true,
    });

    await expect(
      fixtureValue.application.deletePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-delete-missing-1",
          pageId: mintedPageId("2".repeat(20)),
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_not_found",
    });

    await expect(
      fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-create-reserved-1",
          title: "Blog",
          slug: "blog",
          startingLayout: "blank",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_slug_refused",
      message: "The site already uses /blog for something else. Choose another web address.",
    });

    // A rename is two ordinary field edits, so the field's own check refuses
    // it and the tool reports the field sentences under one named reason.
    await expect(
      fixtureValue.application.renamePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-rename-home-address-1",
          pageId: home.id,
          title: "Welcome",
          slug: "welcome",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_fields_refused",
      message:
        "The home page always sits at the top of the site, so its web address cannot change.",
    });
  });

  it("mints one page for a repeated create and refuses a stale base revision", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-replay-1",
    );
    const principalValue = fixtureValue.activePrincipal;
    const input = {
      workspaceId,
      expectedRevision: 0,
      idempotencyKey: "page-create-replay-1",
      title: "Contact",
      slug: "contact-us",
      startingLayout: "blank",
    };

    const first = resultOf<{ pageId: string; replayed: boolean }>(
      await fixtureValue.application.createPage(
        principalValue,
        input,
        context,
      ),
    );
    const second = resultOf<{
      pageId: string;
      replayed: boolean;
      revision: number;
    }>(await fixtureValue.application.createPage(
      principalValue,
      input,
      context,
    ));
    expect(second).toMatchObject({
      pageId: first.pageId,
      replayed: true,
      revision: 1,
    });
    const definition = await definitionOf(fixtureValue, workspaceId);
    expect(definition.pages).toHaveLength(2);

    await expect(
      fixtureValue.application.createPage(
        principalValue,
        {
          ...input,
          idempotencyKey: "page-create-stale-1",
          slug: "contact-team",
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "STALE_REVISION", latestRevision: 1 });
  });

  it("needs the content draft scope for every page operation", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpDesignDraftScope],
      "open-page-scope-1",
    );
    await expect(
      fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-create-unscoped-1",
          title: "Ideas",
          slug: "ideas",
          startingLayout: "blank",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
  });

  it("adds nothing of its own to the page operation the dashboard calls", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      [mcpInitialScope, mcpContentDraftScope],
      "open-page-parity-1",
    );
    const idempotencyKey = "page-create-parity-1";
    const mcp = resultOf<{
      pageId: string;
      revision: number;
      contentHash: string;
      validation: unknown;
      previewArtifact: string;
    }>(
      await fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey,
          title: "What we offer",
          slug: "what-we-offer",
          startingLayout: "what_you_offer",
        },
        context,
      ),
    );

    // `savePageMutation` in app/api/foundry-cms/revisions/route.ts is all the
    // dashboard does for a create: it calls `commands.createPage` with the
    // owner's actor and the body's title, address and starting point. The
    // same call is made here, so what is being compared is whether the MCP
    // tool adds anything of its own to that operation. It must not.
    const humanActor = createContentActorId("membership-human-55");
    const human = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId: humanActor,
      rendererVersion,
      productionBase,
      now: () => now,
    });
    await human.commands.create({
      actorId: humanActor,
      workspaceId,
      idempotencyKey: "open-human-page-parity-1",
    });
    const humanResult = await human.commands.createPage({
      actorId: humanActor,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      idempotencyKey: `mcp-${await sha256CanonicalJson({
        operation: "foundry.page.create",
        idempotencyKey,
      })}`,
      title: "What we offer",
      slug: "what-we-offer",
      startingLayout: "what_you_offer",
    });

    expect({
      pageId: mcp.pageId,
      revision: mcp.revision,
      contentHash: mcp.contentHash,
      validation: mcp.validation,
      previewArtifact: mcp.previewArtifact,
    }).toEqual({
      pageId: humanResult.pageId,
      revision: humanResult.revision.revision,
      contentHash: humanResult.revision.inputs.contentHash,
      validation: { valid: true, issues: [] },
      previewArtifact: await createCanonicalPreviewArtifactHash(
        humanResult.revision,
      ),
    });
    expect(
      findPageById(
        await definitionOf(fixtureValue, workspaceId),
        mcp.pageId,
      ),
    ).toEqual(
      findPageById(
        (await human.queries.getCurrent()).definition,
        humanResult.pageId,
      ),
    );

    // A real owner would not be holding the agent's idempotency key, so their
    // page gets a different id. Everything else about it is still the same
    // page, down to each section's own id built from that page id.
    const ownKeyResult = await human.commands.createPage({
      actorId: humanActor,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 1,
      idempotencyKey: "human-own-page-parity-key-1",
      title: "What we offer",
      slug: "what-we-offer-again",
      startingLayout: "what_you_offer",
    });
    const withOwnKey = findPageById(
      (await human.queries.getCurrent()).definition,
      ownKeyResult.pageId,
    )!;
    const fromAgent = findPageById(
      await definitionOf(fixtureValue, workspaceId),
      mcp.pageId,
    )!;
    expect(ownKeyResult.pageId).not.toBe(mcp.pageId);
    expect(
      JSON.parse(
        JSON.stringify({ ...withOwnKey, id: "", slug: "" }).replaceAll(
          ownKeyResult.pageId,
          "",
        ),
      ),
    ).toEqual(
      JSON.parse(
        JSON.stringify({ ...fromAgent, id: "", slug: "" }).replaceAll(
          mcp.pageId,
          "",
        ),
      ),
    );
  });
});

describe("MCP page restructure tool", () => {
  async function openedDraft(scopes: ReadonlyArray<string>, key: string) {
    const fixtureValue = fixture(scopes);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    );
    return { fixtureValue, workspaceId: opened.workspaceId };
  }

  /** A draft with one page of the agent's own, at revision 1. */
  async function draftWithPage(scopes: ReadonlyArray<string>, key: string) {
    const { fixtureValue, workspaceId } = await openedDraft(scopes, key);
    const created = resultOf<{ pageId: string }>(
      await fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: `${key}-create`,
          title: "What we offer",
          slug: "what-we-offer",
          startingLayout: "what_you_offer",
        },
        context,
      ),
    );
    return { fixtureValue, workspaceId, pageId: created.pageId };
  }

  async function sectionsOf(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
    pageId: string,
  ) {
    const { definition } = await fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent();
    return findPageById(definition, pageId)!.sections;
  }

  it("changes the sections of a page the agent made inside the draft", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-1",
    );
    const result = resultOf<{
      pageId: string;
      revision: number;
      replayed: boolean;
      previewArtifact: string;
    }>(
      await fixtureValue.application.restructurePage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "restructure-1",
          pageId,
          operations: [
            { op: "add", sectionType: "proof", position: 1 },
            { op: "remove", sectionId: `${pageId}_services` },
          ],
        },
        context,
      ),
    );
    expect(result.pageId).toBe(pageId);
    expect(result.revision).toBe(2);
    expect(result.replayed).toBe(false);
    expect(result.previewArtifact).toMatch(/^[0-9a-f]{64}$/u);
    expect(
      (await sectionsOf(fixtureValue, workspaceId, pageId)).map(
        ({ type }) => type,
      ),
    ).toEqual(["hero", "proof", "callToAction"]);
  });

  it("adds a contact form block the way a connected agent does", async () => {
    // A contact form is a foundation component, so an agent can place one on
    // any installation. See issue #235 and ADR-0044.
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-contact-form",
    );
    const result = resultOf<{ revision: number }>(
      await fixtureValue.application.restructurePage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "restructure-contact-form",
          pageId,
          operations: [{ op: "add", sectionType: "contactForm", position: 1 }],
        },
        context,
      ),
    );
    expect(result.revision).toBe(2);
    const sections = await sectionsOf(fixtureValue, workspaceId, pageId);
    expect(sections[1]).toMatchObject({
      type: "registered",
      component: "contactForm",
      props: {
        formId: "contact",
        title: "Send a message",
        actionLabel: "Send message",
      },
    });
  });

  it("repeats the same answer when the same request is sent twice", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-replay",
    );
    const input = {
      workspaceId,
      expectedRevision: 1,
      idempotencyKey: "restructure-replay-1",
      pageId,
      operations: [
        { op: "duplicate" as const, sectionId: `${pageId}_services` },
      ],
    };
    const first = resultOf<{ revision: number }>(
      await fixtureValue.application.restructurePage(
        fixtureValue.activePrincipal,
        input,
        context,
      ),
    );
    const second = resultOf<{ revision: number; replayed: boolean }>(
      await fixtureValue.application.restructurePage(
        fixtureValue.activePrincipal,
        input,
        context,
      ),
    );
    expect(second.replayed).toBe(true);
    expect(second.revision).toBe(first.revision);
    expect(
      await sectionsOf(fixtureValue, workspaceId, pageId),
    ).toHaveLength(4);
  });

  it("needs the content draft scope, and the design scope only to choose a section style", async () => {
    const withContent = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-scope-1",
    );
    await expect(
      withContent.fixtureValue.application.restructurePage(
        withContent.fixtureValue.activePrincipal,
        {
          workspaceId: withContent.workspaceId,
          expectedRevision: 1,
          idempotencyKey: "restructure-scope-variant-1",
          pageId: withContent.pageId,
          operations: [
            {
              op: "set_variant",
              sectionId: `${withContent.pageId}_hero`,
              variant: "focused",
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope, mcpDesignDraftScope],
    });

    const designOnly = await openedDraft(
      [mcpInitialScope, mcpDesignDraftScope],
      "open-restructure-scope-2",
    );
    await expect(
      designOnly.fixtureValue.application.restructurePage(
        designOnly.fixtureValue.activePrincipal,
        {
          workspaceId: designOnly.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "restructure-scope-structure-1",
          pageId: "page_0123456789abcdef0123",
          operations: [{ op: "add", sectionType: "proof", position: 0 }],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
  });

  it("styles a section on a page made inside the draft when both scopes are held", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope, mcpDesignDraftScope],
      "open-restructure-arrange",
    );
    await fixtureValue.application.restructurePage(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "restructure-arrange-1",
        pageId,
        operations: [
          { op: "set_variant", sectionId: `${pageId}_hero`, variant: "focused" },
          { op: "add", sectionType: "proof", position: 3, variant: "panel" },
        ],
      },
      context,
    );
    const sections = await sectionsOf(fixtureValue, workspaceId, pageId);
    expect(sections[0]!.type === "hero" && sections[0]!.variant).toBe(
      "focused",
    );
    expect(sections[3]!.type === "proof" && sections[3]!.variant).toBe(
      "panel",
    );
  });

  it("prepares a preview of the page it restructured, on the content scope alone", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-preview",
    );
    await fixtureValue.application.restructurePage(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "restructure-preview-1",
        pageId,
        operations: [{ op: "add", sectionType: "proof", position: 1 }],
      },
      context,
    );
    const prepared = resultOf<{
      previewId: string;
      humanReviewUrl: string;
      approvalStatus: string;
    }>(
      await fixtureValue.application.preparePreview(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 2,
          idempotencyKey: "restructure-preview-prepare-1",
        },
        context,
      ),
    );
    expect(prepared.previewId).toEqual(expect.any(String));
    // Preparing a preview never approves it; a person still has to.
    expect(prepared.approvalStatus).toBe("pending_human_review");
    expect(
      fixtureValue.previewScopesEvaluated.at(-1),
    ).toEqual([mcpContentDraftScope]);
  });

  it("copies a section with the style it already carries, on the content scope alone", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope, mcpDesignDraftScope],
      "open-restructure-copy-style",
    );
    await fixtureValue.application.restructurePage(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "restructure-copy-style-1",
        pageId,
        operations: [
          { op: "set_variant", sectionId: `${pageId}_hero`, variant: "focused" },
        ],
      },
      context,
    );
    // The agent names no style here, so the copy needs the content scope only,
    // the same as copying a whole page does. See ADR-0035.
    expect(
      mcpRestructureScopes([{ op: "duplicate", sectionId: `${pageId}_hero` }]),
    ).toEqual([mcpContentDraftScope]);
    await fixtureValue.application.restructurePage(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision: 2,
        idempotencyKey: "restructure-copy-style-2",
        pageId,
        operations: [{ op: "duplicate", sectionId: `${pageId}_hero` }],
      },
      context,
    );
    const sections = await sectionsOf(fixtureValue, workspaceId, pageId);
    expect(sections[1]!.type === "hero" && sections[1]!.variant).toBe(
      "focused",
    );
  });

  it("refuses a restructure with a named reason an agent can act on", async () => {
    const { fixtureValue, workspaceId, pageId } = await draftWithPage(
      [mcpInitialScope, mcpContentDraftScope],
      "open-restructure-refusal",
    );
    const principalValue = fixtureValue.activePrincipal;
    const restructure = (
      idempotencyKey: string,
      operations: ReadonlyArray<unknown>,
      page: string = pageId,
    ) =>
      fixtureValue.application.restructurePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey,
          pageId: page,
          operations: operations as never,
        },
        context,
      );

    await expect(
      restructure(
        "restructure-refusal-missing-page",
        [{ op: "add", sectionType: "proof", position: 0 }],
        mintedPageId("3".repeat(20)),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_not_found",
    });

    await expect(
      restructure("restructure-refusal-missing-section", [
        { op: "remove", sectionId: "not_a_section" },
      ]),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_section_not_found",
      message: "That section is not on this page.",
    });

    // Sending that same refused request again says the same thing.
    await expect(
      restructure("restructure-refusal-missing-section", [
        { op: "remove", sectionId: "not_a_section" },
      ]),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_section_not_found",
      replayed: true,
    });

    // The page holds 3 sections, and 10 more make 13.
    await expect(
      restructure(
        "restructure-refusal-too-many",
        Array.from({ length: 10 }, () => ({ op: "add", sectionType: "proof", position: 0 })),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_sections_refused",
      message: expect.stringContaining("Use at most 12 components."),
    });

    // A page may have no sections (#554), so the agent may remove them all.
    // This case is last, because it makes a new revision.
    await restructure("restructure-empty-page", [
      { op: "remove", sectionId: `${pageId}_hero` },
      { op: "remove", sectionId: `${pageId}_services` },
      { op: "remove", sectionId: `${pageId}_call_to_action` },
    ]);
    expect(await sectionsOf(fixtureValue, workspaceId, pageId), "the sections after the agent removed them all").toEqual([]);
  });
});

describe("MCP design tool on a draft-made page", () => {
  it("styles a section the installed site never held, and names why it refuses", async () => {
    const fixtureValue = fixture([
      mcpInitialScope,
      mcpContentDraftScope,
      mcpDesignDraftScope,
    ]);
    const principalValue = fixtureValue.activePrincipal;
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-design-draft-page-1" },
        context,
      ),
    );
    const created = resultOf<{ pageId: string }>(
      await fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "design-draft-page-create-1",
          title: "What we offer",
          slug: "what-we-offer",
          startingLayout: "what_you_offer",
        },
        context,
      ),
    );
    // The section is on a page the installed site has never held, so an
    // enumeration built from the installed site could not have named it.
    await fixtureValue.application.patchDesign(
      principalValue,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 1,
        idempotencyKey: "design-draft-page-variant-1",
        operations: [
          {
            op: "set_variant",
            componentId: `${created.pageId}.${created.pageId}_hero`,
            value: "focused",
          },
        ],
      },
      context,
    );
    const { definition } = await fixtureValue.workspaces
      .get(opened.workspaceId)!
      .queries.getCurrent();
    const hero = findPageById(definition, created.pageId)!.sections[0]!;
    expect(hero.type === "hero" && hero.variant).toBe("focused");

    await expect(
      fixtureValue.application.patchDesign(
        principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 2,
          idempotencyKey: "design-draft-page-variant-2",
          operations: [
            {
              op: "set_variant",
              componentId: "no_such_section",
              value: "focused",
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "design_setting_not_found",
    });

    await expect(
      fixtureValue.application.patchDesign(
        principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 2,
          idempotencyKey: "design-draft-page-variant-3",
          operations: [
            {
              op: "set_variant",
              componentId: `${created.pageId}.${created.pageId}_hero`,
              value: "cards",
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "design_value_not_registered",
    });
  });
});

describe("MCP blog draft tools", () => {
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

  async function openedDraft(key: string) {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    );
    return { fixtureValue, workspaceId: opened.workspaceId };
  }

  function definitionOf(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
  ) {
    return fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent()
      .then(({ definition }) => definition);
  }

  it("writes a post, mints its id, and rewrites it in the same draft", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-1-00000000");
    const principalValue = fixtureValue.activePrincipal;

    const created = resultOf<{ postId: string; revision: number }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-1-000000",
          post,
        },
        context,
      ),
    );
    expect(created.revision).toBe(1);
    // The agent never chose this id. The tool minted it as a version 4
    // UUID, which is the only shape the blog accepts.
    expect(created.postId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    const afterCreate = await definitionOf(fixtureValue, workspaceId);
    expect(
      afterCreate.blog.posts.find(({ id }) => id === created.postId),
    ).toMatchObject({
      slug: "spring-open-day",
      title: "Spring open day",
      targetVisibility: "public",
      revision: 1,
    });

    const updated = resultOf<{ postId: string; revision: number }>(
      await fixtureValue.application.updateBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "blog-update-1-000000",
          postId: created.postId,
          post: { ...post, title: "Spring open day, rescheduled" },
        },
        context,
      ),
    );
    expect(updated.postId).toBe(created.postId);
    expect(updated.revision).toBe(2);
    expect(
      (await definitionOf(fixtureValue, workspaceId)).blog.posts.find(
        ({ id }) => id === created.postId,
      )?.title,
    ).toBe("Spring open day, rescheduled");
  });

  it("refuses a picture the site does not hold, and names why", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-2-00000000");
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-outside-picture",
          post: {
            ...post,
            mainImage: {
              url: "https://pictures.example/hero.jpg",
              alt: "Somewhere else",
            },
          },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "blog_media_not_in_library",
    });
  });

  it("refuses a media path for a photo the library does not hold", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-8-0000");
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-unknown-photo",
          post: {
            ...post,
            mainImage: {
              url: "/api/media/asset_never_uploaded",
              alt: "Not there",
            },
          },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "blog_media_not_in_library",
    });
  });

  it("refuses a picture in the body that the library does not hold", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-9-0000");
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-body-photo",
          post: {
            ...post,
            body: {
              ...post.body,
              children: [
                ...post.body.children,
                {
                  type: "image" as const,
                  src: "/api/media/asset_never_uploaded",
                  alt: "Not there",
                },
              ],
            },
          },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "blog_media_not_in_library",
    });
  });

  it("accepts a photo the media library already holds", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-3-00000000");
    const created = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-own-picture",
          post: {
            ...post,
            mainImage: {
              url: "/api/media/asset_open_day",
              alt: "The workshop",
            },
          },
        },
        context,
      ),
    );
    expect(
      (await definitionOf(fixtureValue, workspaceId)).blog.posts.find(
        ({ id }) => id === created.postId,
      )?.mainImage,
    ).toEqual({ url: "/api/media/asset_open_day", alt: "The workshop" });
  });

  it("refuses a second post on a web address the draft already uses", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-4-00000000");
    await fixtureValue.application.createBlogPost(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "blog-create-first",
        post,
      },
      context,
    );
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "blog-create-same-address",
          post: { ...post, title: "A different post" },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "slug_already_exists",
    });
  });

  it("refuses a post with no visible text in its body, on create and on update (#521)", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-521-000000");
    const blankBody = {
      ...post.body,
      children: [{ type: "paragraph", children: [] }],
    } as unknown as typeof post.body;
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-blank-body-521",
          post: { ...post, body: blankBody },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "post_body_blank",
      message: "Enter at least one visible character in the post body.",
    });
    const created = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-body-521",
          post,
        },
        context,
      ),
    );
    await expect(
      fixtureValue.application.updateBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "blog-update-blank-body-521",
          postId: created.postId,
          post: { ...post, body: blankBody },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "post_body_blank",
    });
    expect(
      (await definitionOf(fixtureValue, workspaceId)).blog.posts.find(
        ({ id }) => id === created.postId,
      )?.body,
    ).toEqual(post.body);
  });

  it("refuses a post write without the content draft permission", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpDesignDraftScope]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-blog-5-00000000" },
        context,
      ),
    );
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-create-no-scope",
          post,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
  });

  it("answers a repeated write from its receipt instead of writing again", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-6-00000000");
    const request = {
      workspaceId,
      expectedRevision: 0,
      idempotencyKey: "blog-create-replay",
      post,
    } as const;
    const first = resultOf<{ postId: string; revision: number }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    );
    const second = resultOf<{
      postId: string;
      revision: number;
      replayed: boolean;
    }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    );
    expect(second.replayed).toBe(true);
    expect(second.postId).toBe(first.postId);
    expect(second.revision).toBe(first.revision);
    expect(
      (await definitionOf(fixtureValue, workspaceId)).blog.posts.filter(
        ({ id }) => id === first.postId,
      ),
    ).toHaveLength(1);
  });

  it("refuses an update to a post the draft does not hold", async () => {
    const { fixtureValue, workspaceId } = await openedDraft("open-blog-7-00000000");
    await expect(
      fixtureValue.application.updateBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-update-missing",
          postId: "00000000-0000-4000-8000-00000000abcd",
          post,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "post_not_found",
    });
  });
});

describe("MCP page and blog acceptance journey", () => {
  it("restructures a page, writes a full post, and prepares a preview in one draft", async () => {
    // The acceptance criterion of issue #171: one agent, one draft, a page
    // whose sections it changed and a post it wrote from nothing, handed to a
    // person as a canonical preview.
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    const principalValue = value.activePrincipal;
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await value.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-blog-journey-1" },
        context,
      ),
    );
    const workspaceId = opened.workspaceId;

    const page = resultOf<{ pageId: string; revision: number }>(
      await value.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "journey-page-create-1",
          title: "News",
          slug: "news",
          startingLayout: "introduction",
        },
        context,
      ),
    );
    const restructured = resultOf<{ revision: number }>(
      await value.application.restructurePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: page.revision,
          idempotencyKey: "journey-page-restructure-1",
          pageId: page.pageId,
          operations: [{ op: "add", sectionType: "proof", position: 1 }],
        },
        context,
      ),
    );

    const created = resultOf<{ postId: string; revision: number }>(
      await value.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: restructured.revision,
          idempotencyKey: "journey-blog-create-1",
          post: {
            slug: "open-day",
            title: "Open day",
            excerpt: "What to expect.",
            seo: {
              title: "Open day",
              description: "What to expect.",
              keywords: ["events"],
              shareImage: null,
            },
            mainImage: {
              url: "/api/media/asset_open_day",
              alt: "The workshop",
            },
            body: createRichTextDocumentFromPlainText("Doors open at ten."),
          },
        },
        context,
      ),
    );

    const { definition } = await value.workspaces
      .get(workspaceId)!
      .queries.getCurrent();
    expect(findPageById(definition, page.pageId)!.sections).toHaveLength(3);
    expect(
      definition.blog.posts.find(({ id }) => id === created.postId)?.title,
    ).toBe("Open day");

    const preview = resultOf<{ previewId: string; humanReviewUrl: string }>(
      await value.application.preparePreview(
        principalValue,
        {
          workspaceId,
          expectedRevision: created.revision,
          idempotencyKey: "journey-preview-1",
        },
        context,
      ),
    );
    expect(preview.previewId).toBeTruthy();
    // The preview is where the agent stops. Nothing here approves it.
    expect(preview.humanReviewUrl).toContain(preview.previewId);
  });
});

describe("MCP photo tools", () => {
  // Two bytes of a JPEG header, then filler. The real runtime reads the type
  // from the bytes; the fixture's stub reads the same two bytes.
  function jpegBase64(byteLength: number) {
    const bytes = new Uint8Array(byteLength);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    return base64Of(bytes);
  }

  function base64Of(bytes: Uint8Array) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  async function openedDraft(key: string) {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    );
    return { fixtureValue, workspaceId: opened.workspaceId };
  }

  it("lists this site's photos a page at a time and names no person", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    // A second photo, so there is a page boundary to cross.
    value.mediaLibrary.set("asset_workshop", {
      assetId: "asset_workshop",
      mediaPath: "/api/media/asset_workshop",
      fileName: "workshop.png",
      contentType: "image/png",
      byteLength: 40_960,
      width: 800,
      height: 600,
      createdAt: "2026-07-29T20:00:00.000Z",
    });

    const firstPage = resultOf<{
      items: ReadonlyArray<Record<string, unknown>>;
      nextCursor: string | null;
    }>(
      await value.application.listMedia(
        value.activePrincipal,
        { limit: 1, cursor: null },
        context,
      ),
    );
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.items[0]).toEqual({
      assetId: "asset_open_day",
      mediaPath: "/api/media/asset_open_day",
      fileName: "open-day.jpg",
      contentType: "image/jpeg",
      byteLength: 20_480,
      width: 1_600,
      height: 900,
      createdAt: "2026-07-29T20:00:00.000Z",
    });
    expect(firstPage.nextCursor).not.toBeNull();

    const secondPage = resultOf<{
      items: ReadonlyArray<{ assetId: string }>;
      nextCursor: string | null;
    }>(
      await value.application.listMedia(
        value.activePrincipal,
        { limit: 1, cursor: firstPage.nextCursor },
        context,
      ),
    );
    expect(secondPage.items.map(({ assetId }) => assetId)).toEqual([
      "asset_workshop",
    ]);
    expect(secondPage.nextCursor).toBeNull();
  });

  it("refuses a page size outside the bound and a cursor from elsewhere", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    await expect(
      value.application.listMedia(
        value.activePrincipal,
        { limit: 0, cursor: null },
        context,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(
      value.application.listMedia(
        value.activePrincipal,
        { limit: mcpMediaListMaxPageSize + 1, cursor: null },
        context,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(
      value.application.listMedia(
        value.activePrincipal,
        { limit: 10, cursor: "not-a-cursor" },
        context,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("needs the content draft permission to read or add a photo", async () => {
    const value = fixture([mcpInitialScope]);
    await expect(
      value.application.listMedia(
        value.activePrincipal,
        { limit: 10, cursor: null },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
    await expect(
      value.application.uploadMedia(
        value.activePrincipal,
        {
          fileName: "workshop.jpg",
          bytesBase64: jpegBase64(64),
          idempotencyKey: "media-upload-scope-1",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
  });

  it("adds a photo a blog post can then name", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-upload-1",
    );
    const uploaded = resultOf<{ assetId: string; mediaPath: string }>(
      await fixtureValue.application.uploadMedia(
        fixtureValue.activePrincipal,
        {
          fileName: "workshop.jpg",
          bytesBase64: jpegBase64(2_048),
          idempotencyKey: "media-upload-blog-1",
        },
        context,
      ),
    );
    expect(uploaded.mediaPath).toBe(`/api/media/${uploaded.assetId}`);
    // The very same photo is now one the blog accepts, which is the rule
    // ADR-0036 kept and this tool is the way through it.
    const created = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-upload-blog-post-1",
          post: {
            slug: "workshop",
            title: "The workshop",
            excerpt: "A look inside.",
            seo: {
              title: "The workshop",
              description: "A look inside.",
              keywords: ["workshop"],
              shareImage: null,
            },
            mainImage: { url: uploaded.mediaPath, alt: "The workshop" },
            body: createRichTextDocumentFromPlainText("Come and see."),
          },
        },
        context,
      ),
    );
    expect(created.postId).toBeTruthy();
  });

  it("leaves one photo when the same upload is sent twice", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    const before = value.mediaLibrary.size;
    const request = {
      fileName: "workshop.jpg",
      bytesBase64: jpegBase64(1_024),
      idempotencyKey: "media-upload-retry-1",
    };
    const first = resultOf<{ assetId: string }>(
      await value.application.uploadMedia(
        value.activePrincipal,
        request,
        context,
      ),
    );
    const second = resultOf<{ assetId: string }>(
      await value.application.uploadMedia(
        value.activePrincipal,
        request,
        context,
      ),
    );
    // The retry key reaches the media library unchanged, so the same request
    // twice mints the same photo id and the library holds one more photo,
    // not two. See ADR-0037.
    expect(second.assetId).toBe(first.assetId);
    expect(value.mediaLibrary.size).toBe(before + 1);
    expect(
      value.uploads.map(({ idempotencyKey }) => idempotencyKey),
    ).toEqual(["media-upload-retry-1", "media-upload-retry-1"]);
  });

  it("refuses bytes that are not a picture, and a picture too big to carry", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    await expect(
      value.application.uploadMedia(
        value.activePrincipal,
        {
          fileName: "notes.txt",
          bytesBase64: base64Of(new TextEncoder().encode("plain words")),
          idempotencyKey: "media-upload-not-image",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "media_not_an_image",
    });

    await expect(
      value.application.uploadMedia(
        value.activePrincipal,
        {
          fileName: "huge.jpg",
          bytesBase64: "A".repeat(
            Math.ceil(((mcpMediaUploadMaxByteLength + 1_024) * 4) / 3 / 4) * 4,
          ),
          idempotencyKey: "media-upload-too-large",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "media_too_large",
    });
    // Nothing that large ever reached the media library.
    expect(
      value.uploads.some(({ fileName }) => fileName === "huge.jpg"),
    ).toBe(false);
  });

  it("keeps the picture's own bytes out of the audit record", async () => {
    const value = fixture([mcpInitialScope, mcpContentDraftScope]);
    await value.application.uploadMedia(
      value.activePrincipal,
      {
        fileName: "workshop.jpg",
        bytesBase64: jpegBase64(512),
        idempotencyKey: "media-upload-audit-1",
      },
      context,
    );
    const recorded = value.auditEvents.find(
      ({ operation }) => operation === "foundry.media.upload",
    );
    expect(recorded).toBeDefined();
    expect(JSON.stringify(recorded)).not.toContain(jpegBase64(512));
  });

  it("places a photo on a page the agent made, not on the home page", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-place-1",
    );
    const principalValue = fixtureValue.activePrincipal;
    const page = resultOf<{ pageId: string; revision: number }>(
      await fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-place-page-1",
          title: "Workshop",
          slug: "workshop",
          startingLayout: "introduction",
        },
        context,
      ),
    );
    const placed = resultOf<{
      occurrenceId: string;
      revision: number;
      previewArtifact: string;
    }>(
      await fixtureValue.application.placeMedia(
        principalValue,
        {
          workspaceId,
          expectedRevision: page.revision,
          idempotencyKey: "media-place-1-000000",
          pageId: page.pageId,
          slot: "hero",
          assetId: "asset_open_day",
        },
        context,
      ),
    );
    expect(placed.occurrenceId).toBe(`occurrence_${page.pageId}_hero`);
    expect(placed.revision).toBe(page.revision + 1);
    expect(placed.previewArtifact).toMatch(/^[0-9a-f]{64}$/u);

    const { definition } = await fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent();
    expect(findPageById(definition, page.pageId)!.media).toEqual([
      {
        occurrenceId: `occurrence_${page.pageId}_hero`,
        revision: 1,
        asset: {
          assetId: "asset_open_day",
          width: 1_600,
          height: 900,
          contentType: "image/jpeg",
        },
        crop: null,
      },
    ]);
    // The home page is untouched: ADR-0026 gives every page its own slots.
    expect(homePage(definition).media ?? []).not.toContainEqual(
      expect.objectContaining({
        occurrenceId: `occurrence_${page.pageId}_hero`,
      }),
    );
  });

  describe("a placement the draft would refuse writes nothing to the media side (#446)", () => {
    function expectNoMediaWrite(
      fixtureValue: ReturnType<typeof fixture>,
      mediaCallsBefore: ReadonlyArray<string>,
    ) {
      // No media method of the runtime was called by the refused place.
      expect(fixtureValue.mediaCalls).toStrictEqual(mediaCallsBefore);
      expect(fixtureValue.placements).toStrictEqual([]);
      expect([...fixtureValue.occurrenceRevisions]).toStrictEqual([]);
      expect([...fixtureValue.occurrenceReceipts]).toStrictEqual([]);
    }

    it("refuses a stale expected revision with STALE_REVISION before the photo is placed", async () => {
      // The agent read revision 0. The draft then moved on to revision 1.
      const { fixtureValue, workspaceId } = await openedDraft(
        "open-media-place-stale",
      );
      await fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-place-stale-page",
          title: "Workshop",
          slug: "workshop",
          startingLayout: "introduction",
        },
        context,
      );

      const mediaCallsBefore = [...fixtureValue.mediaCalls];
      await expect(
        fixtureValue.application.placeMedia(
          fixtureValue.activePrincipal,
          {
            workspaceId,
            expectedRevision: 0,
            idempotencyKey: "media-place-stale-0001",
            pageId: homePage(referenceSiteDefinition).id,
            slot: "hero",
            assetId: "asset_open_day",
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "STALE_REVISION", latestRevision: 1 });
      expectNoMediaWrite(fixtureValue, mediaCallsBefore);
    });

    it("refuses a stale expected revision for a page the agent did not see, before the photo is placed", async () => {
      // The page exists now, but not in the revision the agent read.
      const { fixtureValue, workspaceId } = await openedDraft(
        "open-media-place-unseen",
      );
      const page = resultOf<{ pageId: string }>(
        await fixtureValue.application.createPage(
          fixtureValue.activePrincipal,
          {
            workspaceId,
            expectedRevision: 0,
            idempotencyKey: "media-place-unseen-page",
            title: "Workshop",
            slug: "workshop",
            startingLayout: "introduction",
          },
          context,
        ),
      );

      const mediaCallsBefore = [...fixtureValue.mediaCalls];
      await expect(
        fixtureValue.application.placeMedia(
          fixtureValue.activePrincipal,
          {
            workspaceId,
            expectedRevision: 0,
            idempotencyKey: "media-place-unseen-0001",
            pageId: page.pageId,
            slot: "hero",
            assetId: "asset_open_day",
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "STALE_REVISION", latestRevision: 1 });
      expectNoMediaWrite(fixtureValue, mediaCallsBefore);
    });

    it("refuses a stale expected revision for a page another caller deleted, as STALE_REVISION", async () => {
      // The agent read revision 1, which holds the page. Another caller
      // then deleted the page at revision 2. The agent's request is stale,
      // so it is refused as stale, not as a page the draft does not hold.
      const { fixtureValue, workspaceId } = await openedDraft(
        "open-media-place-deleted",
      );
      const page = resultOf<{ pageId: string }>(
        await fixtureValue.application.createPage(
          fixtureValue.activePrincipal,
          {
            workspaceId,
            expectedRevision: 0,
            idempotencyKey: "media-place-deleted-page",
            title: "Workshop",
            slug: "workshop",
            startingLayout: "introduction",
          },
          context,
        ),
      );
      await fixtureValue.application.deletePage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "media-place-deleted-delete",
          pageId: page.pageId,
        },
        context,
      );

      const mediaCallsBefore = [...fixtureValue.mediaCalls];
      await expect(
        fixtureValue.application.placeMedia(
          fixtureValue.activePrincipal,
          {
            workspaceId,
            expectedRevision: 1,
            idempotencyKey: "media-place-deleted-0001",
            pageId: page.pageId,
            slot: "hero",
            assetId: "asset_open_day",
          },
          context,
        ),
      ).rejects.toMatchObject({ code: "STALE_REVISION", latestRevision: 2 });
      expectNoMediaWrite(fixtureValue, mediaCallsBefore);
      expect(
        fixtureValue.audit.filter(
          (row) => row === "foundry.media.place:denied",
        ),
      ).toHaveLength(1);
      expect(
        fixtureValue.audit.filter((row) =>
          row.startsWith("foundry.media.place:"),
        ),
      ).toStrictEqual(["foundry.media.place:denied"]);
    });
  });

  it("refuses a photo this site does not hold and a page this draft does not hold", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-place-2",
    );
    await expect(
      fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-place-missing-asset",
          pageId: homePage(referenceSiteDefinition).id,
          slot: "hero",
          assetId: "asset_somewhere_else",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "media_asset_not_found",
    });

    await expect(
      fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-place-missing-page",
          pageId: "page_not_here",
          slot: "hero",
          assetId: "asset_open_day",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "media_page_not_found",
    });
  });

  it("repeats the first refusal when the same placement is sent again", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-place-3",
    );
    const request = {
      workspaceId,
      expectedRevision: 0,
      idempotencyKey: "media-place-replayed-1",
      pageId: homePage(referenceSiteDefinition).id,
      slot: "hero" as const,
      assetId: "asset_somewhere_else",
    };
    await expect(
      fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    ).rejects.toMatchObject({ reason: "media_asset_not_found" });
    await expect(
      fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "media_asset_not_found",
      replayed: true,
    });
  });

  it("answers a repeated placement from its receipt instead of placing again", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-place-4",
    );
    const request = {
      workspaceId,
      expectedRevision: 0,
      idempotencyKey: "media-place-once-000",
      pageId: homePage(referenceSiteDefinition).id,
      slot: "detail" as const,
      assetId: "asset_open_day",
    };
    const first = resultOf<{ occurrenceId: string; revision: number }>(
      await fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    );
    const second = resultOf<{
      occurrenceId: string;
      revision: number;
      replayed: boolean;
    }>(
      await fixtureValue.application.placeMedia(
        fixtureValue.activePrincipal,
        request,
        context,
      ),
    );
    expect(second.occurrenceId).toBe(first.occurrenceId);
    expect(second.revision).toBe(first.revision);
    expect(second.replayed).toBe(true);
  });

  it("carries an uploaded photo onto a page and into a preview", async () => {
    // The acceptance criterion of issue #172: an agent adds a photo, puts it
    // on a page in the draft, and hands a person the preview it appears in.
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-media-journey-1",
    );
    const principalValue = fixtureValue.activePrincipal;
    const uploaded = resultOf<{ assetId: string }>(
      await fixtureValue.application.uploadMedia(
        principalValue,
        {
          fileName: "workshop.jpg",
          bytesBase64: jpegBase64(4_096),
          idempotencyKey: "media-journey-upload-1",
        },
        context,
      ),
    );
    const placed = resultOf<{ revision: number }>(
      await fixtureValue.application.placeMedia(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "media-journey-place-1",
          pageId: homePage(referenceSiteDefinition).id,
          slot: "hero",
          assetId: uploaded.assetId,
        },
        context,
      ),
    );
    const { definition } = await fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent();
    expect(
      (homePage(definition).media ?? []).find(
        ({ occurrenceId }) => occurrenceId === "occurrence_home_hero",
      )?.asset.assetId,
    ).toBe(uploaded.assetId);

    const preview = resultOf<{
      previewId: string;
      humanReviewUrl: string;
      previewArtifact: string;
    }>(
      await fixtureValue.application.preparePreview(
        principalValue,
        {
          workspaceId,
          expectedRevision: placed.revision,
          idempotencyKey: "media-journey-preview-1",
        },
        context,
      ),
    );
    // The artifact a person reviews is the hash of this exact revision, and
    // this revision is the one holding the photo. So the photo is inside
    // what the preview shows, not merely inside the draft.
    const reviewed = await fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getRevision(placed.revision);
    expect(preview.previewArtifact).toBe(
      await createCanonicalPreviewArtifactHash(reviewed!),
    );
    expect(
      (homePage(reviewed!.definition).media ?? []).find(
        ({ occurrenceId }) => occurrenceId === "occurrence_home_hero",
      )?.asset.assetId,
    ).toBe(uploaded.assetId);
    // The preview is where the agent stops. Nothing here approves it.
    expect(preview.humanReviewUrl).toContain(preview.previewId);
  });
});

describe("MCP content patch on the text of an installation-registered section", () => {
  const cardGridComponent = createRegisteredPageComponent({
    type: "cardGrid",
    label: "Card grid",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Our work" },
      story: {
        control: "richText",
        label: "Story",
        defaultValue: createRichTextDocumentFromPlainText("A long story."),
      },
      imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-workshop.svg" },
      cards: {
        control: "array",
        label: "Cards",
        minItems: 1,
        maxItems: 4,
        fields: {
          title: { control: "text", label: "Title", defaultValue: "A card" },
          body: { control: "textarea", label: "Body", defaultValue: "A card body." },
        },
        defaultValue: [
          { title: "First card", body: "First body." },
          { title: "Second card", body: "Second body." },
        ],
      },
    },
  });
  const pageComponents = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [cardGridComponent],
  );
  const home = homePage(referenceSiteDefinition);

  /** The reference site with the given sections added to the home page. */
  function siteWith(...sections: ReadonlyArray<PageSection>): SiteDefinition {
    return {
      ...referenceSiteDefinition,
      pages: referenceSiteDefinition.pages.map((page) =>
        page.id === home.id
          ? { ...page, sections: [...page.sections, ...sections] }
          : page,
      ),
    };
  }

  async function openDraft(
    fixtureValue: ReturnType<typeof fixture>,
    idempotencyKey: string,
  ) {
    return resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey },
        context,
      ),
    );
  }

  async function currentDefinition(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
  ) {
    return resultOf<{ current: { definition: SiteDefinition } }>(
      await fixtureValue.application.getWorkspace(
        fixtureValue.activePrincipal,
        workspaceId,
        context,
      ),
    ).current.definition;
  }

  it("sets a registered section's title and a card body by path", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: siteWith(cardGridComponent.createDefault("section_cards")),
      pageComponents,
    });
    const opened = await openDraft(fixtureValue, "open-registered-patch-1");

    await fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      {
        workspaceId: opened.workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-registered-text-1",
        operations: [
          { op: "set", field: "section_cards.props.title", value: "Our new work" },
          {
            op: "set",
            field: "section_cards.props.cards.section_cards_item_2.body",
            value: "A rewritten second body.",
          },
        ],
      },
      context,
    );

    const grid = homePage(
      await currentDefinition(fixtureValue, opened.workspaceId),
    ).sections.find(({ id }) => id === "section_cards") as RegisteredPageSection;
    expect(grid.props.title).toBe("Our new work");
    expect(grid.props.cards).toEqual([
      { id: "section_cards_item_1", title: "First card", body: "First body." },
      {
        id: "section_cards_item_2",
        title: "Second card",
        body: "A rewritten second body.",
      },
    ]);
  });

  it("refuses a photo of a registered section as a content field", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: siteWith(cardGridComponent.createDefault("section_cards")),
      pageComponents,
    });
    const opened = await openDraft(fixtureValue, "open-registered-patch-2");

    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-registered-photo-1",
          operations: [
            { op: "set", field: "section_cards.props.imageSrc", value: "/other.svg" },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      message: "This draft has no field at section_cards.props.imageSrc.",
    });
  });

  it("counts a changed registered text as a content change for the draft scopes", () => {
    const grid = cardGridComponent.createDefault(
      "section_cards",
    ) as RegisteredPageSection;
    const base = siteWith(grid);
    const draft = siteWith({
      ...grid,
      props: { ...grid.props, title: "Our new work" },
    });
    const revision = (definition: SiteDefinition) =>
      ({ definition }) as unknown as ContentRevision;

    expect(
      mcpRevisionScopes(
        revision(base),
        revision(draft),
        mcpDesignDraftScope,
        pageComponents,
      ),
    ).toEqual([mcpContentDraftScope]);
  });

  it("accepts every field foundry.section.list names, on every section type", async () => {
    const probes = pageComponents.allowedComponents.map((type) =>
      pageComponents.createDefault(type, `section_probe_${type.toLowerCase()}`, {
        definition: referenceSiteDefinition,
        page: home,
      }),
    );
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: siteWith(...probes),
      pageComponents,
    });
    const listed = (
      await fixtureValue.application.listSectionTypes(
        fixtureValue.activePrincipal,
      )
    ).result.sections;
    const operations = probes.flatMap((section) => {
      const type = section.type === "registered" ? section.component : section.type;
      const itemIds =
        section.type === "registered"
          ? Object.values(section.props).flatMap((value) =>
              Array.isArray(value)
                ? value.map((item) => String((item as { id: string }).id))
                : [],
            )
          : [];
      return listed
        .find(({ sectionType }) => sectionType === type)!
        .fields.flatMap(({ path, format }) =>
          (path.includes("<itemId>") ? itemIds : [""]).map((itemId) => ({
            op: "set" as const,
            field: path
              .replace("<sectionId>", section.id)
              .replace("<itemId>", itemId),
            ...(format === "richText"
              ? {
                  format: "richText" as const,
                  value: createRichTextDocumentFromPlainText("Listed rich text"),
                }
              : { value: "Listed text" }),
          })),
        );
    });
    // Each registered section type adds text, so the check is not empty.
    expect(operations.map(({ field }) => field)).toEqual(
      expect.arrayContaining([
        "section_probe_cardgrid.props.cards.section_probe_cardgrid_item_1.body",
        "section_probe_contactform.props.title",
        "section_probe_hero.title",
      ]),
    );
    const opened = await openDraft(fixtureValue, "open-registered-patch-3");

    const patched = resultOf<{ revision: number }>(
      await fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-every-listed-field-1",
          operations,
        },
        context,
      ),
    );
    expect(patched.revision).toBe(1);
  });
});

/**
 * Issue #298: an agent writes every language through the same draft tools.
 * A write in French changes only French text. The English text stays as it
 * is stored, through the one split the page editor uses
 * (`translationSaveChanges`).
 */
describe("MCP writes in one language", () => {
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
  const homeId = homePage(twoLanguages).id;
  const siteName = `${twoLanguages.site.id}.name`;

  async function openedDraft(
    key: string,
    scopes: ReadonlyArray<string> = [mcpInitialScope, mcpContentDraftScope],
  ) {
    const fixtureValue = fixture(scopes, { siteDefinition: twoLanguages });
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    );
    return {
      fixtureValue,
      workspaceId: opened.workspaceId,
      principalValue: fixtureValue.activePrincipal,
    };
  }

  function definitionOf(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
  ) {
    return fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent()
      .then(({ definition }) => definition);
  }

  /** The default-language text of every translatable field. */
  function defaultTexts(definition: SiteDefinition) {
    return listTranslatableSiteFields(definition).map(({ path, value }) => [
      path,
      value,
    ]);
  }

  type ListedItem = Readonly<{
    path: string;
    label: string;
    owner: Readonly<{ kind: string; pageId?: string; postId?: string }>;
    status: "missing" | "outOfDate";
    format: "plainText" | "richText";
    defaultValue: unknown;
    basis?: unknown;
    value?: unknown;
  }>;

  async function listed(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
    language = "fr",
  ) {
    return resultOf<{
      workspaceId: string;
      revision: number;
      language: string;
      items: ReadonlyArray<ListedItem>;
    }>(
      await fixtureValue.application.listTranslations(
        fixtureValue.activePrincipal,
        { workspaceId, language },
        context,
      ),
    );
  }

  it("reads a translation with no basis as out of date, with no basis (#391)", async () => {
    // A translation whose basis the field refused was stored with none. It
    // was not checked against any English, so it is listed to check.
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: setTranslationEntry(twoLanguages, "fr", "section_hero.title", {
        value: "Une bonne idée.",
      }),
    });
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-language-no-basis-0001" },
        context,
      ),
    );

    const item = (await listed(fixtureValue, opened.workspaceId)).items.find(
      ({ path }) => path === "section_hero.title",
    );
    expect(item).toMatchObject({ status: "outOfDate", value: "Une bonne idée." });
    expect(item).not.toHaveProperty("basis");
  });

  it("gives new French text written through MCP the current English as its basis (#391)", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: setTranslationEntry(twoLanguages, "fr", "section_hero.title", {
        value: "Une bonne idée.",
      }),
    });
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-language-no-basis-0002" },
        context,
      ),
    );
    const english = listTranslatableSiteFields(
      await definitionOf(fixtureValue, opened.workspaceId),
    ).find(({ path }) => path === "section_hero.title")!.value;

    resultOf(
      await fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-language-no-basis-0002",
          operations: [
            { op: "set", field: "section_hero.title", value: "Une meilleure idée.", language: "fr" },
          ] as never,
        },
        context,
      ),
    );

    const after = await definitionOf(fixtureValue, opened.workspaceId);
    expect(findTranslation(after, "fr", "section_hero.title")).toEqual({
      value: "Une meilleure idée.",
      basis: english,
    });
    expect(
      (await listed(fixtureValue, opened.workspaceId)).items.map(({ path }) => path),
    ).not.toContain("section_hero.title");
  });

  it("keeps the patch's own English as the basis of a later translation in the same patch (#525)", async () => {
    // Page B takes page A's address, and A moves away later in the same
    // patch. The English edit of B fits only with that later edit. Each
    // edit is written by its field's own rules and the save judges the
    // whole patch, so the French address of B keeps B's new English.
    const home = homePage(twoLanguages);
    const pageLike = (id: string, slug: string) => ({
      ...structuredClone(home),
      id,
      slug,
      title: id,
      sections: structuredClone(home.sections).map((section) => ({
        ...section,
        id: `${id}_${section.id}`,
      })),
    });
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: {
        ...twoLanguages,
        pages: [...twoLanguages.pages, pageLike("page_a", "alpha"), pageLike("page_b", "beta")],
      } as SiteDefinition,
    });
    const opened = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-patch-fold-basis-0001" },
        context,
      ),
    );

    resultOf(
      await fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-fold-basis-0001",
          operations: [
            { op: "set", field: "page_b.slug", value: "alpha" },
            { op: "set", field: "page_a.slug", value: "x" },
            { op: "set", field: "page_b.slug", value: "alpha-fr", language: "fr" },
          ] as never,
        },
        context,
      ),
    );

    const after = await definitionOf(fixtureValue, opened.workspaceId);
    expect(findTranslation(after, "fr", "page_b.slug")).toEqual({
      value: "alpha-fr",
      basis: "alpha",
    });
  });

  it("lists the missing French texts, writes them, and the list becomes empty", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-list-0001",
    );
    const before = await definitionOf(fixtureValue, workspaceId);

    const first = await listed(fixtureValue, workspaceId);
    expect(first).toMatchObject({ workspaceId, revision: 0, language: "fr" });
    expect(first.items.length).toBeGreaterThan(0);
    expect(first.items.every(({ status }) => status === "missing")).toBe(true);
    // Each item names its field the way the field list labels it, and the
    // page it is on.
    const fields = new Map(
      listEditableSiteFields(before).map((field) => [field.path, field]),
    );
    const hero = first.items.find(({ path }) => path === "section_hero.title")!;
    expect(hero).toMatchObject({
      label: fields.get("section_hero.title")!.label,
      owner: { kind: "page", pageId: homeId },
      format: "plainText",
      defaultValue: fields.get("section_hero.title")!.value,
    });

    const written = resultOf<{ revision: number }>(
      await fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-language-list-0001",
          operations: first.items.map((item) => ({
            op: "set" as const,
            field: item.path,
            language: "fr",
            ...(item.format === "richText"
              ? {
                  format: "richText" as const,
                  value: createRichTextDocumentFromPlainText(`FR ${item.path}`),
                }
              : { value: `FR ${item.path}` }),
          })),
        },
        context,
      ),
    );

    expect(written.revision).toBe(1);
    expect((await listed(fixtureValue, workspaceId)).items).toEqual([]);
    // A French write leaves every English text as it was.
    const after = await definitionOf(fixtureValue, workspaceId);
    expect(defaultTexts(after)).toEqual(defaultTexts(before));
    expect(homePage(languageView(after, "fr").definition).title).toBe(
      `FR ${homeId}.title`,
    );
  });

  it("returns a changed English text with the old and the new English, until the French is confirmed", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-stale-0001",
    );
    const oldEnglish = listTranslatableSiteFields(
      await definitionOf(fixtureValue, workspaceId),
    ).find(({ path }) => path === "section_hero.title")!.value;
    const patch = (revision: number, key: string, operation: object) =>
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: revision,
          idempotencyKey: key,
          operations: [operation as never],
        },
        context,
      );

    await patch(0, "patch-language-stale-0001", {
      op: "set",
      field: "section_hero.title",
      value: "Une bonne idée.",
      language: "fr",
    });
    await patch(1, "patch-language-stale-0002", {
      op: "set",
      field: "section_hero.title",
      value: "A new English title.",
    });

    expect(
      (await listed(fixtureValue, workspaceId)).items.find(
        ({ path }) => path === "section_hero.title",
      ),
    ).toMatchObject({
      status: "outOfDate",
      defaultValue: "A new English title.",
      basis: oldEnglish,
      value: "Une bonne idée.",
    });

    // The same French text, written again, confirms the translation.
    await patch(2, "patch-language-stale-0003", {
      op: "set",
      field: "section_hero.title",
      value: "Une bonne idée.",
      language: "fr",
    });
    expect(
      (await listed(fixtureValue, workspaceId)).items.map(({ path }) => path),
    ).not.toContain("section_hero.title");
  });

  it("checks a French text against the English at its place in one patch, as two patches do (#300)", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-order-0001",
    );
    const oldEnglish = listTranslatableSiteFields(
      await definitionOf(fixtureValue, workspaceId),
    ).find(({ path }) => path === "section_hero.title")!.value;
    const patch = (revision: number, key: string, operations: object[]) =>
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: revision,
          idempotencyKey: key,
          operations: operations as never,
        },
        context,
      );
    const item = async () =>
      (await listed(fixtureValue, workspaceId)).items.find(
        ({ path }) => path === "section_hero.title",
      );

    // The French comes first: it was written against the old English.
    await patch(0, "patch-language-order-0001", [
      { op: "set", field: "section_hero.title", value: "Une bonne idée.", language: "fr" },
      { op: "set", field: "section_hero.title", value: "A new English title." },
    ]);
    expect(await item()).toMatchObject({
      status: "outOfDate",
      basis: oldEnglish,
      defaultValue: "A new English title.",
    });

    // The French comes after the English: it is checked against it.
    await patch(1, "patch-language-order-0002", [
      { op: "set", field: "section_hero.title", value: "Another English title." },
      { op: "set", field: "section_hero.title", value: "Une autre idée.", language: "fr" },
    ]);
    expect(await item()).toBeUndefined();
  });

  it("shows the English text again after clear_translation", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-clear-0001",
    );
    await fixtureValue.application.patchContent(
      principalValue,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "patch-language-clear-0001",
        operations: [
          { op: "set", field: siteName, value: "Le site", language: "fr" },
        ],
      },
      context,
    );
    expect(
      languageView(await definitionOf(fixtureValue, workspaceId), "fr")
        .definition.site.name,
    ).toBe("Le site");

    const cleared = resultOf<{ revision: number }>(
      await fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "patch-language-clear-0002",
          operations: [
            { op: "clear_translation", field: siteName, language: "fr" },
          ],
        },
        context,
      ),
    );

    expect(cleared.revision).toBe(2);
    const after = await definitionOf(fixtureValue, workspaceId);
    expect(languageView(after, "fr").definition.site.name).toBe(
      twoLanguages.site.name,
    );
    expect(after.site.translations).toBeUndefined();
    expect(
      (await listed(fixtureValue, workspaceId)).items.map(({ path }) => path),
    ).toContain(siteName);
  });

  it("refuses a language write with a named reason an agent can act on", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-refuse-0001",
    );
    let sent = 0;
    const patch = (operation: object) =>
      fixtureValue.application.patchContent(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: `patch-language-refuse-${String((sent += 1)).padStart(4, "0")}`,
          operations: [operation as never],
        },
        context,
      );

    // A link is shared by every language, so it has no French text.
    await expect(
      patch({ op: "set", field: "nav_work.href", value: "#work", language: "fr" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "content_field_not_translatable",
    });
    for (const language of ["de", "en"]) {
      await expect(
        patch({ op: "clear_translation", field: siteName, language }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        reason: "translation_language_invalid",
      });
    }
    await expect(
      patch({ op: "set", field: siteName, value: "Seite", language: "de" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "translation_language_invalid",
    });
    // In the default language a `set` is the ordinary edit.
    await expect(
      patch({ op: "set", field: siteName, value: "Studio", language: "en" }),
    ).resolves.toBeDefined();
    expect((await definitionOf(fixtureValue, workspaceId)).site.name).toBe(
      "Studio",
    );
  });

  it("refuses the translation list in the default language, in a language the site does not have, and without the content draft scope", async () => {
    const { fixtureValue, workspaceId } = await openedDraft(
      "open-language-scope-0001",
    );
    for (const language of ["en", "de"]) {
      await expect(
        listed(fixtureValue, workspaceId, language),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        reason: "translation_language_invalid",
      });
    }
    const designOnly = await openedDraft("open-language-scope-0002", [
      mcpInitialScope,
      mcpDesignDraftScope,
    ]);
    await expect(
      listed(designOnly.fixtureValue, designOnly.workspaceId),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
      requiredScopes: [mcpContentDraftScope],
    });
  });

  it("hides and shows a section in one language, and a removed section takes its translations", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-sections-01",
    );
    const restructure = (
      revision: number,
      key: string,
      operations: ReadonlyArray<object>,
    ) =>
      fixtureValue.application.restructurePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: revision,
          idempotencyKey: key,
          pageId: homeId,
          operations: operations as never,
        },
        context,
      );
    const section = async (sectionId: string) =>
      homePage(await definitionOf(fixtureValue, workspaceId)).sections.find(
        ({ id }) => id === sectionId,
      );

    await restructure(0, "restructure-language-0001", [
      { op: "hide_in", sectionId: "section_proof", language: "fr" },
    ]);
    expect((await section("section_proof"))?.hiddenIn).toEqual(["fr"]);
    expect(
      homePage(
        languageView(await definitionOf(fixtureValue, workspaceId), "fr")
          .definition,
      ).sections.map(({ id }) => id),
    ).not.toContain("section_proof");

    await restructure(1, "restructure-language-0002", [
      { op: "show_in", sectionId: "section_proof", language: "fr" },
    ]);
    expect(await section("section_proof")).not.toHaveProperty("hiddenIn");

    await expect(
      restructure(2, "restructure-language-0003", [
        { op: "hide_in", sectionId: "section_proof", language: "de" },
      ]),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_section_language_unknown",
    });

    await fixtureValue.application.patchContent(
      principalValue,
      {
        workspaceId,
        expectedRevision: 2,
        idempotencyKey: "patch-language-sections-01",
        operations: [
          {
            op: "set",
            field: "section_hero.title",
            value: "Une bonne idée.",
            language: "fr",
          },
        ],
      },
      context,
    );
    expect(
      homePage(await definitionOf(fixtureValue, workspaceId)).translations?.fr?.[
        "section_hero.title"
      ]?.value,
    ).toBe("Une bonne idée.");
    await restructure(3, "restructure-language-0004", [
      { op: "remove", sectionId: "section_hero" },
    ]);
    expect(
      homePage(await definitionOf(fixtureValue, workspaceId)).translations?.fr?.[
        "section_hero.title"
      ],
    ).toBeUndefined();
  });

  it("adds and copies a page in the languages it names, and a copy takes no translation", async () => {
    const { fixtureValue, workspaceId, principalValue } = await openedDraft(
      "open-language-pages-0001",
    );
    const created = resultOf<{ pageId: string }>(
      await fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-create-language-01",
          title: "About us",
          slug: "about-us",
          startingLayout: "introduction",
          languages: ["en"],
        },
        context,
      ),
    );
    expect(
      findPageById(await definitionOf(fixtureValue, workspaceId), created.pageId)
        ?.languages,
    ).toEqual(["en"]);

    await fixtureValue.application.patchContent(
      principalValue,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "patch-language-pages-0001",
        operations: [
          {
            op: "set",
            field: `${created.pageId}.title`,
            value: "À propos",
            language: "fr",
          },
        ],
      },
      context,
    );
    const copied = resultOf<{ pageId: string }>(
      await fixtureValue.application.duplicatePage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 2,
          idempotencyKey: "page-copy-language-001",
          pageId: created.pageId,
          title: "About us again",
          slug: "about-us-again",
          languages: ["en", "fr"],
        },
        context,
      ),
    );
    const copy = findPageById(
      await definitionOf(fixtureValue, workspaceId),
      copied.pageId,
    );
    expect(copy?.languages).toEqual(["en", "fr"]);
    expect(copy).not.toHaveProperty("translations");

    await expect(
      fixtureValue.application.createPage(
        principalValue,
        {
          workspaceId,
          expectedRevision: 3,
          idempotencyKey: "page-create-language-02",
          title: "Elsewhere",
          slug: "elsewhere",
          startingLayout: "blank",
          languages: ["de"],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_language_unknown",
    });
  });
});

describe("MCP blog writes in one language", () => {
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
  const post = {
    slug: "spring-open-day",
    title: "Spring open day",
    excerpt: "What to expect on the day.",
    seo: {
      title: "Spring open day",
      description: "What to expect on the day.",
      keywords: ["events"],
      shareImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    },
    mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    body: createRichTextDocumentFromPlainText("Doors open at ten."),
  } as const;
  const french = {
    ...post,
    title: "Journée portes ouvertes",
    excerpt: "Ce qui vous attend.",
    seo: {
      ...post.seo,
      shareImage: { url: "/api/media/asset_open_day", alt: "La porte ouverte" },
    },
    body: createRichTextDocumentFromPlainText("Ouverture à dix heures."),
  } as const;

  async function draftWithPost(key: string) {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: `open-${key}` },
        context,
      ),
    );
    const { postId } = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: `create-${key}`,
          post,
        },
        context,
      ),
    );
    const current = () =>
      fixtureValue.workspaces
        .get(workspaceId)!
        .queries.getCurrent()
        .then(({ definition }) => definition);
    const update = (
      revision: number,
      suffix: string,
      input: Readonly<{ post: object; language?: string }>,
    ) =>
      fixtureValue.application.updateBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: revision,
          idempotencyKey: `update-${key}-${suffix}`,
          postId,
          ...(input as { post: typeof post; language?: string }),
        },
        context,
      );
    return { fixtureValue, principalValue, workspaceId, postId, current, update };
  }

  const stored = (definition: SiteDefinition, postId: string) =>
    definition.blog.posts.find(({ id }) => id === postId)!;

  it("writes French text as translations and leaves the English post as it was", async () => {
    const { postId, current, update } = await draftWithPost("blog-language-01");
    const english = stored(await current(), postId);

    await update(1, "fr", { post: french, language: "fr" });

    const after = stored(await current(), postId);
    // One write raises the post's revision once.
    expect(english.revision).toBe(1);
    expect({ ...after, translations: undefined }).toEqual({
      ...english,
      revision: 2,
      translations: undefined,
    });
    const view = languageView(await current(), "fr").definition;
    expect(stored(view, postId)).toMatchObject({
      title: "Journée portes ouvertes",
      excerpt: "Ce qui vous attend.",
      // An image description is text, so a French write may set it.
      seo: {
        shareImage: { url: "/api/media/asset_open_day", alt: "La porte ouverte" },
      },
      body: createRichTextDocumentFromPlainText("Ouverture à dix heures."),
    });
  });

  it("writes a French slug as a translation, and a missing slug is not translation work", async () => {
    const { postId, current, update } = await draftWithPost("blog-language-slug");
    const english = stored(await current(), postId);

    // The same slug as the English one is no French slug at all.
    await update(1, "fr-text", { post: french, language: "fr" });
    expect(
      translationWork(await current(), "fr").map(({ path }) => path),
    ).not.toContain(`${postId}.slug`);
    expect(stored(await current(), postId).translations?.fr?.[`${postId}.slug`]).toBeUndefined();

    await update(2, "fr-slug", {
      post: { ...french, slug: "journee-portes-ouvertes" },
      language: "fr",
    });

    const after = stored(await current(), postId);
    expect(after.slug).toBe(english.slug);
    expect(after.translations?.fr?.[`${postId}.slug`]).toEqual({
      value: "journee-portes-ouvertes",
      basis: english.slug,
    });
    expect(stored(languageView(await current(), "fr").definition, postId).slug).toBe(
      "journee-portes-ouvertes",
    );
  });

  it("refuses a French slug that another post already has in French, and writes nothing", async () => {
    const { fixtureValue, principalValue, workspaceId, postId, current, update } =
      await draftWithPost("blog-language-slug-clash");
    // A second post with no French slug has its English slug in French too.
    await fixtureValue.application.createBlogPost(
      principalValue,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "create-blog-language-slug-clash-other",
        post: { ...post, slug: "autumn-fair", title: "Autumn fair" },
      },
      context,
    );
    const before = await current();

    await expect(
      update(2, "fr-clash", {
        post: { ...french, slug: "autumn-fair" },
        language: "fr",
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      // The site's own rule that no two posts share a slug in one language.
      reason: "blog_post_refused",
    });
    expect(await current()).toEqual(before);
  });

  it("keeps every translation when an update names no language", async () => {
    const { postId, current, update } = await draftWithPost("blog-language-02");
    await update(1, "fr", { post: french, language: "fr" });
    const translations = stored(await current(), postId).translations;
    expect(translations?.fr).toBeDefined();

    await update(2, "en", { post: { ...post, title: "Spring open day, moved" } });

    const after = stored(await current(), postId);
    expect(after.title).toBe("Spring open day, moved");
    expect(after.translations).toEqual(translations);
    // The French title was written against the old English, so it is now out
    // of date and the translator is told to check it.
    expect(
      translationWork(await current(), "fr").find(
        ({ path }) => path === `${postId}.title`,
      ),
    ).toMatchObject({ status: "outOfDate", basis: "Spring open day" });
  });

  it("lists a missing French main image description, and a French update writes it as a translation", async () => {
    const { fixtureValue, principalValue, workspaceId, postId, current, update } =
      await draftWithPost("blog-language-main-image");
    const path = `${postId}.mainImage.alt`;
    const listed = async () =>
      resultOf<{ items: ReadonlyArray<Record<string, unknown>> }>(
        await fixtureValue.application.listTranslations(
          principalValue,
          { workspaceId, language: "fr" },
          context,
        ),
      ).items.find((item) => item.path === path);

    expect(await listed()).toEqual({
      path,
      label: "Post main image description",
      owner: { kind: "post", postId },
      status: "missing",
      format: "plainText",
      defaultValue: "The open door",
    });

    const english = stored(await current(), postId);
    // An image description is text (spec #291 section 6, issue #374): a
    // French write may set it. The picture stays the same.
    await update(1, "fr-main-image", {
      post: {
        ...french,
        mainImage: { url: "/api/media/asset_open_day", alt: "La porte" },
      },
      language: "fr",
    });

    const after = stored(await current(), postId);
    expect(after.mainImage).toEqual(english.mainImage);
    expect(after.translations?.fr?.[path]).toEqual({
      value: "La porte",
      basis: "The open door",
    });
    expect(stored(languageView(await current(), "fr").definition, postId).mainImage).toEqual({
      url: "/api/media/asset_open_day",
      alt: "La porte",
    });
    expect(await listed()).toBeUndefined();
  });

  it("takes out the French main image description when an update without a language takes the main image out", async () => {
    const { postId, current, update } = await draftWithPost("blog-language-main-image-removed");
    const path = `${postId}.mainImage.alt`;
    await update(1, "fr", {
      post: {
        ...french,
        mainImage: { url: "/api/media/asset_open_day", alt: "La porte" },
      },
      language: "fr",
    });
    expect(stored(await current(), postId).translations?.fr?.[path]).toBeDefined();

    await update(2, "en", { post: { ...post, mainImage: null } });

    const after = stored(await current(), postId);
    expect(after.mainImage).toBeNull();
    expect(after.translations?.fr?.[path]).toBeUndefined();
    // The other French texts stay.
    expect(after.translations?.fr?.[`${postId}.title`]?.value).toBe(
      "Journée portes ouvertes",
    );
  });

  it("refuses a French main image description for a post with no main image, with a plain sentence", async () => {
    const { fixtureValue, principalValue, workspaceId, postId, current, update } =
      await draftWithPost("blog-language-no-main-image");
    await update(1, "en", { post: { ...post, mainImage: null } });
    const before = await current();

    for (const language of ["fr", undefined]) {
      await expect(
        fixtureValue.application.patchContent(
          principalValue,
          {
            workspaceId,
            expectedRevision: 2,
            idempotencyKey: `patch-no-main-image-${language ?? "en"}`,
            operations: [
              {
                op: "set" as const,
                field: `${postId}.mainImage.alt`,
                value: "Une porte",
                ...(language === undefined ? {} : { language }),
              },
            ],
          },
          context,
        ),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        reason: "content_field_not_editable",
        message:
          "This post has no main image, so it has no main image description. Add the main image first.",
      });
    }
    expect(await current()).toEqual(before);
  });

  it("does not bring back a stored French main image description when an update without a language adds a new main image", async () => {
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000376");
    const stored: SiteDefinition = {
      ...twoLanguages,
      blog: {
        ...twoLanguages.blog,
        posts: [
          {
            id: postId,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
            ...post,
            mainImage: null,
            translations: {
              fr: {
                [`${postId}.mainImage.alt`]: { value: "La vieille porte", basis: "The old door" },
                [`${postId}.title`]: { value: "Journée portes ouvertes", basis: post.title },
              },
            },
          },
        ],
      },
    };
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: stored,
    });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-orphan-main-image" },
        context,
      ),
    );

    await fixtureValue.application.updateBlogPost(
      principalValue,
      {
        workspaceId,
        expectedRevision: 0,
        idempotencyKey: "update-orphan-main-image",
        postId,
        post,
      },
      context,
    );

    const after = (
      await fixtureValue.workspaces.get(workspaceId)!.queries.getCurrent()
    ).definition.blog.posts.find(({ id }) => id === postId)!;
    expect(after.mainImage).toEqual(post.mainImage);
    expect(after.translations?.fr).toEqual({
      [`${postId}.title`]: { value: "Journée portes ouvertes", basis: post.title },
    });
    const listed = resultOf<{ items: ReadonlyArray<{ path: string; status: string }> }>(
      await fixtureValue.application.listTranslations(
        principalValue,
        { workspaceId, language: "fr" },
        context,
      ),
    ).items.find(({ path }) => path === `${postId}.mainImage.alt`);
    expect(listed?.status).toBe("missing");
  });

  it("refuses a French write that changes a shared field, and writes nothing", async () => {
    const { postId, current, update } = await draftWithPost("blog-language-03");
    const before = await current();

    // The main image description is translatable (#374), but the main image
    // itself is shared: taking it out in French is refused whole.
    for (const [suffix, changed] of [
      ["image", { ...french, mainImage: null }],
      [
        "share",
        { ...french, seo: { ...french.seo, shareImage: null } },
      ],
      ["languages", { ...french, languages: ["fr"] }],
    ] as const) {
      await expect(
        update(1, suffix, { post: changed, language: "fr" }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        reason: "post_shared_field_in_language",
      });
    }
    expect(await current()).toEqual(before);
  });

  it("starts a post in French only, and the French goes out of date when English is written", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-blog-language-04" },
        context,
      ),
    );
    const created = resultOf<{ postId: string; notice?: string }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-blog-language-04",
          post: french,
          language: "fr",
        },
        context,
      ),
    );
    // The post has no date, so the date notice follows (ADR-0077).
    expect(created.notice).toBe(
      'This post is shown in French only. To show it in English too, write its English text with foundry.blog.update without "language", and give "languages": ["en", "fr"] in the post. This post has no date, so its page and the blog list show none. To add one, send "publishedOn" as YYYY-MM-DD or YYYY-MM with foundry.blog.update.',
    );
    const current = () =>
      fixtureValue.workspaces
        .get(workspaceId)!
        .queries.getCurrent()
        .then(({ definition }) => definition);
    const createdPost = stored(await current(), created.postId);
    // The French translations are part of the post's first revision.
    expect(createdPost).toMatchObject({
      title: "Journée portes ouvertes",
      languages: ["fr"],
      revision: 1,
    });
    expect(createdPost.translations?.fr?.[`${created.postId}.title`]).toEqual({
      value: "Journée portes ouvertes",
      basis: "Journée portes ouvertes",
    });
    expect(
      translationWork(await current(), "fr").filter(
        ({ owner }) => owner.kind === "post" && owner.postId === created.postId,
      ),
    ).toEqual([]);
    expect(
      languageView(await current(), "en").definition.blog.posts.map(({ id }) => id),
    ).not.toContain(created.postId);

    await fixtureValue.application.updateBlogPost(
      principalValue,
      {
        workspaceId,
        expectedRevision: 1,
        idempotencyKey: "update-blog-language-04",
        postId: created.postId,
        post: { ...post, languages: ["en", "fr"] },
      },
      context,
    );

    const after = await current();
    // A list that names every site language is stored as no list (#398),
    // the same as pages. No list means every language, so the post is
    // shown in English and in French.
    expect("languages" in stored(after, created.postId)).toBe(false);
    for (const language of ["en", "fr"]) {
      expect(
        languageView(after, language).definition.blog.posts.map(({ id }) => id),
      ).toContain(created.postId);
    }
    expect(
      translationWork(after, "fr").find(
        ({ path }) => path === `${created.postId}.title`,
      ),
    ).toMatchObject({
      status: "outOfDate",
      defaultValue: "Spring open day",
      basis: "Journée portes ouvertes",
      value: "Journée portes ouvertes",
    });
    expect(
      languageView(after, "en").definition.blog.posts.map(({ id }) => id),
    ).toContain(created.postId);
  });

  it("stores the languages of foundry.blog.update by the page rule (#398)", async () => {
    const { current, postId, update } = await draftWithPost("blog-languages-rule");

    // Some languages: the list is stored as it is.
    await update(1, "some", { post: { ...post, languages: ["en"] } });
    expect(stored(await current(), postId).languages).toEqual(["en"]);

    // No list: the stored list is kept.
    await update(2, "none", { post });
    expect(stored(await current(), postId).languages).toEqual(["en"]);

    // Every site language: stored as no list, which means every language.
    await update(3, "every", { post: { ...post, languages: ["fr", "en"] } });
    const after = await current();
    expect("languages" in stored(after, postId)).toBe(false);
    for (const language of ["en", "fr"]) {
      expect(
        languageView(after, language).definition.blog.posts.map(({ id }) => id),
      ).toContain(postId);
    }
  });

  it("stores the languages of foundry.blog.create by the page rule (#398)", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-blog-create-languages" },
        context,
      ),
    );
    const current = () =>
      fixtureValue.workspaces
        .get(workspaceId)!
        .queries.getCurrent()
        .then(({ definition }) => definition);

    // Every site language: stored as no list, which means every language.
    const every = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-blog-languages-every",
          post: { ...post, languages: ["fr", "en"] },
        },
        context,
      ),
    );
    expect("languages" in stored(await current(), every.postId)).toBe(false);

    // French only: stored as it is.
    const frenchOnly = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 1,
          idempotencyKey: "create-blog-languages-french",
          post: { ...french, slug: "journee-portes-ouvertes", languages: ["fr"] },
          language: "fr",
        },
        context,
      ),
    );
    expect(stored(await current(), frenchOnly.postId).languages).toEqual(["fr"]);
  });

  it("refuses a French create that would show the post in English too, and writes nothing", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-blog-language-05" },
        context,
      ),
    );
    const current = () =>
      fixtureValue.workspaces.get(workspaceId)!.queries.getCurrent();
    const before = await current();

    // Shown in English, the post's English fields would hold French text.
    await expect(
      fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-blog-language-05-both",
          post: { ...french, languages: ["en", "fr"] },
          language: "fr",
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "post_shared_field_in_language",
    });
    expect(await current()).toEqual(before);

    // The one list the create makes anyway is accepted.
    const created = resultOf<{ postId: string }>(
      await fixtureValue.application.createBlogPost(
        principalValue,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-blog-language-05-french",
          post: { ...french, languages: ["fr"] },
          language: "fr",
        },
        context,
      ),
    );
    expect(stored((await current()).definition, created.postId).languages).toEqual([
      "fr",
    ]);
  });

  // The date shown on a post (#271, ADR-0077). The whole post is sent, so a
  // date left out is removed, and the answer says so.
  const noDateNotice =
    'This post has no date, so its page and the blog list show none. To add one, send "publishedOn" as YYYY-MM-DD or YYYY-MM with foundry.blog.update.';

  async function draftWithDatedPost(key: string) {
    const draft = await draftWithPost(key);
    await draft.update(1, "date", { post: { ...post, publishedOn: "2025-11-03" } });
    return draft;
  }

  it("stores the date a create sends, and reads it back", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-blog-date-01-dated" },
        context,
      ),
    );
    const created = resultOf<{ postId: string; notice?: string }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "create-blog-date-01-dated",
          post: { ...post, publishedOn: "2026-12" },
        },
        context,
      ),
    );
    const dated = await fixtureValue.workspaces.get(workspaceId)!.queries.getCurrent();
    expect(stored(dated.definition, created.postId).publishedOn).toBe("2026-12");
    expect(created.notice).toBeUndefined();
  });

  it("tells the agent when a created post has no date", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope], {
      siteDefinition: twoLanguages,
    });
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: "open-blog-date-02" },
        context,
      ),
    );
    const created = resultOf<{ postId: string; notice?: string }>(
      await fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        { workspaceId, expectedRevision: 0, idempotencyKey: "create-blog-date-02", post },
        context,
      ),
    );
    expect(created.notice).toBe(noDateNotice);
    // A post created with no date stays with no date.
    const after = await fixtureValue.workspaces.get(workspaceId)!.queries.getCurrent();
    expect("publishedOn" in stored(after.definition, created.postId)).toBe(false);
  });

  it("names the date an update removed, and gives the same sentence on a replay", async () => {
    const { postId, current, update } = await draftWithDatedPost("blog-date-03");
    expect(stored(await current(), postId).publishedOn).toBe("2025-11-03");
    const removed =
      'This update left out "publishedOn", so the date 2025-11-03 was removed from this post. To put it back, send "publishedOn": "2025-11-03" with foundry.blog.update.';

    const first = resultOf<{ notice?: string }>(await update(2, "no-date", { post }));
    expect(first.notice).toBe(removed);
    expect("publishedOn" in stored(await current(), postId)).toBe(false);
    const replayed = resultOf<{ notice?: string; replayed: boolean }>(
      await update(2, "no-date", { post }),
    );
    expect(replayed).toMatchObject({ replayed: true, notice: removed });
  });

  it("tells the agent when an updated post had no date and still has none", async () => {
    const { update } = await draftWithPost("blog-date-04");
    const updated = resultOf<{ notice?: string }>(await update(1, "no-date", { post }));
    expect(updated.notice).toBe(noDateNotice);
  });

  it("keeps the date in a French write, and refuses a French write that changes it", async () => {
    const { postId, current, update } = await draftWithDatedPost("blog-date-05");
    const before = await current();
    const refused = await update(2, "fr-date", {
      post: { ...french, publishedOn: "2026-01-01" },
      language: "fr",
    }).then(
      () => null,
      (error: unknown) => error as { code: string; reason: string; message: string },
    );
    expect(refused).toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "post_shared_field_in_language",
    });
    expect(refused?.message).toBe(
      'A write in fr changes only fr text. Change the main image, the share image, the date and the post\'s languages without "language".',
    );
    expect(await current()).toEqual(before);

    const written = resultOf<{ notice?: string }>(
      await update(2, "fr", { post: french, language: "fr" }),
    );
    expect(stored(await current(), postId).publishedOn).toBe("2025-11-03");
    expect(written.notice).toBeUndefined();
  });
});

/**
 * Issue #382: when MCP is refused because a language is not on, or because
 * the site changed since a draft started, the refusal says what to do in
 * plain words. Which writes are refused does not change; only the words do.
 */
describe("MCP refusals in plain words", () => {
  const frenchNotOn =
    "French is not on in the published site yet. Ask the owner to publish the language change.";
  const draftBaseOutdated =
    "The site changed since this draft started. Open a new draft with foundry.workspace.open and make the change there.";
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };
  const siteName = `${referenceSiteDefinition.site.id}.name`;
  const post = {
    slug: "spring-open-day",
    title: "Spring open day",
    excerpt: "What to expect on the day.",
    seo: {
      title: "Spring open day",
      description: "What to expect on the day.",
      keywords: ["events"],
      shareImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    },
    mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    body: createRichTextDocumentFromPlainText("Doors open at ten."),
  } as const;

  async function open(
    fixtureValue: ReturnType<typeof fixture>,
    key: string,
  ) {
    return resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        fixtureValue.activePrincipal,
        { expectedRevision: 0, idempotencyKey: key },
        context,
      ),
    ).workspaceId;
  }

  function patch(
    fixtureValue: ReturnType<typeof fixture>,
    workspaceId: ContentWorkspaceId,
    key: string,
    operation: object,
    expectedRevision = 0,
  ) {
    return fixtureValue.application.patchContent(
      fixtureValue.activePrincipal,
      {
        workspaceId,
        expectedRevision,
        idempotencyKey: key,
        operations: [operation as never],
      },
      context,
    );
  }

  it("names a language that is not on in the published site, and says who can turn it on", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const workspaceId = await open(fixtureValue, "open-not-on-0001");
    const refusal = {
      code: "VALIDATION_FAILED",
      reason: "translation_language_invalid",
      message: frenchNotOn,
    };

    await expect(
      patch(fixtureValue, workspaceId, "patch-not-on-0001", {
        op: "set",
        field: siteName,
        value: "Le site",
        language: "fr",
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      patch(fixtureValue, workspaceId, "patch-not-on-0002", {
        op: "clear_translation",
        field: siteName,
        language: "fr",
      }),
    ).rejects.toMatchObject(refusal);
    // A read is out of scope: the translation list keeps its own words.
    await expect(
      fixtureValue.application.listTranslations(
        fixtureValue.activePrincipal,
        { workspaceId, language: "fr" },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "translation_language_invalid",
      message:
        'This site holds no translations in fr. Read foundry://site for its languages; the default language is written without "language".',
    });
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-not-on-0001",
          post,
          language: "fr",
        },
        context,
      ),
    ).rejects.toMatchObject(refusal);
    await expect(
      fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-not-on-0001",
          title: "À propos",
          slug: "a-propos",
          startingLayout: "blank",
          languages: ["en", "fr"],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_language_unknown",
      message: frenchNotOn,
    });
    await expect(
      fixtureValue.application.createBlogPost(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "blog-not-on-0002",
          post: { ...post, languages: ["en", "fr"] },
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "schema_invalid",
      message: frenchNotOn,
    });
    await expect(
      fixtureValue.application.restructurePage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "restructure-not-on-0001",
          pageId: homePage(referenceSiteDefinition).id,
          operations: [
            { op: "hide_in", sectionId: "section_proof", language: "fr" },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_section_language_unknown",
      message: frenchNotOn,
    });
    // Nothing was written.
    expect(
      (await fixtureValue.workspaces.get(workspaceId)!.queries.getCurrent())
        .revision,
    ).toBe(0);
  });

  it("does not repeat a language tag it cannot name, and keeps the other words", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const workspaceId = await open(fixtureValue, "open-not-on-0002");

    // `zz` has the shape of a language tag, but no language has that tag.
    // `FR` and `fr-ca` name a language, but they are not in the stored form,
    // so they are not named either (#424).
    for (const [key, language] of [
      ["patch-not-on-0003", "zz"],
      ["patch-not-on-0005", "FR"],
      ["patch-not-on-0006", "fr-ca"],
    ] as const) {
      await expect(
        patch(fixtureValue, workspaceId, key, {
          op: "set",
          field: siteName,
          value: "Text",
          language,
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        reason: "translation_language_invalid",
        message:
          "That language is not on in the published site yet. Ask the owner to publish the language change.",
      });
    }
    // The default language is on: it is written without "language".
    await expect(
      patch(fixtureValue, workspaceId, "patch-not-on-0004", {
        op: "clear_translation",
        field: siteName,
        language: "en",
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "translation_language_invalid",
      message:
        'This site holds no translations in en. Read foundry://site for its languages; the default language is written without "language".',
    });
    // A list that names a language twice is a different fault.
    await expect(
      fixtureValue.application.createPage(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "page-not-on-0002",
          title: "About",
          slug: "about-twice",
          startingLayout: "blank",
          languages: ["en", "en"],
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      reason: "page_language_unknown",
      message: "Name one or more of this site's languages, each once.",
    });
  });

  it("lets a new draft write French after the language publish, and tells an older draft to start again", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const olderDraft = await open(fixtureValue, "open-publish-0001");
    await patch(fixtureValue, olderDraft, "patch-publish-0001", {
      op: "set",
      field: siteName,
      value: "Studio before the publish",
    });

    // The Owner publishes French, and the deployment goes live.
    fixtureValue.install({
      siteDefinition: twoLanguages,
      productionBase: "b".repeat(40),
    });

    // A new draft starts from the installed site, which has French.
    const newDraft = await open(fixtureValue, "open-publish-0002");
    await expect(
      patch(fixtureValue, newDraft, "patch-publish-0002", {
        op: "set",
        field: siteName,
        value: "Le site",
        language: "fr",
      }),
    ).resolves.toMatchObject({ result: { revision: 1 } });
    expect(
      languageView(
        (await fixtureValue.workspaces.get(newDraft)!.queries.getCurrent())
          .definition,
        "fr",
      ).definition.site.name,
    ).toBe("Le site");

    // The older draft is refused exactly as before; only the words are new.
    const refusal = {
      code: "STALE_REVISION",
      reason: "draft_base_outdated",
      message: draftBaseOutdated,
      latestRevision: 1,
      conflictResource: `foundry://workspaces/${olderDraft}/revisions/1`,
    };
    await expect(
      patch(
        fixtureValue,
        olderDraft,
        "patch-publish-0003",
        { op: "set", field: siteName, value: "Studio after the publish" },
        1,
      ),
    ).rejects.toMatchObject(refusal);
    await expect(
      patch(
        fixtureValue,
        olderDraft,
        "patch-publish-0003",
        { op: "set", field: siteName, value: "Studio after the publish" },
        1,
      ),
    ).rejects.toMatchObject({ ...refusal, replayed: true });
    // The older draft keeps its content.
    const kept = await fixtureValue.workspaces
      .get(olderDraft)!
      .queries.getCurrent();
    expect(kept.revision).toBe(1);
    expect(kept.definition.site.name).toBe("Studio before the publish");

    // An ordinary revision conflict keeps its own words and no reason.
    await expect(
      patch(fixtureValue, newDraft, "patch-publish-0004", {
        op: "set",
        field: siteName,
        value: "Late",
      }),
    ).rejects.toMatchObject({
      code: "STALE_REVISION",
      reason: null,
      message: "The workspace revision changed.",
      latestRevision: 1,
    });
  });

  // The editor's field check refuses a blank required English text (#487).
  // The content patch keeps its own answer: the batch save refuses the
  // whole patch, the MCP error is the general validation sentence
  // (mcp-read.ts), and the draft does not change.
  it("refuses a blank English site name in a content patch, with the other edit in it", async () => {
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const workspaceId = await open(fixtureValue, "open-blank-name-0001");
    const footer = `${referenceSiteDefinition.site.id}.footer`;

    await expect(
      fixtureValue.application.patchContent(
        fixtureValue.activePrincipal,
        {
          workspaceId,
          expectedRevision: 0,
          idempotencyKey: "patch-blank-name-0001",
          operations: [
            { op: "set", field: siteName, value: "" },
            { op: "set", field: footer, value: "A new footer" },
          ] as never,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      message: "The draft command failed validation.",
    });
    const kept = await fixtureValue.workspaces
      .get(workspaceId)!
      .queries.getCurrent();
    expect(kept.revision).toBe(0);
    expect(kept.definition.site.name).toBe(referenceSiteDefinition.site.name);
    expect(kept.definition.site.footer).toBe(referenceSiteDefinition.site.footer);
  });
});

describe("an MCP write on a stored draft in the pre-1.7.0 home shape (#481)", () => {
  // A stored draft in the old `home` shape, with the current schema, renderer
  // and production base, has no `pages` list. Each tool below read the pages
  // of such a draft before the draft write's own shape check, and failed with
  // a TypeError (TEMPORARILY_UNAVAILABLE). Each must give the existing stale
  // answer instead, and write nothing: no revision, no photo, no preview.
  const twoLanguages: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
  };

  /** The definition in the shape it was stored in before 1.7.0. */
  function olderShape(definition: SiteDefinition): SiteDefinition {
    const { pages: _pages, ...rest } = structuredClone(definition);
    const { slug: _slug, title: _title, ...home } = homePage(definition);
    return { ...rest, home } as unknown as SiteDefinition;
  }

  /**
   * A fixture whose draft holds the old shape as its revision 0. The
   * workspace is opened as usual, then its stored revisions are replaced by a
   * store that holds only the old-shape draft.
   */
  async function oldShapeDraft(
    key: string,
    scopes: ReadonlyArray<string> = [mcpInitialScope, mcpContentDraftScope],
    siteDefinition: SiteDefinition = referenceSiteDefinition,
  ) {
    const fixtureValue = fixture(scopes, { siteDefinition });
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: `open-${key}` },
        context,
      ),
    );
    const actorId = createContentActorId("mcp-agent-55");
    const application = createContentRevisionApplication({
      siteDefinition,
      initialDefinition: olderShape(siteDefinition),
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId,
      rendererVersion,
      productionBase,
      now: () => now,
    });
    await application.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: `create-${key}-old-shape`,
    });
    fixtureValue.workspaces.set(workspaceId, application);
    return { fixtureValue, principalValue, workspaceId, application };
  }

  async function expectStaleAndNothingWritten(
    opened: Awaited<ReturnType<typeof oldShapeDraft>>,
    attempt: Promise<unknown>,
  ) {
    await expect(attempt).rejects.toMatchObject({
      code: "STALE_REVISION",
      reason: mcpDraftBaseOutdatedReason,
    });
    expect((await opened.application.queries.getCurrent()).revision).toBe(0);
    expect(opened.fixtureValue.placements).toEqual([]);
    expect(opened.fixtureValue.previewScopesEvaluated).toEqual([]);
  }

  it("refuses foundry.content.patch as stale", async () => {
    const opened = await oldShapeDraft("old-shape-content-patch");

    await expectStaleAndNothingWritten(
      opened,
      opened.fixtureValue.application.patchContent(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-content-patch-1",
          operations: [
            { op: "set", field: "section_hero.title", value: "New words" },
          ],
        },
        context,
      ),
    );
  });

  it("refuses foundry.design.patch as stale", async () => {
    const opened = await oldShapeDraft("old-shape-design-patch", [
      mcpInitialScope,
      mcpDesignDraftScope,
    ]);

    await expectStaleAndNothingWritten(
      opened,
      opened.fixtureValue.application.patchDesign(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-design-patch-1",
          operations: [{ op: "set_token", token: "colour.accent", value: "clay" }],
        },
        context,
      ),
    );
  });

  it("refuses foundry.blog.create in another language as stale", async () => {
    const opened = await oldShapeDraft(
      "old-shape-blog-create",
      undefined,
      twoLanguages,
    );

    await expectStaleAndNothingWritten(
      opened,
      opened.fixtureValue.application.createBlogPost(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-blog-create-1",
          language: "fr",
          post: {
            slug: "journee-portes-ouvertes",
            title: "Journée portes ouvertes",
            excerpt: "Ce qui vous attend.",
            seo: {
              title: "Journée portes ouvertes",
              description: "Ce qui vous attend.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("Ouverture à dix heures."),
          },
        },
        context,
      ),
    );
  });

  it("refuses foundry.blog.update in another language as stale", async () => {
    const opened = await oldShapeDraft(
      "old-shape-blog-update",
      undefined,
      twoLanguages,
    );

    await expectStaleAndNothingWritten(
      opened,
      opened.fixtureValue.application.updateBlogPost(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-blog-update-1",
          postId: "0b7f3c1e-5d2a-4c8b-9e6f-1a2b3c4d5e6f",
          language: "fr",
          post: {
            slug: "journee-portes-ouvertes",
            title: "Journée portes ouvertes",
            excerpt: "Ce qui vous attend.",
            seo: {
              title: "Journée portes ouvertes",
              description: "Ce qui vous attend.",
              keywords: [],
              shareImage: null,
            },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("Ouverture à dix heures."),
          },
        },
        context,
      ),
    );
  });

  it("refuses foundry.media.place as stale before the photo store is written", async () => {
    const opened = await oldShapeDraft("old-shape-media-place");
    const place = () =>
      opened.fixtureValue.application.placeMedia(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-media-place-1",
          pageId: "page_home",
          slot: "hero",
          assetId: "asset_open_day",
        },
        context,
      );

    await expectStaleAndNothingWritten(opened, place());
    expect(opened.fixtureValue.mediaCalls).not.toContain("placeMediaOccurrence");
    // A retry with the same key replays the recorded refusal. It does not
    // read the pages of the draft again.
    await expectStaleAndNothingWritten(opened, place());
    expect(opened.fixtureValue.mediaCalls).not.toContain("placeMediaOccurrence");
  });

  it("answers the replay of an earlier foundry.media.place from its own revision when the draft now has the old shape", async () => {
    // A replay of a placement that succeeded must give back that success. A
    // stale answer would tell the agent to place the photo again with a new
    // key. The replay names the placed photo from the revision the placement
    // saved, which has the current shape, and not from the current draft.
    const fixtureValue = fixture([mcpInitialScope, mcpContentDraftScope]);
    const principalValue = fixtureValue.activePrincipal;
    const { workspaceId } = resultOf<{ workspaceId: ContentWorkspaceId }>(
      await fixtureValue.application.openWorkspace(
        principalValue,
        { expectedRevision: 0, idempotencyKey: "open-old-shape-replay" },
        context,
      ),
    );
    const request = {
      workspaceId,
      expectedRevision: 0,
      idempotencyKey: "old-shape-media-replay-1",
      pageId: homePage(referenceSiteDefinition).id,
      slot: "hero",
      assetId: "asset_open_day",
    } as const;
    const placed = resultOf<Record<string, unknown>>(
      await fixtureValue.application.placeMedia(principalValue, request, context),
    );
    const placements = [...fixtureValue.placements];
    const audit = [...fixtureValue.audit];
    const auditEvents = [...fixtureValue.auditEvents];
    const failureEvents = [...fixtureValue.failureEvents];
    // The revision the replay names is still stored. Only the current draft
    // is read in the old shape.
    const placedDraft = fixtureValue.workspaces.get(workspaceId)!;
    const placedCurrent = await placedDraft.queries.getCurrent();
    fixtureValue.workspaces.set(workspaceId, {
      ...placedDraft,
      queries: {
        ...placedDraft.queries,
        async getCurrent() {
          return {
            ...placedCurrent,
            definition: olderShape(placedCurrent.definition),
          };
        },
      },
    });

    const replayed = resultOf<Record<string, unknown>>(
      await fixtureValue.application.placeMedia(principalValue, request, context),
    );

    expect(replayed).toMatchObject({
      replayed: true,
      revision: placed.revision,
      occurrenceId: placed.occurrenceId,
    });
    expect(fixtureValue.placements).toEqual(placements);
    // The replay writes only what every replay of a success writes: one more
    // on the receipt's replay count, and one "allowed" audit row.
    expect([...fixtureValue.replayCounts.values()]).toEqual([1]);
    expect(fixtureValue.audit).toEqual([...audit, "foundry.media.place:allowed"]);
    expect(fixtureValue.auditEvents).toEqual(auditEvents);
    expect(fixtureValue.failureEvents).toEqual(failureEvents);
  });

  it("refuses foundry.preview.prepare as stale and prepares no preview", async () => {
    const opened = await oldShapeDraft("old-shape-preview");

    await expectStaleAndNothingWritten(
      opened,
      opened.fixtureValue.application.preparePreview(
        opened.principalValue,
        {
          workspaceId: opened.workspaceId,
          expectedRevision: 0,
          idempotencyKey: "old-shape-preview-1",
        },
        context,
      ),
    );
  });
});
