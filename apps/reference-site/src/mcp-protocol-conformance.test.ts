import { describe, expect, it } from "vitest";
import {
  registerSchema,
  unregisterSchema,
  validate as validateSchema,
  type SchemaObject,
} from "@hyperjump/json-schema/draft-2020-12";

import {
  McpReadError,
  mcpAnalyticsReadScope,
  mcpCampaignDraftScope,
  mcpCampaignTestScope,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpInitialScope,
  mcpPublicationPublishScope,
  mcpPublicationScheduleScope,
  type McpConnectionPrincipal,
} from "@humber-foundry/application";
import {
  createRichTextDocumentFromPlainText,
  homePage,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import { createRequestExecutionContext } from "./mcp-http-support";
import { createMcpProtocolRuntime } from "./mcp-protocol-runtime";
import {
  createMcpToolRegistry,
  type McpReadApplication,
} from "./mcp-tool-registry";

const observedAt = "2026-08-07T12:00:00.000Z";
const workspaceId = "workspace_conformance";
const campaignId = "11111111-1111-4111-8111-111111111111";
const idempotencyKey = "22222222-2222-4222-8222-222222222222";
const approvalId = `approval_${"a".repeat(32)}`;
const scheduleId = "schedule_0123abcd-4567-89ab-cdef-0123456789ab";
const contentHash = "a".repeat(64);
const pageId = "page_0123456789abcdef0123";
const previewArtifact = "b".repeat(64);
const productionBase = `git:${"a".repeat(40)}@content:${"b".repeat(64)}`;

function envelope(result: unknown) {
  return {
    contractVersion: "foundry.mcp.v1",
    invocationId: "invocation-real-emission",
    result,
    meta: { replayed: false, observedAt },
  };
}

const draftResult = {
  workspaceId,
  revision: 1,
  contentHash,
  schemaVersion: referenceSiteDefinition.schemaVersion,
  validation: { valid: true, issues: [] },
};
const canonicalRevision = {
  ...draftResult,
  definition: referenceSiteDefinition,
  rendererVersion: "renderer-conformance",
  productionBase,
  createdAt: observedAt,
  createdBy: "mcp-agent-conformance",
};

const pageResult = { ...draftResult, replayed: false, previewArtifact };

const mediaAsset = {
  assetId: "asset_conformance",
  mediaPath: "/api/media/asset_conformance",
  fileName: "conformance.jpg",
  contentType: "image/jpeg",
  byteLength: 2_048,
  width: 1_200,
  height: 800,
  createdAt: observedAt,
};

const results: Record<string, unknown> = {
  "foundry.site.get": {
    siteId: referenceSiteDefinition.site.id,
    displayName: referenceSiteDefinition.site.name,
    canonicalUrl: "https://foundry.example",
    locale: "en-CA",
    timeZone: "America/Vancouver",
    schemaVersion: referenceSiteDefinition.schemaVersion,
    liveRelease: null,
    languages: ["en", "fr"],
    defaultLanguage: "en",
    addressMode: "prefixed",
    language: "fr",
    translationCounts: [
      {
        kind: "page",
        contentId: homePage(referenceSiteDefinition).id,
        missing: 2,
        outOfDate: 1,
      },
    ],
  },
  "foundry.content.list": { items: [], nextCursor: null },
  "foundry.content.get": {
    kind: "page",
    contentId: homePage(referenceSiteDefinition).id,
    revision: 1,
    contentHash,
    liveGitSha: "a".repeat(40),
    lastModified: observedAt,
    document: homePage(referenceSiteDefinition),
  },
  "foundry.workspace.open": { ...draftResult, replayed: false },
  "foundry.workspace.get": {
    workspaceId,
    manifest: {
      siteId: referenceSiteDefinition.site.id,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      rendererVersion: "renderer-conformance",
      productionBase,
    },
    base: { ...canonicalRevision, revision: 0 },
    current: canonicalRevision,
    state: {
      status: "draft",
      baseRevision: 0,
      currentRevision: 1,
      contentHash,
    },
  },
  "foundry.translation.list": {
    workspaceId,
    revision: 1,
    language: "fr",
    items: [
      {
        path: "section_hero.title",
        label: "Hero title",
        owner: { kind: "page", pageId: homePage(referenceSiteDefinition).id },
        status: "outOfDate",
        format: "plainText",
        defaultValue: "A new title",
        basis: "An old title",
        value: "Un titre",
      },
      {
        path: "section_contact.body",
        label: "Contact text",
        owner: { kind: "page", pageId: homePage(referenceSiteDefinition).id },
        status: "missing",
        format: "richText",
        defaultValue: createRichTextDocumentFromPlainText("Write to us."),
      },
    ],
  },
  "foundry.content.patch": {
    ...draftResult,
    replayed: false,
    previewArtifact,
  },
  "foundry.page.create": { ...pageResult, pageId },
  "foundry.page.rename": { ...pageResult, pageId },
  "foundry.page.duplicate": { ...pageResult, pageId },
  "foundry.page.delete": { ...pageResult, pageId },
  "foundry.page.restructure": { ...pageResult, pageId },
  "foundry.section.list": {
    sections: [
      {
        sectionType: "hero",
        label: "Hero",
        variants: [
          {
            value: "editorial",
            label: "Left aligned",
            description: "Title and buttons sit against the left margin.",
          },
        ],
        fields: [
          {
            name: "title",
            label: "Title",
            format: "plainText",
            path: "<sectionId>.title",
          },
        ],
      },
    ],
  },
  "foundry.media.list": { items: [mediaAsset], nextCursor: null },
  "foundry.media.upload": mediaAsset,
  "foundry.media.place": {
    ...draftResult,
    replayed: false,
    previewArtifact,
    occurrenceId: "occurrence_home_hero",
  },
  "foundry.design.patch": {
    ...draftResult,
    replayed: false,
    previewArtifact,
  },
  "foundry.preview.prepare": {
    ...draftResult,
    previewId: "preview-conformance",
    previewArtifact,
    approvalStatus: "pending_human_review",
    replayed: false,
    humanReviewUrl: "https://foundry.example/dash/review/preview-conformance",
  },
  "foundry.publication.request": {
    operationId: `publish_${"b".repeat(32)}`,
    state: "requested",
    replayed: false,
  },
  "foundry.publication.schedule": {
    operationId: scheduleId,
    state: "scheduled",
    replayed: false,
  },
  "foundry.publication.status": {
    operationId: `publish_${"b".repeat(32)}`,
    state: "committed",
    replayed: false,
  },
  "foundry.publication.cancel": {
    operationId: scheduleId,
    state: "cancelled",
    replayed: false,
  },
  "foundry.campaign.create": {
    campaignId,
    version: 1,
    lifecycleState: "draft",
    revisionNumber: 1,
    provenance: { kind: "standalone" },
    replayed: false,
  },
  "foundry.campaign.edit": {
    campaignId,
    version: 2,
    lifecycleState: "draft",
    revisionNumber: 2,
    provenance: { kind: "standalone" },
    replayed: false,
  },
  "foundry.campaign.get": {
    language: "fr",
    languages: { default: "en", available: ["en", "fr"] },
    missingFields: ["emailContent"],
    campaignId,
    version: 1,
    lifecycleState: "draft",
    revisionNumber: 1,
    provenance: { kind: "standalone" },
    subject: "Public campaign copy",
    previewText: "A safe preview",
    // Filled rather than null, so the emission proves the image shape
    // validates and not only the absent case.
    headerImage: { url: "https://example.test/header.png", alt: "A header" },
    shareImage: { url: "https://example.test/card.png", alt: "A card" },
    callToAction: { label: "Read", href: "/blog/update" },
    emailContent: { version: "1.0.0", type: "document", children: [] },
    schemaVersion: referenceSiteDefinition.schemaVersion,
    rendererVersion: "renderer-conformance",
    createdAt: observedAt,
  },
  "foundry.campaign.request_test": {
    executionId: "33333333-3333-4333-8333-333333333333",
    state: "accepted",
    replayed: false,
  },
  "foundry.campaign.test_readiness": {
    state: "ready",
    testDeliveryReady: true,
    provider: "configured-provider",
    configurationFingerprint: "c".repeat(64),
    ownershipEvidenceId: "ownership-conformance",
    acceptedAt: observedAt,
  },
  "foundry.campaign.list": {
    campaigns: [
      {
        campaignId,
        version: 1,
        lifecycleState: "draft",
        subject: "Public campaign copy",
        createdAt: observedAt,
        updatedAt: observedAt,
      },
    ],
  },
  "foundry.campaign.status": {
    campaignId,
    version: 1,
    lifecycleState: "draft",
    ownerApproval: { state: "active", approvedAt: observedAt },
    sendSchedule: {
      state: "active",
      sendAt: "2026-09-01T17:00:00.000Z",
      reportingTimeZone: "America/Vancouver",
    },
    send: {
      state: "sent",
      attempt: 1,
      recipientCount: 12,
      recipientCountByLanguage: { en: 8, fr: 4 },
      reason: null,
      updatedAt: observedAt,
    },
    scheduleRequest: null,
  },
  "foundry.campaign.schedule_request": {
    requestId: "schedule_request_conformance",
    campaignId,
    sendAt: "2026-09-01T17:00:00.000Z",
    reportingTimeZone: "America/Vancouver",
    state: "pending_human_approval",
  },
  "foundry.analytics.read": {
    view: "overview",
    data: {
      schemaVersion: "foundry.analytics.v1",
      siteId: referenceSiteDefinition.site.id,
    },
  },
};

const campaignInput = {
  idempotencyKey,
  subject: "Public campaign copy",
  previewText: "A safe preview",
  callToAction: { label: "Read", href: "/blog/update" },
  emailContent: { version: "1.0.0", type: "document", children: [] },
};
const inputs: Record<string, unknown> = {
  "foundry.site.get": { language: "fr" },
  "foundry.content.list": { kind: null, limit: 10, cursor: null },
  "foundry.content.get": {
    kind: "page",
    contentId: homePage(referenceSiteDefinition).id,
  },
  "foundry.workspace.open": { expectedRevision: 0, idempotencyKey },
  "foundry.workspace.get": { workspaceId },
  "foundry.translation.list": { workspaceId, language: "fr" },
  "foundry.content.patch": {
    workspaceId,
    expectedRevision: 0,
    idempotencyKey,
    operations: [
      {
        op: "set",
        field: `${referenceSiteDefinition.site.id}.name`,
        value: "Updated public site name",
      },
    ],
  },
  "foundry.page.create": {
    workspaceId,
    expectedRevision: 0,
    idempotencyKey,
    title: "About us",
    slug: "about-us",
    startingLayout: "introduction",
  },
  "foundry.page.rename": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
    pageId,
    title: "Our approach",
    slug: "our-approach",
  },
  "foundry.page.duplicate": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
    pageId,
    title: "Our approach in detail",
    slug: "our-approach-in-detail",
  },
  "foundry.page.delete": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
    pageId,
  },
  "foundry.page.restructure": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
    pageId,
    operations: [{ op: "add", sectionType: "proof", position: 0 }],
  },
  "foundry.section.list": {},
  "foundry.media.list": { limit: 10, cursor: null },
  "foundry.media.upload": {
    fileName: "conformance.jpg",
    bytesBase64: "/9j/4AAQ",
    idempotencyKey,
  },
  "foundry.media.place": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
    pageId,
    slot: "hero",
    assetId: "asset_conformance",
  },
  "foundry.design.patch": {
    workspaceId,
    expectedRevision: 0,
    idempotencyKey,
    operations: [
      { op: "set_token", token: "typography.heading", value: "editorial" },
    ],
  },
  "foundry.preview.prepare": {
    workspaceId,
    expectedRevision: 1,
    idempotencyKey,
  },
  "foundry.publication.request": {
    workspaceId,
    revision: 1,
    approvalId,
    idempotencyKey,
  },
  "foundry.publication.schedule": {
    workspaceId,
    revision: 1,
    approvalId,
    publishAt: "2026-08-08T12:00:00Z",
    reportingTimeZone: "America/Vancouver",
    idempotencyKey,
  },
  "foundry.publication.status": {
    workspaceId,
    revision: 1,
    operationId: `publish_${"b".repeat(32)}`,
  },
  "foundry.publication.cancel": {
    workspaceId,
    revision: 1,
    scheduleId,
    idempotencyKey,
  },
  "foundry.campaign.create": campaignInput,
  "foundry.campaign.edit": {
    ...campaignInput,
    campaignId,
    expectedVersion: 1,
  },
  "foundry.campaign.get": { campaignId },
  "foundry.campaign.request_test": { campaignId, idempotencyKey },
  "foundry.campaign.test_readiness": { campaignId },
  "foundry.campaign.list": {},
  "foundry.campaign.status": { campaignId },
  "foundry.campaign.schedule_request": {
    campaignId,
    sendAt: "2026-09-01T17:00:00.000Z",
    reportingTimeZone: "America/Vancouver",
    idempotencyKey,
  },
  "foundry.analytics.read": {
    view: "overview",
    range: { fromLocalDate: "2026-07-10", toLocalDate: "2026-08-06" },
    limit: null,
  },
};

describe("MCP protocol-wrapper emission conformance", () => {
  it("independently validates protocol-wrapper success and business-error emissions for all 36 descriptors", async () => {
    let failingTool: string | null = null;
    const emit = (name: string) => async () => {
      if (failingTool === name) {
        throw new McpReadError(
          "OBJECT_NOT_FOUND",
          "PRIVATE-IDENTITY-PROVIDER-CANARY",
        );
      }
      return envelope(results[name]);
    };
    const application = {
      getSite: emit("foundry.site.get"),
      listContent: emit("foundry.content.list"),
      getContent: emit("foundry.content.get"),
      openWorkspace: emit("foundry.workspace.open"),
      getWorkspace: emit("foundry.workspace.get"),
      listTranslations: emit("foundry.translation.list"),
      patchContent: emit("foundry.content.patch"),
      createPage: emit("foundry.page.create"),
      renamePage: emit("foundry.page.rename"),
      duplicatePage: emit("foundry.page.duplicate"),
      deletePage: emit("foundry.page.delete"),
      restructurePage: emit("foundry.page.restructure"),
      listSectionTypes: emit("foundry.section.list"),
      listMedia: emit("foundry.media.list"),
      uploadMedia: emit("foundry.media.upload"),
      placeMedia: emit("foundry.media.place"),
      patchDesign: emit("foundry.design.patch"),
      preparePreview: emit("foundry.preview.prepare"),
      requestPublication: emit("foundry.publication.request"),
      schedulePublication: emit("foundry.publication.schedule"),
      publicationStatus: emit("foundry.publication.status"),
      cancelPublicationSchedule: emit("foundry.publication.cancel"),
      createCampaign: emit("foundry.campaign.create"),
      editCampaign: emit("foundry.campaign.edit"),
      getCampaign: emit("foundry.campaign.get"),
      requestTest: emit("foundry.campaign.request_test"),
      testReadiness: emit("foundry.campaign.test_readiness"),
      listCampaigns: emit("foundry.campaign.list"),
      campaignStatus: emit("foundry.campaign.status"),
      requestSchedule: emit("foundry.campaign.schedule_request"),
      readAnalytics: emit("foundry.analytics.read"),
    } as unknown as McpReadApplication;
    const principal: McpConnectionPrincipal = {
      connectionId: "connection-protocol-conformance",
      actorId: "actor-protocol-conformance",
      clientId: "https://client.example/protocol-conformance.json",
      siteId: referenceSiteDefinition.site.id,
      scopes: [
        mcpInitialScope,
        mcpContentDraftScope,
        mcpDesignDraftScope,
        mcpPublicationPublishScope,
        mcpPublicationScheduleScope,
        mcpCampaignDraftScope,
        mcpCampaignTestScope,
        mcpAnalyticsReadScope,
      ],
    };
    const registry = createMcpToolRegistry(application);
    const protocol = createMcpProtocolRuntime({
      canonicalOrigin: "https://foundry.example",
      siteId: principal.siteId,
      siteName: "Foundry",
      store: {
        async consumeRateLimit() {
          return true;
        },
      },
      readApplication: application,
      cursors: {
        async encode() {
          return "unused";
        },
        async decode() {
          throw new Error("unused");
        },
      },
      now: () => new Date(observedAt),
    });
    async function call(name: string) {
      const execution = createRequestExecutionContext(5_000, () => {});
      try {
        const response = await protocol.handle(
          new Request("https://foundry.example/api/foundry-mcp", {
            method: "POST",
            headers: {
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
              "mcp-protocol-version": "2025-11-25",
              "mcp-session-id": "session-protocol-conformance",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: `call:${name}`,
              method: "tools/call",
              params: { name, arguments: inputs[name] },
            }),
          }),
          async () => ({
            principal,
            sessionState: "valid",
            async issueSessionId() {
              return "unused";
            },
          }),
          execution.context,
        );
        const body = (await response.json()) as {
          result: { isError: boolean; structuredContent: unknown };
        };
        return body.result;
      } finally {
        execution.dispose();
      }
    }

    for (const descriptor of registry.list(principal)) {
      const uri = `https://conformance.foundry.invalid/emission/${descriptor.name}`;
      registerSchema(
        JSON.parse(JSON.stringify(descriptor.outputSchema)) as SchemaObject,
        uri,
        "https://json-schema.org/draft/2020-12/schema",
      );
      try {
        failingTool = null;
        const success = await call(descriptor.name);
        expect(success.isError, descriptor.name).toBe(false);
        expect(
          (await validateSchema(uri, success.structuredContent as never)).valid,
          `${descriptor.name} success`,
        ).toBe(true);

        failingTool = descriptor.name;
        const failure = await call(descriptor.name);
        expect(failure.isError, descriptor.name).toBe(true);
        expect(
          (await validateSchema(uri, failure.structuredContent as never)).valid,
          `${descriptor.name} error`,
        ).toBe(true);
        expect(JSON.stringify(failure)).not.toContain(
          "PRIVATE-IDENTITY-PROVIDER-CANARY",
        );
      } finally {
        unregisterSchema(uri);
      }
    }
  });
});
