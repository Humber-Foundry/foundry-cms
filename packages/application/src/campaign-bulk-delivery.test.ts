import { describe, expect, it, vi } from "vitest";

import {
  createRichTextDocumentFromPlainText,
  createSiteId,
} from "@humber-foundry/site-definition";

import { createInMemoryCampaignBulkStateStore } from "./in-memory-campaign-bulk-state-store";
import {
  bulkSendRetryCanHelp,
  campaignBulkStateReport,
  CampaignBulkDeliveryError,
  createCampaignBulkDeliveryApplication,
  type CampaignBulkAudienceRecipient,
  type CampaignBulkArtifactPublisher,
  type CampaignBulkAuditEvent,
  type CampaignBulkDeliveryAdapter,
  type CampaignBulkProviderRequest,
  type CampaignBulkSendOperation,
  type CampaignBulkSource,
} from "./campaign-bulk-delivery";
import { renderCampaignRevision } from "./campaign-renderer";
import {
  campaignChannelNotConfigured,
  configuredCampaignChannel,
  createCampaignId,
  createCampaignRevisionId,
  type CampaignActor,
} from "./campaign";

const siteId = createSiteId("site_reference");
const bulkChannelConfiguration = configuredCampaignChannel({
  senderIdentityId: "sender_primary",
  complianceFooter: {
    version: "footer-v1",
    content: "Foundry test footer.",
    unsubscribePlaceholder:
      "https://example.test/newsletter/unsubscribe" +
      "?token={{foundry.unsubscribe.token}}",
  },
  audienceDefinition: {
    id: "canonical-consent-and-suppression",
    version: 1,
  },
});
const campaignId = createCampaignId("00000000-0000-4000-8000-000000000052");
const revisionId = createCampaignRevisionId(
  "00000000-0000-4000-8000-000000000053",
);
const testExecutionId = "00000000-0000-4000-8000-000000000054";
const owner: CampaignActor = {
  binding: { issuer: "https://access.example", subject: "owner" },
  email: "owner@example.com",
  nonce: "owner-nonce",
};
const editor: CampaignActor = {
  binding: { issuer: "https://access.example", subject: "editor" },
  email: "editor@example.com",
  nonce: "editor-nonce",
};

async function source(): Promise<CampaignBulkSource> {
  const value: CampaignBulkSource = {
    campaign: {
      id: campaignId,
      siteId,
      lifecycleState: "draft",
      currentRevisionId: revisionId,
      version: 1,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
    },
    revision: {
      id: revisionId,
      siteId,
      campaignId,
      revisionNumber: 1,
      provenance: { kind: "standalone" },
      subject: "Exact tested update",
      previewText: "The exact tested message.",
      headerImage: null,
      shareImage: null,
      callToAction: {
        label: "Read",
        href: "https://example.test/read",
      },
      emailContent: createRichTextDocumentFromPlainText("Exact body"),
      senderIdentityId: "sender_primary",
      complianceFooter: {
        version: "footer-v1",
        content: "Compliance footer",
        unsubscribePlaceholder:
          "https://example.test/unsubscribe?token={{foundry.unsubscribe.token}}",
      },
      audienceDefinition: {
        id: "canonical-consent-and-suppression",
        version: 1,
      },
      schemaVersion: "1.8.0",
      rendererVersion: "1".repeat(40),
      createdAt: "2026-08-01T00:00:00.000Z",
      createdByActorId: "membership-editor",
    },
    evidence: {
      executionId: testExecutionId,
      campaignId,
      campaignRevisionId: revisionId,
      campaignFingerprint: "2".repeat(64),
      htmlFingerprint: "3".repeat(64),
      textFingerprint: "4".repeat(64),
      senderFingerprint: "5".repeat(64),
      audienceDefinitionFingerprint: "6".repeat(64),
      complianceFingerprint: "7".repeat(64),
      providerConfigurationFingerprint: "8".repeat(64),
      recipientSetFingerprint: "9".repeat(64),
      providerCampaignId: "brevo-test-52",
      providerMessageId: "brevo-message-52",
      providerReceiptHash: "a".repeat(64),
      acceptedAt: "2026-08-01T00:01:00.000Z",
    },
    confirmation: {
      executionId: testExecutionId,
      siteId,
      ownerActorId: "membership-owner",
      requestId: "confirm-test-receipt-52",
      confirmedAt: "2026-08-01T00:02:00.000Z",
    },
    currentSenderFingerprint: "5".repeat(64),
    currentSender: {
      email: "sender@example.test",
      name: "Foundry Sender",
    },
    currentProviderConfigurationFingerprint: "8".repeat(64),
  };
  const rendered = await renderCampaignRevision(value.revision, 1);
  return {
    ...value,
    evidence: {
      ...value.evidence!,
      campaignFingerprint: rendered.campaignFingerprint,
      htmlFingerprint: rendered.html.fingerprint,
      textFingerprint: rendered.text.fingerprint,
    },
  };
}

const recipient: CampaignBulkAudienceRecipient = {
  subscriberId: "subscriber-1",
  identityKey: "b".repeat(64),
  address: "subscriber@example.test",
};

function fixture(
  options: {
    adapter?: Omit<CampaignBulkDeliveryAdapter, "providerCampaignIdFor">;
    resolveAudience?: (
      call: number,
    ) => ReadonlyArray<CampaignBulkAudienceRecipient>;
    /** Every subscriber the ledger can resolve, eligible or not. */
    knownRecipients?: ReadonlyArray<CampaignBulkAudienceRecipient>;
    applyProviderSuppression?: (input: {
      providerEventId: string;
      recipientIdentityKey: string;
      reason: "unsubscribed" | "hard_bounced" | "complained";
      occurredAt: string;
    }) => Promise<void>;
    artifactPublisher?: CampaignBulkArtifactPublisher;
    loadSource?: (testExecutionId: string) => Promise<CampaignBulkSource>;
    maximumAudienceRecipients?: number;
    /**
     * The deterministic correlation key the adapter under test uses. A real
     * adapter derives it from the operation, so a fixture adapter must report
     * the same value here that its outcomes carry.
     */
    providerCampaignId?: string;
    /** The installation's sender details and compliance footer, as a value. */
    channelConfiguration?: typeof bulkChannelConfiguration;
  } = {},
) {
  let now = new Date("2026-08-01T00:03:00.000Z");
  let id = 100;
  let audienceCalls = 0;
  const activeOwners = new Set(["membership-owner"]);
  const activeSubscribers = new Set([recipient.subscriberId]);
  const knownRecipients = options.knownRecipients ?? [recipient];
  let currentRevision = revisionId;
  const providerRequests: CampaignBulkProviderRequest[] = [];
  const recordedSuppressions: Array<{
    providerEventId: string;
    recipientIdentityKey: string;
    reason: string;
    occurredAt: string;
  }> = [];
  const audits: CampaignBulkAuditEvent[] = [];
  const adapter: CampaignBulkDeliveryAdapter = {
    providerCampaignIdFor: () =>
      options.providerCampaignId ?? "provider-campaign-52",
    ...(options.adapter ?? {
      async sendBulk(request: CampaignBulkProviderRequest) {
        providerRequests.push(request);
        return {
          outcome: "accepted" as const,
          providerCampaignId: "provider-campaign-52",
          providerMessageId: "provider-message-52",
        };
      },
      async reconcileBulk() {
        return { outcome: "not_sent" as const };
      },
    }),
  };
  const stateStore = createInMemoryCampaignBulkStateStore({
    currentRevision: () => currentRevision,
    activeOwners,
    activeSubscribers,
    clock: () => new Date(now),
  });
  const store = {
    ...stateStore,
    async recordAudit(event: CampaignBulkAuditEvent) {
      audits.push(event);
    },
  };
  const application = createCampaignBulkDeliveryApplication({
    siteId,
    store,
    channelConfiguration:
      options.channelConfiguration ?? bulkChannelConfiguration,
    loadSource: (_campaignId, executionId) =>
      options.loadSource?.(executionId) ?? source(),
    authorizeOwner: async (actor) => {
      if (actor.binding.subject !== "owner") {
        throw new CampaignBulkDeliveryError("owner_required");
      }
      return { id: "membership-owner" };
    },
    // An Owner or an Editor may read the campaign's state; nobody else may.
    authorizeRead: async (actor) => {
      if (
        actor.binding.subject !== "owner" &&
        actor.binding.subject !== "editor"
      ) {
        throw new CampaignBulkDeliveryError("read_not_authorized");
      }
      return { id: `membership-${actor.binding.subject}` };
    },
    identifyActor: (actor) =>
      actor.binding.subject === "owner"
        ? "membership-owner"
        : "membership-editor",
    validateOwnerAuthority: async (ownerActorId) =>
      activeOwners.has(ownerActorId),
    resolveAudience: async () => {
      audienceCalls += 1;
      return options.resolveAudience?.(audienceCalls) ?? [recipient];
    },
    // A negative subscriber state removes that subscriber from the resolved
    // set, exactly as the consent-and-suppression ledger does.
    resolveAudienceByIds: async (subscriberIds) =>
      subscriberIds.flatMap((subscriberId) => {
        const known = knownRecipients.find(
          (candidate) => candidate.subscriberId === subscriberId,
        );
        return known !== undefined && activeSubscribers.has(subscriberId)
          ? [known]
          : [];
      }),
    applyProviderSuppression:
      options.applyProviderSuppression ??
      (async (input) => {
        recordedSuppressions.push(input);
      }),
    artifactPublisher:
      options.artifactPublisher ??
      ({
        async publish() {
          return { outcome: "committed", commitSha: "b".repeat(40) };
        },
        async reconcile() {
          return { outcome: "not_found" };
        },
      } satisfies CampaignBulkArtifactPublisher),
    adapter,
    fingerprintKey: "bulk-delivery-test-fingerprint-key-v1",
    maximumAudienceRecipients: options.maximumAudienceRecipients ?? 1000,
    clock: () => new Date(now),
    createId: () => {
      id += 1;
      return `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
    },
  });

  return {
    application,
    activeOwners,
    activeSubscribers,
    audits,
    providerRequests,
    recordedSuppressions,
    advanceTo(value: string) {
      now = new Date(value);
    },
    changeRevision() {
      currentRevision = createCampaignRevisionId(
        "00000000-0000-4000-8000-000000000099",
      );
    },
  };
}

async function authorize(
  application: ReturnType<typeof fixture>["application"],
  requestId = "bulk-authorize-request-0001",
) {
  return application.commands.authorize({
    actor: owner,
    requestId,
    campaignId,
    testExecutionId,
  });
}

describe("campaign bulk delivery", () => {
  it("permits only the authenticated Owner who confirmed the exact successful test", async () => {
    const { application, audits, providerRequests } = fixture();

    await expect(
      application.commands.authorize({
        actor: editor,
        requestId: "bulk-editor-attempt-0001",
        campaignId,
        testExecutionId,
      }),
    ).rejects.toMatchObject({ code: "owner_required" });
    expect(audits).toEqual([
      expect.objectContaining({
        actorId: "membership-editor",
        action: "campaign.bulk.authorize",
        requestId: "bulk-editor-attempt-0001",
        outcome: "rejected",
        reason: "owner_required",
      }),
    ]);

    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-now-request-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const executed = await application.scheduler.execute(
      requested.operation.id,
    );

    expect(executed).toMatchObject({
      state: "provider_queued",
      campaignRevisionId: revisionId,
      authorizationId: authorized.authorization.id,
    });
    expect(providerRequests).toHaveLength(1);
    expect(providerRequests[0]).toMatchObject({
      operationId: requested.operation.id,
      recipients: [recipient],
      sendArtifact: expect.objectContaining({
        campaignFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
      }),
    });
    expect(JSON.stringify(providerRequests[0]!.sendArtifact)).not.toContain(
      recipient.identityKey,
    );
    expect(providerRequests[0]!.sendArtifact).toMatchObject({
      recipientCount: 1,
      complianceVersion: "footer-v1",
      audienceDefinition: {
        id: "canonical-consent-and-suppression",
        version: 1,
      },
    });
  });

  it("replays equal commands and rejects authorization or send substitution", async () => {
    const { application } = fixture();
    const first = await authorize(application);
    const replay = await authorize(application);
    expect(replay).toEqual({ ...first, replayed: true });

    await expect(
      application.commands.authorize({
        actor: owner,
        requestId: "bulk-authorize-request-0001",
        campaignId,
        testExecutionId: "00000000-0000-4000-8000-000000000099",
      }),
    ).rejects.toMatchObject({ code: "bulk_idempotency_key_reused" });

    await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-replay-request-1",
      campaignId,
      authorizationId: first.authorization.id,
    });
    await expect(
      application.commands.sendNow({
        actor: owner,
        requestId: "bulk-send-replay-request-1",
        campaignId,
        authorizationId: "00000000-0000-4000-8000-000000000999",
      }),
    ).rejects.toMatchObject({ code: "bulk_authorization_stale" });
  });

  it("does not allow a schedule to coexist with an immediate logical send", async () => {
    const { application } = fixture();
    const authorized = await authorize(application);
    await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-immediate-intent-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    await expect(
      application.commands.activateSchedule({
        actor: owner,
        requestId: "bulk-competing-schedule-request-1",
        campaignId,
        authorizationId: authorized.authorization.id,
        resolvedTime: {
          localDateTime: "2026-08-01T00:10:00",
          ianaTimeZone: "UTC",
          utcOffsetChoice: "+00:00",
          executeAtUtc: "2026-08-01T00:10:00.000Z",
          timeZoneDatabaseVersion: "2026a",
        },
      }),
    ).rejects.toMatchObject({ code: "bulk_send_already_exists" });
  });

  it("revalidates suppression immediately before the provider boundary", async () => {
    const { application, activeSubscribers, providerRequests } = fixture();
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-suppression-send-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    activeSubscribers.delete(recipient.subscriberId);

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).rejects.toMatchObject({ code: "bulk_suppression_changed" });
    expect(providerRequests).toHaveLength(0);
  });

  it("reconciles an ambiguous provider result before retrying the stable send", async () => {
    let sends = 0;
    let reconciles = 0;
    const requests: CampaignBulkProviderRequest[] = [];
    const { application } = fixture({
      providerCampaignId: "provider-campaign-ambiguous",
      adapter: {
        async sendBulk(request) {
          sends += 1;
          requests.push(request);
          return sends === 1
            ? {
                outcome: "ambiguous",
                providerCampaignId: "provider-campaign-ambiguous",
                code: "provider_timeout",
              }
            : {
                outcome: "accepted",
                providerCampaignId: "provider-campaign-ambiguous",
                providerMessageId: null,
              };
        },
        async reconcileBulk(request) {
          reconciles += 1;
          requests.push(request);
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-ambiguous-send-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).resolves.toMatchObject({ state: "ambiguous" });
    await expect(
      application.scheduler.execute(requested.operation.id),
    ).resolves.toMatchObject({ state: "provider_queued" });

    expect({ sends, reconciles }).toEqual({ sends: 2, reconciles: 1 });
    expect(
      new Set(requests.map(({ stableSendKey }) => stableSendKey)).size,
    ).toBe(1);
    expect(new Set(requests.map(({ operationId }) => operationId)).size).toBe(
      1,
    );
  });

  it("lets the scheduler execute only a due Owner-authorized schedule and misses stale work", async () => {
    const { application, advanceTo, providerRequests } = fixture();
    const authorized = await authorize(application);
    await application.commands.activateSchedule({
      actor: owner,
      requestId: "bulk-schedule-activate-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
      resolvedTime: {
        localDateTime: "2026-08-01T00:10:00",
        ianaTimeZone: "UTC",
        utcOffsetChoice: "+00:00",
        executeAtUtc: "2026-08-01T00:10:00.000Z",
        timeZoneDatabaseVersion: "2026a",
      },
    });

    await expect(application.scheduler.claimDue()).resolves.toBeNull();
    advanceTo("2026-08-01T00:11:00.000Z");
    const claimed = await application.scheduler.claimDue();
    expect(claimed).toMatchObject({
      scheduleId: expect.any(String),
      state: "preparing",
    });
    await expect(application.scheduler.claimDue()).resolves.toBeNull();

    // A second executor that cannot present the live lease is refused, so one
    // claimed operation cannot reach the provider twice.
    await expect(
      application.scheduler.execute(claimed!.id),
    ).resolves.toMatchObject({ state: "preparing" });
    expect(providerRequests).toHaveLength(0);

    // The worker that holds the lease presents it and proceeds.
    await expect(
      application.scheduler.execute(claimed!.id, claimed!.leaseToken),
    ).resolves.toMatchObject({ state: "provider_queued" });
    expect(providerRequests).toHaveLength(1);
  });

  it("deduplicates verified delivery facts and rejects event-id substitution", async () => {
    const { application } = fixture();
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-event-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);
    const event = {
      eventId: "c".repeat(64),
      payloadFingerprint: "d".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "delivered" as const,
      occurredAt: "2026-08-01T00:05:00.000Z",
      receivedAt: "2026-08-01T00:06:00.000Z",
      source: "webhook" as const,
    };

    await expect(application.commands.ingestVerifiedEvent(event)).resolves.toBe(
      "recorded",
    );
    await expect(application.commands.ingestVerifiedEvent(event)).resolves.toBe(
      "duplicate",
    );
    await expect(
      application.commands.ingestVerifiedEvent({
        ...event,
        payloadFingerprint: "e".repeat(64),
      }),
    ).rejects.toMatchObject({
      code: "bulk_delivery_event_identity_conflict",
    });
  });

  it("normalizes polled compliance facts and applies negative subscriber state", async () => {
    const suppressions: unknown[] = [];
    const { application } = fixture({
      providerCampaignId: "provider-campaign-poll",
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-poll",
            providerMessageId: "provider-message-poll",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-poll",
            providerMessageIds: ["provider-message-poll"],
            facts: [
              {
                providerMessageId: "provider-message-poll",
                recipientIdentityKey: recipient.identityKey,
                type: "complained",
                occurredAt: "2026-08-01T00:08:00.000Z",
              },
            ],
          };
        },
      },
      applyProviderSuppression: async (input) => {
        suppressions.push(input);
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-poll-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);
    await application.commands.ingestVerifiedEvent({
      eventId: "f".repeat(64),
      payloadFingerprint: "e".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "accepted",
      occurredAt: "2026-08-01T00:07:00.000Z",
      receivedAt: "2026-08-01T00:07:01.000Z",
      source: "webhook",
    });

    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(suppressions).toEqual([
      expect.objectContaining({
        recipientIdentityKey: recipient.identityKey,
        reason: "complained",
        occurredAt: "2026-08-01T00:08:00.000Z",
      }),
    ]);
  });

  it("keeps exact polling evidence unresolved until authenticated webhook proof covers the audience", async () => {
    const { application } = fixture({
      providerCampaignId: "provider-campaign-poll-only",
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-poll-only",
            providerMessageId: "provider-message-poll-only",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-poll-only",
            providerMessageIds: ["provider-message-poll-only"],
            facts: [
              {
                providerMessageId: "provider-message-poll-only",
                recipientIdentityKey: recipient.identityKey,
                type: "delivered",
                occurredAt: "2026-08-01T00:08:00.000Z",
              },
            ],
          };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-poll-only-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    await application.scheduler.execute(requested.operation.id);

    const first = await application.scheduler.reconcilePending();
    expect(first).toEqual([
      expect.objectContaining({
        state: "provider_queued",
        providerVerification: {
          providerMessageIds: ["provider-message-poll-only"],
          verifiedAt: expect.any(String),
        },
      }),
    ]);
    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({
        state: "provider_queued",
        providerVerification: first[0]!.providerVerification,
      }),
    ]);
  });

  it("blocks the operation before any provider write when Git publication fails", async () => {
    let publications = 0;
    let publicationShouldFail = true;
    const { application, providerRequests } = fixture({
      artifactPublisher: {
        async reconcile() {
          return { outcome: "not_found" };
        },
        async publish() {
          publications += 1;
          return publicationShouldFail
            ? {
                outcome: "failed",
                code: "github_artifact_publication_failed",
              }
            : { outcome: "committed", commitSha: "d".repeat(40) };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-git-failure-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).resolves.toMatchObject({
      state: "blocked",
      detail: "github_artifact_publication_failed",
    });
    expect(publications).toBe(1);
    expect(providerRequests).toHaveLength(0);

    publicationShouldFail = false;
    const replay = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-git-failure-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    await expect(
      application.scheduler.execute(replay.operation.id),
    ).resolves.toMatchObject({
      id: requested.operation.id,
      state: "provider_queued",
      sendArtifactCommitSha: "d".repeat(40),
    });
    expect(publications).toBe(2);
    expect(providerRequests).toHaveLength(1);
  });

  it("reuses the persisted Git commit and exact artifact across an ambiguous retry", async () => {
    let publications = 0;
    let publicationReconciliations = 0;
    let sends = 0;
    const requests: CampaignBulkProviderRequest[] = [];
    const { application } = fixture({
      providerCampaignId: "provider-campaign-git-retry",
      artifactPublisher: {
        async reconcile() {
          publicationReconciliations += 1;
          return { outcome: "not_found" };
        },
        async publish() {
          publications += 1;
          return { outcome: "committed", commitSha: "c".repeat(40) };
        },
      },
      adapter: {
        async sendBulk(request) {
          requests.push(request);
          sends += 1;
          return sends === 1
            ? {
                outcome: "ambiguous",
                providerCampaignId: "provider-campaign-git-retry",
                code: "provider_timeout",
              }
            : {
                outcome: "accepted",
                providerCampaignId: "provider-campaign-git-retry",
                providerMessageId: "provider-message-git-retry",
              };
        },
        async reconcileBulk() {
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-git-retry-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    const ambiguous = await application.scheduler.execute(
      requested.operation.id,
    );
    const queued = await application.scheduler.execute(requested.operation.id);

    expect(ambiguous).toMatchObject({
      state: "ambiguous",
      sendArtifactCommitSha: "c".repeat(40),
    });
    expect(queued).toMatchObject({
      state: "provider_queued",
      sendArtifactCommitSha: "c".repeat(40),
    });
    expect({ publications, publicationReconciliations, sends }).toEqual({
      publications: 1,
      publicationReconciliations: 1,
      sends: 2,
    });
    expect(requests[1]!.sendArtifact).toEqual(requests[0]!.sendArtifact);
  });

  it("reclaims an expired attempting operation after a process crash", async () => {
    let sends = 0;
    let reconciles = 0;
    const { application, advanceTo } = fixture({
      providerCampaignId: "provider-campaign-reclaimed",
      adapter: {
        async sendBulk() {
          sends += 1;
          if (sends === 1) throw new Error("simulated_process_crash");
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-reclaimed",
            providerMessageId: "provider-message-reclaimed",
          };
        },
        async reconcileBulk() {
          reconciles += 1;
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-crash-reclaim-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).rejects.toThrow("simulated_process_crash");
    advanceTo("2026-08-01T00:09:01.000Z");
    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({
        id: requested.operation.id,
        state: "provider_queued",
      }),
    ]);
    expect({ sends, reconciles }).toEqual({ sends: 2, reconciles: 1 });
  });

  it("loads the authorized test execution exactly and blocks current provider drift", async () => {
    let providerDrifted = false;
    const loadedExecutionIds: string[] = [];
    const { application, providerRequests } = fixture({
      loadSource: async (executionId) => {
        loadedExecutionIds.push(executionId);
        const loaded = await source();
        return providerDrifted
          ? {
              ...loaded,
              currentProviderConfigurationFingerprint: "f".repeat(64),
            }
          : loaded;
      },
    });
    const authorized = await authorize(application);
    providerDrifted = true;

    await expect(
      application.commands.sendNow({
        actor: owner,
        requestId: "bulk-provider-drift-send-request-1",
        campaignId,
        authorizationId: authorized.authorization.id,
      }),
    ).rejects.toMatchObject({ code: "bulk_authorization_stale" });
    expect(new Set(loadedExecutionIds)).toEqual(new Set([testExecutionId]));
    expect(providerRequests).toHaveLength(0);
  });

  it("excludes a recipient suppressed after the first resolution and still sends", async () => {
    const second = {
      subscriberId: "subscriber-2",
      identityKey: "c".repeat(64),
      address: "second@example.test",
    };
    const commits: string[] = [];
    const requests: CampaignBulkProviderRequest[] = [];
    let suppress = () => {};
    const { application, activeSubscribers } = fixture({
      knownRecipients: [recipient, second],
      resolveAudience: () =>
        activeSubscribers.has(second.subscriberId)
          ? [recipient, second]
          : [recipient],
      artifactPublisher: {
        async reconcile() {
          return { outcome: "not_found" };
        },
        async publish({ artifactHash }) {
          commits.push(artifactHash);
          // The second recipient unsubscribes while the artifact commit is in
          // flight: after the snapshot was resolved, before any provider write.
          suppress();
          return {
            outcome: "committed",
            commitSha: String(commits.length).repeat(40),
          };
        },
      },
      adapter: {
        async sendBulk(request) {
          requests.push(request);
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-52",
            providerMessageId: "provider-message-52",
          };
        },
        async reconcileBulk() {
          return { outcome: "not_sent" };
        },
      },
    });
    activeSubscribers.add(second.subscriberId);
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-late-suppression-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    suppress = () => {
      activeSubscribers.delete(second.subscriberId);
      suppress = () => {};
    };
    await expect(
      application.scheduler.execute(requested.operation.id),
    ).rejects.toMatchObject({ code: "bulk_suppression_changed" });
    expect(requests).toHaveLength(0);

    // The Owner's retry must reach the remaining eligible audience rather than
    // stay pinned to the superseded snapshot.
    const sent = await application.scheduler.execute(requested.operation.id);
    expect(sent).toMatchObject({
      id: requested.operation.id,
      state: "provider_queued",
    });
    expect(requests).toHaveLength(1);
    // The snapshot keeps each recipient's email language (ADR-0071).
    expect(requests[0]!.recipients).toEqual([{ ...recipient, language: "en" }]);
    expect(requests[0]!.sendArtifact.recipientCount).toBe(1);
    // A replacement audience gets its own commit; the superseded one is kept.
    expect(new Set(commits).size).toBe(2);
    expect(sent.sendArtifactCommitSha).toBe("2".repeat(40));
  });

  it("hands the lease back when preparation fails before any provider write", async () => {
    const { application, activeSubscribers, providerRequests } = fixture();
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-lease-release-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    activeSubscribers.delete(recipient.subscriberId);

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).rejects.toMatchObject({ code: "bulk_suppression_changed" });
    expect(providerRequests).toHaveLength(0);

    // The failed attempt released its lease, so the Owner's retry runs now
    // instead of waiting for an expiry that protects nothing.
    activeSubscribers.add(recipient.subscriberId);
    await expect(
      application.commands.retrySend({
        actor: owner,
        requestId: "bulk-lease-release-retry-1",
        campaignId,
        operationId: requested.operation.id,
      }),
    ).resolves.toMatchObject({
      id: requested.operation.id,
      state: "provider_queued",
    });
    expect(providerRequests).toHaveLength(1);
  });

  it("keeps the dispatched snapshot and artifact immutable once an attempt opened", async () => {
    let audienceCalls = 0;
    const requests: CampaignBulkProviderRequest[] = [];
    const { application } = fixture({
      resolveAudience: () => {
        audienceCalls += 1;
        return [recipient];
      },
      adapter: {
        async sendBulk(request) {
          requests.push(request);
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-52",
            code: "provider_timeout",
          };
        },
        async reconcileBulk() {
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-immutable-snapshot-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    const first = await application.scheduler.execute(requested.operation.id);
    const second = await application.scheduler.execute(requested.operation.id);

    expect(first).toMatchObject({ state: "ambiguous" });
    expect(second).toMatchObject({ state: "ambiguous" });
    expect(second.audienceSnapshot).toEqual(first.audienceSnapshot);
    expect(second.sendArtifact).toEqual(first.sendArtifact);
    expect(second.sendArtifactCommitSha).toBe(first.sendArtifactCommitSha);
    // The audience is resolved only while no attempt has opened.
    expect(audienceCalls).toBe(1);
    expect(requests[1]!.sendArtifact).toEqual(requests[0]!.sendArtifact);
  });

  it("lets only the authorizing Owner retry a failed send on its exact evidence", async () => {
    let sends = 0;
    let publications = 0;
    const requests: CampaignBulkProviderRequest[] = [];
    const { application, audits } = fixture({
      artifactPublisher: {
        async reconcile() {
          return { outcome: "not_found" };
        },
        async publish() {
          publications += 1;
          return { outcome: "committed", commitSha: "f".repeat(40) };
        },
      },
      adapter: {
        async sendBulk(request) {
          sends += 1;
          requests.push(request);
          return sends === 1
            ? { outcome: "rejected", code: "provider_bulk_send_rejected" }
            : {
                outcome: "accepted",
                providerCampaignId: "provider-campaign-52",
                providerMessageId: "provider-message-52",
              };
        },
        async reconcileBulk() {
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-retry-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    await expect(
      application.scheduler.execute(requested.operation.id),
    ).resolves.toMatchObject({
      state: "failed",
      detail: "provider_bulk_send_rejected",
    });

    await expect(
      application.commands.retrySend({
        actor: editor,
        requestId: "bulk-retry-editor-attempt-1",
        campaignId,
        operationId: requested.operation.id,
      }),
    ).rejects.toMatchObject({ code: "owner_required" });
    expect(audits.at(-1)).toMatchObject({
      action: "campaign.bulk.retry_send",
      actorId: "membership-editor",
      outcome: "rejected",
      reason: "owner_required",
    });

    const retried = await application.commands.retrySend({
      actor: owner,
      requestId: "bulk-retry-owner-request-1",
      campaignId,
      operationId: requested.operation.id,
    });

    // The same operation, snapshot and Git commit are reused.
    expect(retried).toMatchObject({
      id: requested.operation.id,
      state: "provider_queued",
      sendArtifactCommitSha: "f".repeat(40),
    });
    expect(publications).toBe(1);
    expect(requests[1]!.sendArtifact).toEqual(requests[0]!.sendArtifact);
    expect(requests[1]!.stableSendKey).toBe(requests[0]!.stableSendKey);
  });

  it("keeps polling a completed send so a lost suppression webhook still lands", async () => {
    const suppressions: Array<{ reason: string }> = [];
    let reconciles = 0;
    const { application } = fixture({
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-52",
            providerMessageId: "provider-message-52",
          };
        },
        async reconcileBulk() {
          reconciles += 1;
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-52",
            providerMessageIds: ["provider-message-52"],
            facts:
              reconciles === 1
                ? []
                : [
                    {
                      providerMessageId: "provider-message-52",
                      recipientIdentityKey: recipient.identityKey,
                      type: "unsubscribed",
                      occurredAt: "2026-08-01T00:20:00.000Z",
                    },
                  ],
          };
        },
      },
      applyProviderSuppression: async (input) => {
        suppressions.push(input);
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-sent-polling-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);
    await application.commands.ingestVerifiedEvent({
      eventId: "5".repeat(64),
      payloadFingerprint: "6".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "delivered",
      occurredAt: "2026-08-01T00:07:00.000Z",
      receivedAt: "2026-08-01T00:07:01.000Z",
      source: "webhook",
    });
    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(suppressions).toEqual([]);

    // The recipient later unsubscribes and only the report shows it. A sent
    // campaign is never re-sent, but the fact still reaches suppression.
    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(suppressions).toEqual([
      expect.objectContaining({ reason: "unsubscribed" }),
    ]);
  });

  it("suppresses from a verified webhook once, however often it is retried", async () => {
    const { application, recordedSuppressions } = fixture();
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-webhook-suppression-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);
    const unsubscribed = {
      eventId: "9".repeat(64),
      payloadFingerprint: "a".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "unsubscribed" as const,
      occurredAt: "2026-08-01T00:09:00.000Z",
      receivedAt: "2026-08-01T00:09:01.000Z",
      source: "webhook" as const,
    };

    await expect(
      application.commands.ingestVerifiedEvent(unsubscribed),
    ).resolves.toBe("recorded");
    // Brevo retries at least once; the retry must not append a second
    // suppression for the same fact.
    await expect(
      application.commands.ingestVerifiedEvent(unsubscribed),
    ).resolves.toBe("duplicate");

    expect(recordedSuppressions).toEqual([
      {
        providerEventId: unsubscribed.eventId,
        recipientIdentityKey: recipient.identityKey,
        reason: "unsubscribed",
        occurredAt: "2026-08-01T00:09:00.000Z",
      },
    ]);
  });

  it("refuses to call a send sent when the provider never attempted it", async () => {
    const { application } = fixture({
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-52",
            providerMessageId: "provider-message-52",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-52",
            providerMessageIds: ["provider-message-52"],
            facts: [],
          };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-blocked-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);

    // Brevo blocked the recipient, so it never attempted the message. The
    // webhook is authentic, but it is not evidence that anyone was reached.
    await expect(
      application.commands.ingestVerifiedEvent({
        eventId: "7".repeat(64),
        payloadFingerprint: "8".repeat(64),
        siteId,
        operationId: queued.id,
        providerCampaignId: queued.providerCampaignId!,
        providerMessageId: queued.providerMessageId,
        providerSendProof: queued.providerSendProof!,
        recipientIdentityKey: recipient.identityKey,
        type: "blocked",
        occurredAt: "2026-08-01T00:08:00.000Z",
        receivedAt: "2026-08-01T00:08:01.000Z",
        source: "webhook",
      }),
    ).resolves.toBe("recorded");

    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "provider_queued" }),
    ]);
  });

  it("finalizes a send whose every recipient hard bounced and suppresses them", async () => {
    const suppressions: Array<{ reason: string; recipientIdentityKey: string }> =
      [];
    const { application } = fixture({
      providerCampaignId: "provider-campaign-bounce",
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-bounce",
            providerMessageId: "provider-message-bounce",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-bounce",
            providerMessageIds: ["provider-message-bounce"],
            facts: [
              {
                providerMessageId: "provider-message-bounce",
                recipientIdentityKey: recipient.identityKey,
                type: "hard_bounced",
                occurredAt: "2026-08-01T00:08:00.000Z",
              },
            ],
          };
        },
      },
      applyProviderSuppression: async (input) => {
        suppressions.push(input);
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-hard-bounce-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);
    await application.commands.ingestVerifiedEvent({
      eventId: "1".repeat(64),
      payloadFingerprint: "2".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "hard_bounced",
      occurredAt: "2026-08-01T00:08:00.000Z",
      receivedAt: "2026-08-01T00:08:01.000Z",
      source: "webhook",
    });

    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    // The authenticated webhook suppressed on ingestion and the polled report
    // suppressed on reconciliation. Each channel carries its own evidence, so
    // each records once; the subscriber's negative state is the same either way.
    expect(
      suppressions.map(({ reason, recipientIdentityKey }) => ({
        reason,
        recipientIdentityKey,
      })),
    ).toEqual([
      { reason: "hard_bounced", recipientIdentityKey: recipient.identityKey },
      { reason: "hard_bounced", recipientIdentityKey: recipient.identityKey },
    ]);
  });

  it("records webhook and polled evidence for one fact as separate evidence", async () => {
    const suppressions: Array<{ providerEventId: string }> = [];
    const { application } = fixture({
      providerCampaignId: "provider-campaign-both",
      adapter: {
        async sendBulk() {
          return {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-both",
            providerMessageId: "provider-message-both",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-both",
            providerMessageIds: ["provider-message-both"],
            facts: [
              {
                providerMessageId: "provider-message-both",
                recipientIdentityKey: recipient.identityKey,
                type: "unsubscribed",
                occurredAt: "2026-08-01T00:08:00.000Z",
              },
            ],
          };
        },
      },
      applyProviderSuppression: async (input) => {
        suppressions.push(input);
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-both-channels-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const queued = await application.scheduler.execute(requested.operation.id);

    // The same provider fact also arrives on the authenticated webhook. A
    // polled row carries no pre-send proof, so it can never stand in for the
    // authenticated evidence that finalizes a send; the two evidence rows are
    // therefore distinct by design rather than a dedup failure. Neither is
    // reported as a payload conflict, and re-ingesting either is a duplicate.
    const webhookEvent = {
      eventId: "3".repeat(64),
      payloadFingerprint: "4".repeat(64),
      siteId,
      operationId: queued.id,
      providerCampaignId: queued.providerCampaignId!,
      providerMessageId: queued.providerMessageId,
      providerSendProof: queued.providerSendProof!,
      recipientIdentityKey: recipient.identityKey,
      type: "unsubscribed" as const,
      occurredAt: "2026-08-01T00:08:00.000Z",
      receivedAt: "2026-08-01T00:08:01.000Z",
      source: "webhook" as const,
    };
    await expect(
      application.commands.ingestVerifiedEvent(webhookEvent),
    ).resolves.toBe("recorded");

    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    await expect(
      application.commands.ingestVerifiedEvent(webhookEvent),
    ).resolves.toBe("duplicate");
    // Polling cannot present a pre-send proof, so a polled fact can never share
    // an identity with the authenticated webhook that also reported it. Each
    // channel therefore suppresses once under its own stable identity.
    expect(suppressions).toHaveLength(2);
    expect(
      new Set(suppressions.map((input) => input.providerEventId)).size,
    ).toBe(2);

    // Reconciling the same report again re-reads the same polled fact. It is
    // already recorded, so it must not append its suppression a second time.
    await expect(application.scheduler.reconcilePending()).resolves.toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(suppressions).toHaveLength(2);
  });

  it("refuses an audience above the adapter capacity before committing or sending", async () => {
    let publications = 0;
    const { application, providerRequests } = fixture({
      maximumAudienceRecipients: 2,
      resolveAudience: () => [
        recipient,
        {
          subscriberId: "subscriber-2",
          identityKey: "c".repeat(64),
          address: "second@example.test",
        },
        {
          subscriberId: "subscriber-3",
          identityKey: "d".repeat(64),
          address: "third@example.test",
        },
      ],
      artifactPublisher: {
        async reconcile() {
          return { outcome: "not_found" };
        },
        async publish() {
          publications += 1;
          return { outcome: "committed", commitSha: "e".repeat(40) };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-capacity-send-request-1",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    await expect(
      application.scheduler.execute(requested.operation.id),
    ).rejects.toMatchObject({ code: "bulk_audience_capacity_exceeded" });
    expect({ publications, providerCalls: providerRequests.length }).toEqual({
      publications: 0,
      providerCalls: 0,
    });
  });

  it("refuses to construct an application without a usable adapter capacity", async () => {
    expect(() => fixture({ maximumAudienceRecipients: 0 })).toThrow(
      "bulk_audience_capacity_invalid",
    );
  });

  it("names which prerequisite an authorization is missing", async () => {
    const noTest = fixture({
      loadSource: async () => ({
        ...(await source()),
        evidence: null,
        confirmation: null,
      }),
    });
    await expect(authorize(noTest.application)).rejects.toMatchObject({
      code: "bulk_test_required",
    });

    const notReviewed = fixture({
      loadSource: async () => ({ ...(await source()), confirmation: null }),
    });
    await expect(authorize(notReviewed.application)).rejects.toMatchObject({
      code: "bulk_test_not_reviewed",
    });

    const staleRevision = fixture({
      loadSource: async () => {
        const loaded = await source();
        return {
          ...loaded,
          campaign: {
            ...loaded.campaign,
            currentRevisionId: createCampaignRevisionId(
              "00000000-0000-4000-8000-000000000098",
            ),
          },
        };
      },
    });
    await expect(authorize(staleRevision.application)).rejects.toMatchObject({
      code: "bulk_test_stale",
    });

    const staleSender = fixture({
      loadSource: async () => ({
        ...(await source()),
        currentSenderFingerprint: "9".repeat(64),
      }),
    });
    await expect(authorize(staleSender.application)).rejects.toMatchObject({
      code: "bulk_test_stale",
    });

    expect(
      [noTest, notReviewed, staleRevision, staleSender].map(
        ({ audits }) => audits.at(-1)?.reason,
      ),
    ).toEqual([
      "bulk_test_required",
      "bulk_test_not_reviewed",
      "bulk_test_stale",
      "bulk_test_stale",
    ]);
  });

  it("rejects authorization evidence belonging to another campaign or site", async () => {
    const foreignCampaign = fixture({
      loadSource: async () => {
        const loaded = await source();
        return {
          ...loaded,
          evidence: {
            ...loaded.evidence!,
            campaignId: createCampaignId(
              "00000000-0000-4000-8000-000000000099",
            ),
          },
        };
      },
    });
    const foreignSite = fixture({
      loadSource: async () => {
        const loaded = await source();
        return {
          ...loaded,
          confirmation: {
            ...loaded.confirmation!,
            siteId: createSiteId("site_other"),
          },
        };
      },
    });
    const foreignOwner = fixture({
      loadSource: async () => {
        const loaded = await source();
        return {
          ...loaded,
          confirmation: {
            ...loaded.confirmation!,
            ownerActorId: "membership-other-owner",
          },
        };
      },
    });

    // No test for this campaign exists, whatever the foreign evidence claims.
    await expect(authorize(foreignCampaign.application)).rejects.toMatchObject({
      code: "bulk_test_required",
    });
    // A confirmation from another installation or another Owner is not this
    // Owner's confirmation that the delivered message was reviewed.
    await expect(authorize(foreignSite.application)).rejects.toMatchObject({
      code: "bulk_test_not_reviewed",
    });
    await expect(authorize(foreignOwner.application)).rejects.toMatchObject({
      code: "bulk_test_not_reviewed",
    });
  });

  it("reports one campaign's bulk state to an Editor without granting anything", async () => {
    const { application } = fixture();

    await expect(
      application.queries.campaignState({ actor: editor, campaignId }),
    ).resolves.toEqual({
      authorization: null,
      schedule: null,
      sendOperation: null,
    });

    const authorized = await authorize(application);
    await application.commands.activateSchedule({
      actor: owner,
      requestId: "bulk-schedule-state-report-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
      resolvedTime: {
        localDateTime: "2026-08-01T00:10:00",
        ianaTimeZone: "UTC",
        utcOffsetChoice: "+00:00",
        executeAtUtc: "2026-08-01T00:10:00.000Z",
        timeZoneDatabaseVersion: "2026a",
      },
    });

    const reported = await application.queries.campaignState({
      actor: editor,
      campaignId,
    });
    expect(reported.authorization).toMatchObject({
      id: authorized.authorization.id,
      campaignFingerprint: authorized.authorization.campaignFingerprint,
      state: "active",
    });
    expect(reported.schedule).toMatchObject({
      state: "active",
      localDateTime: "2026-08-01T00:10:00",
      ianaTimeZone: "UTC",
      executeAtUtc: "2026-08-01T00:10:00.000Z",
    });

    // Reading is not authority: the Editor still cannot take the Owner's step.
    await expect(
      application.commands.sendNow({
        actor: editor,
        requestId: "bulk-editor-send-after-read-0001",
        campaignId,
        authorizationId: authorized.authorization.id,
      }),
    ).rejects.toMatchObject({ code: "owner_required" });
  });

  it("refuses a bulk state report to an actor who may not read the campaign", async () => {
    const { application } = fixture();
    const agent: CampaignActor = {
      binding: { issuer: "https://access.example", subject: "agent" },
      email: "agent@example.com",
      nonce: "agent-nonce",
    };

    await expect(
      application.queries.campaignState({ actor: agent, campaignId }),
    ).rejects.toMatchObject({ code: "read_not_authorized" });
  });

  it("keeps subscriber identities and sent bytes out of the bulk state report", async () => {
    const { application } = fixture();
    const authorized = await authorize(application);
    const sent = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-state-report-send-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    await application.scheduler.execute(sent.operation.id);

    const reported = await application.queries.campaignState({
      actor: owner,
      campaignId,
    });
    expect(reported.sendOperation).toMatchObject({
      id: sent.operation.id,
      recipientCount: 1,
    });
    // The stored operation carries the audience and the exact sent bytes. The
    // report is a count and a state, so neither can reach a screen.
    const serialized = JSON.stringify(reported);
    expect(serialized).not.toContain(recipient.address);
    expect(serialized).not.toContain(recipient.identityKey);
    expect(serialized).not.toContain(recipient.subscriberId);
    expect(reported.sendOperation).not.toHaveProperty("audienceSnapshot");
    expect(reported.sendOperation).not.toHaveProperty("sendArtifact");
  });
});

describe("bulk delivery without the sender details", () => {
  // The compliance footer is stored on the campaign revision and is read by whoever
  // receives the email. While the installation has not set the settings that
  // build it, nothing may be authorized, scheduled or sent, and every refusal
  // uses the same word.
  const withoutSenderDetails = {
    channelConfiguration: campaignChannelNotConfigured([
      "FOUNDRY_CAMPAIGN_LEGAL_NAME",
    ]),
  };
  const reason = "campaign_sender_details_not_configured";

  it("refuses to authorize a send", async () => {
    const { application } = fixture(withoutSenderDetails);
    await expect(
      application.commands.authorize({
        actor: owner,
        requestId: "campaign-bulk-authorize-without-footer-1",
        campaignId,
        testExecutionId,
      }),
    ).rejects.toThrow(reason);
  });

  it("refuses to activate a schedule", async () => {
    const { application } = fixture(withoutSenderDetails);
    await expect(
      application.commands.activateSchedule({
        actor: owner,
        requestId: "campaign-bulk-schedule-without-footer-1",
        campaignId,
        authorizationId: "00000000-0000-4000-8000-000000000060",
        resolvedTime: {
          localDateTime: "2030-01-01T00:00:00",
          ianaTimeZone: "UTC",
          utcOffsetChoice: "+00:00",
          executeAtUtc: "2030-01-01T00:00:00.000Z",
          timeZoneDatabaseVersion: "2026a",
        },
      }),
    ).rejects.toThrow(reason);
  });

  it("refuses to send now and to retry a send", async () => {
    const { application } = fixture(withoutSenderDetails);
    await expect(
      application.commands.sendNow({
        actor: owner,
        requestId: "campaign-bulk-send-now-without-footer-1",
        campaignId,
        authorizationId: "00000000-0000-4000-8000-000000000060",
      }),
    ).rejects.toThrow(reason);
    await expect(
      application.commands.retrySend({
        actor: owner,
        requestId: "campaign-bulk-retry-without-footer-1",
        campaignId,
        operationId: "00000000-0000-4000-8000-000000000061",
      }),
    ).rejects.toThrow(reason);
  });

  it("refuses every scheduled-worker entry point", async () => {
    const { application } = fixture(withoutSenderDetails);
    await expect(application.scheduler.claimDue()).rejects.toThrow(reason);
    await expect(
      application.scheduler.execute("00000000-0000-4000-8000-000000000062"),
    ).rejects.toThrow(reason);
    await expect(application.scheduler.reconcilePending()).rejects.toThrow(
      reason,
    );
  });

  it("still lets an Owner cancel a schedule", async () => {
    // Cancelling stops a send. An Owner needs it exactly when something about
    // delivery has stopped working, so it is never refused for this reason.
    const { application } = fixture(withoutSenderDetails);
    await expect(
      application.commands.cancelSchedule({
        actor: owner,
        requestId: "campaign-bulk-cancel-without-footer-1",
        scheduleId: "00000000-0000-4000-8000-000000000063",
      }),
    ).rejects.not.toThrow(reason);
  });

  it("still reads a campaign's state", async () => {
    const { application } = fixture(withoutSenderDetails);
    await expect(
      application.queries.campaignState({ actor: owner, campaignId }),
    ).resolves.toBeDefined();
  });
});

describe("a bulk send in more than one language (ADR-0071)", () => {
  async function bilingualSource(
    frenchBody: boolean = true,
  ): Promise<CampaignBulkSource> {
    const base = await source();
    const french = {
      subject: { value: "Mise à jour exacte", basis: "Exact tested update" },
      previewText: {
        value: "Le message exact testé.",
        basis: "The exact tested message.",
      },
      "callToAction.label": { value: "Lire", basis: "Read" },
      ...(frenchBody
        ? {
            emailContent: {
              value: createRichTextDocumentFromPlainText("Corps exact"),
              basis: base.revision.emailContent,
            },
          }
        : {}),
    };
    const revision = {
      ...base.revision,
      languages: { default: "en", available: ["en", "fr"] },
      emailStrings: {
        en: { unsubscribe: "Unsubscribe" },
        fr: { unsubscribe: "Se désabonner" },
      },
      translations: { fr: french },
    };
    const rendered = await renderCampaignRevision(revision, 1);
    return {
      ...base,
      revision,
      evidence: {
        ...base.evidence!,
        campaignFingerprint: rendered.campaignFingerprint,
        htmlFingerprint: rendered.html.fingerprint,
        textFingerprint: rendered.text.fingerprint,
      },
    };
  }

  const french = {
    subscriberId: "subscriber-2",
    identityKey: "c".repeat(64),
    address: "french@example.test",
    preferredLanguage: "fr",
  };
  const german = {
    subscriberId: "subscriber-3",
    identityKey: "d".repeat(64),
    address: "german@example.test",
    preferredLanguage: "de",
  };

  async function sendToEveryone(loadSource: () => Promise<CampaignBulkSource>) {
    const audience = [recipient, french, german];
    const { application, activeSubscribers, providerRequests } = fixture({
      knownRecipients: audience,
      resolveAudience: () => audience,
      loadSource,
    });
    activeSubscribers.add(french.subscriberId);
    activeSubscribers.add(german.subscriberId);
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-bilingual-send",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const sent = await application.scheduler.execute(requested.operation.id);
    return { sent, providerRequests };
  }

  it("gives each recipient the email in their language, and the default language to everyone else", async () => {
    const { sent, providerRequests } = await sendToEveryone(() =>
      bilingualSource(),
    );

    expect(sent.state).toBe("provider_queued");
    expect(
      providerRequests[0]!.recipients.map(({ address, language }) => ({
        address,
        language,
      })),
    ).toEqual([
      { address: "subscriber@example.test", language: "en" },
      { address: "french@example.test", language: "fr" },
      { address: "german@example.test", language: "en" },
    ]);
    // Only the resolved language is kept, never the stored preference.
    expect(JSON.stringify(sent.audienceSnapshot)).not.toContain(
      "preferredLanguage",
    );
  });

  it("commits every language's email in one artifact with only the total recipient count", async () => {
    const { sent } = await sendToEveryone(() => bilingualSource());
    const artifact = sent.sendArtifact!;

    expect(artifact.version).toBe("foundry.campaign-bulk-send-artifact.v3");
    expect(artifact.recipientCount).toBe(3);
    expect(artifact.defaultLanguage).toBe("en");
    expect(artifact.subject).toBe("Exact tested update");
    expect(artifact.languages).toHaveLength(1);
    expect(Object.keys(artifact.languages![0]!).sort()).toEqual([
      "htmlContent",
      "htmlFingerprint",
      "language",
      "subject",
      "textContent",
      "textFingerprint",
    ]);
    expect(artifact.languages![0]).toMatchObject({
      language: "fr",
      subject: "Mise à jour exacte",
    });
    expect(artifact.languages![0]!.htmlContent).toContain('<html lang="fr">');
  });

  it("keeps a recipient's language on the snapshot recipient only: not in the Git artifact, an audit event or a log line", async () => {
    const committed: string[] = [];
    const audience = [recipient, french, german];
    const { application, activeSubscribers, audits } = fixture({
      knownRecipients: audience,
      resolveAudience: () => audience,
      loadSource: () => bilingualSource(),
      artifactPublisher: {
        async publish({ bytes }) {
          committed.push(bytes);
          return { outcome: "committed", commitSha: "b".repeat(40) };
        },
        async reconcile() {
          return { outcome: "not_found" };
        },
      },
    });
    activeSubscribers.add(french.subscriberId);
    activeSubscribers.add(german.subscriberId);
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      const authorized = await authorize(application);
      const requested = await application.commands.sendNow({
        actor: owner,
        requestId: "bulk-bilingual-language-places",
        campaignId,
        authorizationId: authorized.authorization.id,
      });
      const sent = await application.scheduler.execute(requested.operation.id);

      // The snapshot recipient is the one place the language is stored.
      expect(
        sent.audienceSnapshot!.recipients.map(({ subscriberId, language }) => ({
          subscriberId,
          language,
        })),
      ).toEqual([
        { subscriberId: recipient.subscriberId, language: "en" },
        { subscriberId: french.subscriberId, language: "fr" },
        { subscriberId: german.subscriberId, language: "en" },
      ]);

      // The Git artifact holds each language's email and the total count. It
      // names no recipient, so it cannot pair a person with a language.
      expect(committed).toHaveLength(1);
      expect(JSON.parse(committed[0]!)).toEqual(sent.sendArtifact);
      for (const person of audience) {
        expect(committed[0]).not.toContain(person.address);
        expect(committed[0]).not.toContain(person.subscriberId);
        expect(committed[0]).not.toContain(person.identityKey);
      }
      expect(committed[0]).not.toContain("recipients");
      expect(committed[0]).not.toContain("preferredLanguage");

      // No audit event and no log line is written on a send that succeeds.
      expect(audits).toEqual([]);
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  it("sends the default email to a language that is not complete", async () => {
    const { providerRequests, sent } = await sendToEveryone(() =>
      bilingualSource(false),
    );

    expect(
      providerRequests[0]!.recipients.every(({ language }) => language === "en"),
    ).toBe(true);
    expect(sent.sendArtifact!.languages).toEqual([]);
  });

  it("gives a campaign in one language the default language for every recipient", async () => {
    const { providerRequests, sent } = await sendToEveryone(source);

    expect(
      providerRequests[0]!.recipients.map(({ language }) => language),
    ).toEqual(["en", "en", "en"]);
    expect(sent.sendArtifact!.languages).toEqual([]);
  });
});

describe("the bulk state report counts recipients per language (ADR-0071)", () => {
  function operationWith(
    recipients: ReadonlyArray<Readonly<{ language?: string }>>,
    defaultLanguage?: string,
  ) {
    return {
      id: "operation-304",
      state: "sent",
      attempt: 1,
      scheduledInstant: null,
      detail: null,
      updatedAt: "2026-12-15T07:00:00.000Z",
      audienceSnapshot: {
        recipientCount: recipients.length,
        recipients: recipients.map((recipient, index) => ({
          subscriberId: `subscriber-${index}`,
          identityKey: index.toString(16).padStart(64, "0"),
          address: `reader-${index}@example.test`,
          ...recipient,
        })),
      },
      sendArtifact:
        defaultLanguage === undefined ? null : { defaultLanguage },
    } as unknown as CampaignBulkSendOperation;
  }

  it("gives the exact count of each language, and no address", () => {
    const report = campaignBulkStateReport({
      authorization: null,
      schedule: null,
      operation: operationWith(
        [{ language: "en" }, { language: "fr" }, { language: "fr" }],
        "en",
      ),
    });

    expect(report.sendOperation?.recipientCount).toBe(3);
    expect(report.sendOperation?.recipientCountByLanguage).toEqual({
      en: 1,
      fr: 2,
    });
    expect(JSON.stringify(report)).not.toContain("@example.test");
  });

  it("counts a recipient saved before #304 in the default language", () => {
    const report = campaignBulkStateReport({
      authorization: null,
      schedule: null,
      operation: operationWith([{}, {}]),
    });

    expect(report.sendOperation?.recipientCountByLanguage).toEqual({ en: 2 });
  });
});

describe("a stored revision with a link that cannot open in an email (ADR-0071)", () => {
  const notSentSentence =
    "This campaign has a link that cannot open in an email. Open the campaign and save it, then send again.";
  const resolvedTime = {
    localDateTime: "2026-08-01T00:10:00",
    ianaTimeZone: "UTC",
    utcOffsetChoice: "+00:00",
    executeAtUtc: "2026-08-01T00:10:00.000Z",
    timeZoneDatabaseVersion: "2026a",
  } as const;

  /**
   * The tested source with a call-to-action address that starts with `/`, as
   * a revision saved before #304 can hold. The test evidence is unchanged,
   * so only the link check can refuse it.
   */
  async function sourceWithSitePathLink(): Promise<CampaignBulkSource> {
    const tested = await source();
    return {
      ...tested,
      revision: {
        ...tested.revision,
        callToAction: { label: "Read", href: "/en/read" },
      },
    };
  }

  function publisherSpy() {
    const published: string[] = [];
    const publisher: CampaignBulkArtifactPublisher = {
      async publish({ operationId }) {
        published.push(operationId);
        return { outcome: "committed", commitSha: "b".repeat(40) };
      },
      async reconcile() {
        return { outcome: "not_found" };
      },
    };
    return { published, publisher };
  }

  it("refuses the approval and saves no authorization", async () => {
    const { application, providerRequests } = fixture({
      loadSource: () => sourceWithSitePathLink(),
    });

    await expect(authorize(application)).rejects.toMatchObject({
      code: "campaign_link_cannot_open",
    });
    const state = await application.queries.campaignState({
      actor: owner,
      campaignId,
    });
    expect(state.authorization).toBeNull();
    expect(providerRequests).toHaveLength(0);
  });

  it("refuses a schedule and a send now, and creates no schedule or send", async () => {
    let linkCannotOpen = false;
    const { application, providerRequests } = fixture({
      loadSource: () =>
        linkCannotOpen ? sourceWithSitePathLink() : source(),
    });
    const authorized = await authorize(application);
    linkCannotOpen = true;

    await expect(
      application.commands.activateSchedule({
        actor: owner,
        requestId: "bulk-schedule-link-0001",
        campaignId,
        authorizationId: authorized.authorization.id,
        resolvedTime,
      }),
    ).rejects.toMatchObject({ code: "campaign_link_cannot_open" });
    await expect(
      application.commands.sendNow({
        actor: owner,
        requestId: "bulk-send-now-link-0001",
        campaignId,
        authorizationId: authorized.authorization.id,
      }),
    ).rejects.toMatchObject({ code: "campaign_link_cannot_open" });
    const state = await application.queries.campaignState({
      actor: owner,
      campaignId,
    });
    expect(state.schedule).toBeNull();
    expect(state.sendOperation).toBeNull();
    expect(providerRequests).toHaveLength(0);
  });

  it("still reconciles an opened attempt to its real outcome, and sends nothing new", async () => {
    let linkCannotOpen = false;
    let sends = 0;
    const { application } = fixture({
      providerCampaignId: "provider-campaign-opened",
      loadSource: () =>
        linkCannotOpen ? sourceWithSitePathLink() : source(),
      adapter: {
        async sendBulk() {
          sends += 1;
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-opened",
            code: "provider_timeout",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "verified",
            providerCampaignId: "provider-campaign-opened",
            providerMessageIds: ["provider-message-opened"],
            facts: [],
          };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-opened-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(requested.operation.id);
    expect(opened.state).toBe("ambiguous");
    // The stored revision is read with a link that cannot open from here on.
    linkCannotOpen = true;

    const reconciled = await application.scheduler.execute(opened.id);

    // The provider's answer is recorded. Delivery events then finish it.
    expect(reconciled).toMatchObject({
      state: "ambiguous",
      providerCampaignId: "provider-campaign-opened",
      providerVerification: {
        providerMessageIds: ["provider-message-opened"],
      },
    });
    expect(sends).toBe(1);
  });

  it("ends an opened attempt the provider never got as blocked, and makes no new provider request", async () => {
    let linkCannotOpen = false;
    let sends = 0;
    let reads = 0;
    const { application, advanceTo } = fixture({
      loadSource: () =>
        linkCannotOpen ? sourceWithSitePathLink() : source(),
      adapter: {
        async sendBulk() {
          sends += 1;
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-52",
            code: "provider_timeout",
          };
        },
        async reconcileBulk() {
          reads += 1;
          return { outcome: "not_sent" };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-opened-0002",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(requested.operation.id);
    expect(opened.providerSendProof).not.toBeNull();
    linkCannotOpen = true;
    advanceTo("2026-08-01T00:20:00.000Z");

    await expect(application.scheduler.execute(opened.id)).resolves.toMatchObject(
      {
        state: "blocked",
        detail: "bulk_send_link_cannot_open",
        providerAbsenceConfirmedAt: "2026-08-01T00:20:00.000Z",
        // The proof of the attempt that opened is kept as it was.
        providerSendProof: opened.providerSendProof,
      },
    );
    expect(sends).toBe(1);

    // The loop is gone: a later sweep neither reads the provider again nor
    // sends for this operation.
    const readsAfterBlock = reads;
    advanceTo("2026-08-01T00:40:00.000Z");
    await application.scheduler.reconcilePending();
    expect(reads).toBe(readsAfterBlock);
    expect(sends).toBe(1);
  });

  it("ends a send scheduled before the change as blocked, with words the Owner can read", async () => {
    let linkCannotOpen = false;
    const { published, publisher } = publisherSpy();
    const { application, advanceTo, providerRequests } = fixture({
      loadSource: () =>
        linkCannotOpen ? sourceWithSitePathLink() : source(),
      artifactPublisher: publisher,
    });
    const authorized = await authorize(application);
    await application.commands.activateSchedule({
      actor: owner,
      requestId: "bulk-schedule-link-0002",
      campaignId,
      authorizationId: authorized.authorization.id,
      resolvedTime,
    });
    // The stored revision is read again when the send runs.
    linkCannotOpen = true;
    advanceTo("2026-08-01T00:11:00.000Z");
    const claimed = await application.scheduler.claimDue();

    const executed = await application.scheduler.execute(
      claimed!.id,
      claimed!.leaseToken,
    );

    expect(executed).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
      leaseToken: null,
      audienceSnapshot: null,
      sendArtifact: null,
    });
    expect(providerRequests).toHaveLength(0);
    expect(published).toHaveLength(0);
    const state = await application.queries.campaignState({
      actor: owner,
      campaignId,
    });
    expect(state.sendOperation).toMatchObject({
      state: "blocked",
      detail: notSentSentence,
    });

    // A retry of the same revision is refused the same way and sends nothing.
    const retried = await application.commands.retrySend({
      actor: owner,
      requestId: "bulk-retry-link-0001",
      campaignId,
      operationId: claimed!.id,
    });
    expect(retried).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
    });
    expect(providerRequests).toHaveLength(0);
    expect(published).toHaveLength(0);
  });
});

describe("a blocked send can be sent again (#440)", () => {
  const savedRevisionId = createCampaignRevisionId(
    "00000000-0000-4000-8000-000000000099",
  );
  const savedTestExecutionId = "00000000-0000-4000-8000-000000000098";
  const linkSentence =
    "This campaign has a link that cannot open in an email. Open the campaign and save it, then send again.";
  const earlierAttemptSentence =
    "This campaign was not sent, because an earlier attempt to send it may have gone out. Sending it now could send it twice. Check the earlier attempt in your email provider's account. Try the send again later. It is sent only when the provider shows that the earlier attempt did not go out.";
  const resolvedTime = {
    localDateTime: "2026-08-01T00:10:00",
    ianaTimeZone: "UTC",
    utcOffsetChoice: "+00:00",
    executeAtUtc: "2026-08-01T00:10:00.000Z",
    timeZoneDatabaseVersion: "2026a",
  } as const;

  /** The tested source, with a link that starts with `/` when asked. */
  async function sourceBeforeSave(siteLink: boolean) {
    const tested = await source();
    return siteLink
      ? {
          ...tested,
          revision: {
            ...tested.revision,
            callToAction: { label: "Read", href: "/en/read" },
          },
        }
      : tested;
  }

  /**
   * The campaign after the Owner saved it. The saved revision has its own
   * delivered and confirmed test. An older approval still reads its own test.
   */
  async function sourceAfterSave(
    executionId: string,
  ): Promise<CampaignBulkSource> {
    const tested = await source();
    const revision = {
      ...tested.revision,
      id: savedRevisionId,
      revisionNumber: 2,
      subject: "Saved update",
    };
    const rendered = await renderCampaignRevision(revision, 1);
    const newTest = executionId === savedTestExecutionId;
    return {
      ...tested,
      campaign: {
        ...tested.campaign,
        currentRevisionId: savedRevisionId,
        version: 2,
      },
      revision,
      evidence: newTest
        ? {
            ...tested.evidence!,
            executionId: savedTestExecutionId,
            campaignRevisionId: savedRevisionId,
            campaignFingerprint: rendered.campaignFingerprint,
            htmlFingerprint: rendered.html.fingerprint,
            textFingerprint: rendered.text.fingerprint,
          }
        : tested.evidence,
      confirmation: newTest
        ? { ...tested.confirmation!, executionId: savedTestExecutionId }
        : tested.confirmation,
    };
  }

  type Reconciliation = Awaited<
    ReturnType<CampaignBulkDeliveryAdapter["reconcileBulk"]>
  >;

  /**
   * A provider that counts its reads and sends per operation. `oldTag` is
   * what a read of any tag reports, and can change during a test. A send
   * answers `ambiguous` while `uncertainSends` is true.
   */
  function countingProvider() {
    const sends = new Map<string, number>();
    const reads = new Map<string, number>();
    const control: {
      oldTag: Reconciliation;
      uncertainSends: boolean;
      /** Runs once, at the start of the next read of any tag. */
      beforeNextRead: (() => void) | null;
    } = {
      oldTag: { outcome: "not_sent" },
      uncertainSends: false,
      beforeNextRead: null,
    };
    const adapter: Omit<CampaignBulkDeliveryAdapter, "providerCampaignIdFor"> =
      {
        async sendBulk(request) {
          sends.set(
            request.operationId,
            (sends.get(request.operationId) ?? 0) + 1,
          );
          return control.uncertainSends
            ? {
                outcome: "ambiguous",
                providerCampaignId: "provider-campaign-52",
                code: "provider_timeout",
              }
            : {
                outcome: "accepted",
                providerCampaignId: "provider-campaign-52",
                providerMessageId: "provider-message-52",
              };
        },
        async reconcileBulk(request) {
          const beforeRead = control.beforeNextRead;
          control.beforeNextRead = null;
          beforeRead?.();
          reads.set(
            request.operationId,
            (reads.get(request.operationId) ?? 0) + 1,
          );
          return control.oldTag;
        },
      };
    return {
      adapter,
      control,
      sendsFor: (id: string) => sends.get(id) ?? 0,
      readsFor: (id: string) => reads.get(id) ?? 0,
      totalSends: () => [...sends.values()].reduce((sum, n) => sum + n, 0),
    };
  }

  /** A fixture whose campaign is read before or after the Owner's save. */
  function harness(siteLinkBeforeSave = false) {
    const provider = countingProvider();
    const view = { saved: false, siteLink: siteLinkBeforeSave };
    // When `pauseNext` is set, the next read of the campaign waits until
    // `resume` is called. An executor reads the campaign after it reads the
    // operation and before it claims it.
    const pause = {
      pauseNext: false,
      paused: Promise.resolve(),
      resume: () => {},
    };
    let markPaused: () => void = () => {};
    pause.paused = new Promise<void>((resolve) => {
      markPaused = resolve;
    });
    const parts = fixture({
      adapter: provider.adapter,
      loadSource: async (executionId) => {
        if (pause.pauseNext) {
          pause.pauseNext = false;
          markPaused();
          await new Promise<void>((resolve) => {
            pause.resume = resolve;
          });
        }
        return view.saved
          ? sourceAfterSave(executionId)
          : sourceBeforeSave(view.siteLink);
      },
    });
    return {
      ...parts,
      provider,
      view,
      pause,
      save() {
        parts.changeRevision();
        view.saved = true;
      },
    };
  }

  type Application = ReturnType<typeof fixture>["application"];

  function approveSaved(application: Application) {
    return application.commands.authorize({
      actor: owner,
      requestId: "bulk-authorize-saved-0001",
      campaignId,
      testExecutionId: savedTestExecutionId,
    });
  }

  async function sendSavedNow(application: Application) {
    const approved = await approveSaved(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-saved-0001",
      campaignId,
      authorizationId: approved.authorization.id,
    });
    return application.scheduler.execute(requested.operation.id);
  }

  async function sendState(application: Application) {
    const state = await application.queries.campaignState({
      actor: owner,
      campaignId,
    });
    return state.sendOperation;
  }

  it("way in 1: sends a campaign saved during preparation exactly once", async () => {
    const { application, provider, save } = harness();
    const authorized = await authorize(application);
    const first = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-first-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    save();

    await expect(sendState(application)).resolves.toMatchObject({
      id: first.operation.id,
      state: "blocked",
      ownerReason:
        "This campaign was not sent, because it was changed while the send was being prepared. Send a test, approve it, then send it again.",
      canSendAgain: true,
    });

    const second = await sendSavedNow(application);

    expect(second.state).toBe("provider_queued");
    expect(provider.sendsFor(second.id)).toBe(1);
    // The old send never reached the provider, so its tag is not read.
    expect(provider.readsFor(first.operation.id)).toBe(0);
    // Its approval is gone, so running it again is refused and sends nothing.
    await expect(
      application.scheduler.execute(first.operation.id),
    ).rejects.toMatchObject({ code: "bulk_authorization_stale" });
    await application.scheduler.reconcilePending();
    expect(provider.sendsFor(first.operation.id)).toBe(0);
    expect(provider.totalSends()).toBe(1);
    await expect(sendState(application)).resolves.toMatchObject({
      id: second.id,
      canSendAgain: false,
    });
  });

  it("way in 2: sends a campaign the link check stopped exactly once, after a save", async () => {
    const { application, provider, view, save, advanceTo } = harness();
    // Approved and scheduled before #304 checked links.
    const approved = await authorize(application);
    await application.commands.activateSchedule({
      actor: owner,
      requestId: "bulk-schedule-way2-0001",
      campaignId,
      authorizationId: approved.authorization.id,
      resolvedTime,
    });
    view.siteLink = true;
    advanceTo("2026-08-01T00:11:00.000Z");
    const claimed = await application.scheduler.claimDue();
    const blocked = await application.scheduler.execute(
      claimed!.id,
      claimed!.leaseToken,
    );
    expect(blocked).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
    });
    await expect(sendState(application)).resolves.toMatchObject({
      ownerReason: linkSentence,
      // The approval it was made under is still the current one.
      canSendAgain: false,
    });

    save();
    await expect(sendState(application)).resolves.toMatchObject({
      id: blocked.id,
      ownerReason: linkSentence,
      canSendAgain: true,
    });
    const reapproved = await approveSaved(application);
    await application.commands.activateSchedule({
      actor: owner,
      requestId: "bulk-schedule-way2-0002",
      campaignId,
      authorizationId: reapproved.authorization.id,
      resolvedTime: {
        ...resolvedTime,
        localDateTime: "2026-08-01T00:30:00",
        executeAtUtc: "2026-08-01T00:30:00.000Z",
      },
    });
    advanceTo("2026-08-01T00:31:00.000Z");
    const due = await application.scheduler.claimDue();
    const sent = await application.scheduler.execute(
      due!.id,
      due!.leaseToken,
    );

    expect(sent.state).toBe("provider_queued");
    expect(provider.sendsFor(sent.id)).toBe(1);
    expect(provider.readsFor(blocked.id)).toBe(0);
    await application.scheduler.reconcilePending();
    expect(provider.totalSends()).toBe(1);
  });

  it("stops a send being prepared when its Owner loses access, and says so", async () => {
    const { application, activeOwners } = harness();
    const authorized = await authorize(application);
    const first = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-revoked-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    activeOwners.delete("membership-owner");

    await expect(sendState(application)).resolves.toMatchObject({
      id: first.operation.id,
      state: "blocked",
      ownerReason:
        "This campaign was not sent, because the owner who approved it no longer has access. Another owner can approve it and send it.",
      canSendAgain: true,
    });
  });

  /**
   * Way in 3: an attempt opened before #304 that the provider never got. The
   * link check then stops it, it ends `blocked` with the confirmed absence,
   * and the Owner saves the campaign.
   */
  async function savedAfterNotSent() {
    const parts = harness();
    const { application, provider, view, advanceTo } = parts;
    provider.control.uncertainSends = true;
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-way3-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(
      requested.operation.id,
    );
    expect(opened.state).toBe("ambiguous");
    view.siteLink = true;
    advanceTo("2026-08-01T00:20:00.000Z");
    const first = await application.scheduler.execute(opened.id);
    expect(first).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
      providerSendProof: opened.providerSendProof,
      providerAbsenceConfirmedAt: "2026-08-01T00:20:00.000Z",
    });
    await expect(sendState(application)).resolves.toMatchObject({
      ownerReason: `The email provider confirmed that this campaign was not sent. ${linkSentence}`,
      canSendAgain: false,
    });
    parts.save();
    provider.control.uncertainSends = false;
    advanceTo("2026-08-01T00:40:00.000Z");
    return { ...parts, first };
  }

  it("way in 3: shows the Owner why, then sends the saved campaign exactly once", async () => {
    const { application, provider, first } = await savedAfterNotSent();
    await expect(sendState(application)).resolves.toMatchObject({
      id: first.id,
      state: "blocked",
      ownerReason: `The email provider confirmed that this campaign was not sent. ${linkSentence}`,
      canSendAgain: true,
    });
    const readsBefore = provider.readsFor(first.id);

    const second = await sendSavedNow(application);

    expect(second.state).toBe("provider_queued");
    // The old tag is read once more before the new send. The old operation
    // is never sent again.
    expect(provider.readsFor(first.id)).toBe(readsBefore + 1);
    expect(provider.sendsFor(first.id)).toBe(1);
    expect(provider.sendsFor(second.id)).toBe(1);
  });

  it("makes no provider request for a replacement when the old tag now shows an event", async () => {
    const { application, provider, first, recordedSuppressions } =
      await savedAfterNotSent();
    // The provider's report for the old tag now holds an event.
    provider.control.oldTag = {
      outcome: "verified",
      providerCampaignId: "provider-campaign-52",
      providerMessageIds: ["provider-message-late"],
      facts: [
        {
          providerMessageId: "provider-message-late",
          recipientIdentityKey: recipient.identityKey,
          type: "unsubscribed",
          occurredAt: "2026-08-01T00:25:00.000Z",
        },
      ],
    };

    const second = await sendSavedNow(application);

    expect(second).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
      providerSendProof: null,
      leaseToken: null,
    });
    expect(provider.sendsFor(second.id)).toBe(0);
    expect(provider.sendsFor(first.id)).toBe(1);
    // Its facts still reach the suppression ledger.
    expect(recordedSuppressions).toEqual([
      expect.objectContaining({
        recipientIdentityKey: recipient.identityKey,
        reason: "unsubscribed",
      }),
    ]);
    // The old operation is never sent again.
    await expect(
      application.scheduler.execute(first.id),
    ).rejects.toMatchObject({ code: "bulk_authorization_stale" });
    expect(provider.sendsFor(first.id)).toBe(1);
    await expect(sendState(application)).resolves.toMatchObject({
      id: second.id,
      state: "failed",
      ownerReason: earlierAttemptSentence,
      canSendAgain: false,
    });
  });

  it("makes no provider request for a replacement when the old tag cannot be read, and sends once after a retry that can", async () => {
    const { application, provider, first, advanceTo } =
      await savedAfterNotSent();
    provider.control.oldTag = {
      outcome: "ambiguous",
      providerCampaignId: "provider-campaign-52",
      code: "provider_report_incomplete",
    };

    const second = await sendSavedNow(application);

    expect(second).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
    });
    expect(provider.sendsFor(second.id)).toBe(0);
    // The sweep never retries it on its own.
    advanceTo("2026-08-01T01:00:00.000Z");
    await application.scheduler.reconcilePending();
    expect(provider.sendsFor(second.id)).toBe(0);

    // Later the report can be read, and shows nothing for the old tag.
    provider.control.oldTag = { outcome: "not_sent" };
    const retried = await application.commands.retrySend({
      actor: owner,
      requestId: "bulk-retry-saved-0001",
      campaignId,
      operationId: second.id,
    });

    expect(retried.state).toBe("provider_queued");
    expect(provider.sendsFor(second.id)).toBe(1);
    expect(provider.sendsFor(first.id)).toBe(1);
  });

  it("makes no second provider request for a replacement when a paused executor claims after another one sent it", async () => {
    const { application, provider, first, pause } = await savedAfterNotSent();
    const approved = await approveSaved(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-saved-0001",
      campaignId,
      authorizationId: approved.authorization.id,
    });
    provider.control.uncertainSends = true;

    // Executor A reads the replacement in `preparing`, then waits.
    pause.pauseNext = true;
    const executorA = application.scheduler.execute(requested.operation.id);
    await pause.paused;
    // Executor B claims it, reads the old tag again, sends, and records an
    // uncertain answer.
    const executorB = await application.scheduler.execute(
      requested.operation.id,
    );
    expect(executorB.state).toBe("ambiguous");
    expect(provider.sendsFor(requested.operation.id)).toBe(1);

    // Executor A goes on from what it read before.
    pause.resume();
    await executorA.catch(() => null);

    expect(provider.sendsFor(requested.operation.id)).toBe(1);
    expect(provider.sendsFor(first.id)).toBe(1);
  });

  /**
   * Round 2: an earlier attempt the provider answered `not_sent` for, after
   * its Owner lost access. The Owner gets access back and approves again,
   * and that send ends failed because the earlier tag now shows an event.
   */
  async function notRuledOutAfterLostOwner() {
    const parts = harness();
    const { application, provider, activeOwners, advanceTo } = parts;
    provider.control.uncertainSends = true;
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-chain-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(requested.operation.id);
    expect(opened.state).toBe("ambiguous");
    activeOwners.delete("membership-owner");
    advanceTo("2026-08-01T00:20:00.000Z");
    const earlier = await application.scheduler.execute(opened.id);
    expect(earlier).toMatchObject({
      state: "blocked",
      detail: "owner_authority_revoked",
    });
    expect(earlier.providerAbsenceConfirmedAt).not.toBeNull();

    activeOwners.add("membership-owner");
    provider.control.uncertainSends = false;
    provider.control.oldTag = {
      outcome: "verified",
      providerCampaignId: "provider-campaign-52",
      providerMessageIds: ["provider-message-late"],
      facts: [],
    };
    advanceTo("2026-08-01T00:40:00.000Z");
    const approved = await authorize(application, "bulk-authorize-chain-0002");
    const second = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-chain-0002",
      campaignId,
      authorizationId: approved.authorization.id,
    });
    const notRuledOut = await application.scheduler.execute(
      second.operation.id,
    );
    expect(notRuledOut).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
    });
    expect(provider.sendsFor(notRuledOut.id)).toBe(0);
    return { ...parts, earlier, notRuledOut };
  }

  it("round 2: a save during the retry of a send an earlier attempt stopped lets a new send replace it, and the replacement still reads the earlier tag", async () => {
    const parts = await notRuledOutAfterLostOwner();
    const { application, provider, earlier, notRuledOut } = parts;
    // The Owner saves the campaign while the retry is being prepared.
    provider.control.beforeNextRead = () => parts.save();
    await expect(
      application.commands.retrySend({
        actor: owner,
        requestId: "bulk-retry-chain-0001",
        campaignId,
        operationId: notRuledOut.id,
      }),
    ).rejects.toThrow();
    await expect(
      application.queries.campaignState({ actor: owner, campaignId }),
    ).resolves.toMatchObject({
      sendOperation: {
        id: notRuledOut.id,
        state: "blocked",
        canSendAgain: true,
      },
    });
    const readsBefore = provider.readsFor(earlier.id);

    const replacement = await sendSavedNow(application);

    expect(replacement).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
    });
    expect(provider.readsFor(earlier.id)).toBe(readsBefore + 1);
    expect(provider.sendsFor(replacement.id)).toBe(0);
    expect(provider.totalSends()).toBe(1);
  });

  it("round 2: a lost Owner during the retry of a send an earlier attempt stopped lets a new send replace it, and the replacement still reads the earlier tag", async () => {
    const parts = await notRuledOutAfterLostOwner();
    const { application, provider, activeOwners, earlier, notRuledOut } = parts;
    // The Owner loses access while the retry is being prepared.
    provider.control.beforeNextRead = () =>
      activeOwners.delete("membership-owner");
    await expect(
      application.commands.retrySend({
        actor: owner,
        requestId: "bulk-retry-chain-0002",
        campaignId,
        operationId: notRuledOut.id,
      }),
    ).rejects.toThrow();
    activeOwners.add("membership-owner");
    await expect(
      application.queries.campaignState({ actor: owner, campaignId }),
    ).resolves.toMatchObject({
      sendOperation: {
        id: notRuledOut.id,
        state: "blocked",
        detail:
          "This campaign was not sent, because the owner who approved it no longer has access. Another owner can approve it and send it.",
      },
    });
    const readsBefore = provider.readsFor(earlier.id);

    const approved = await authorize(application, "bulk-authorize-chain-0003");
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-chain-0003",
      campaignId,
      authorizationId: approved.authorization.id,
    });
    const replacement = await application.scheduler.execute(
      requested.operation.id,
    );

    expect(replacement).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
    });
    expect(provider.readsFor(earlier.id)).toBe(readsBefore + 1);
    expect(provider.sendsFor(replacement.id)).toBe(0);
    expect(provider.totalSends()).toBe(1);
  });

  it("still sends the same operation again when the provider never got it and nothing stops it", async () => {
    const { application, provider, advanceTo } = harness();
    provider.control.uncertainSends = true;
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-resend-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(
      requested.operation.id,
    );
    provider.control.uncertainSends = false;
    advanceTo("2026-08-01T00:20:00.000Z");

    const resent = await application.scheduler.execute(opened.id);

    expect(resent).toMatchObject({
      id: opened.id,
      state: "provider_queued",
      providerAbsenceConfirmedAt: null,
    });
    expect(provider.sendsFor(opened.id)).toBe(2);
  });
});

describe("two executors of one send (#478)", () => {
  it("makes no second provider request when another executor recorded the provider's verification after this one read", async () => {
    let sends = 0;
    let pauseNextLoad = false;
    let resumePaused: () => void = () => {};
    let pausedLoadStarted: () => void = () => {};
    const pausedAtLoad = new Promise<void>((resolve) => {
      pausedLoadStarted = resolve;
    });
    // What the provider's report says, in order. The first executor reads
    // `not_sent`. The report then shows the attempt.
    const reports: Array<"not_sent" | "verified"> = ["not_sent", "verified"];
    const { application } = fixture({
      loadSource: async () => {
        if (pauseNextLoad) {
          pauseNextLoad = false;
          pausedLoadStarted();
          await new Promise<void>((resolve) => {
            resumePaused = resolve;
          });
        }
        return source();
      },
      adapter: {
        async sendBulk() {
          sends += 1;
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-52",
            code: "provider_timeout",
          };
        },
        async reconcileBulk() {
          const report = reports.shift() ?? "verified";
          return report === "not_sent"
            ? { outcome: "not_sent" }
            : {
                outcome: "verified",
                providerCampaignId: "provider-campaign-52",
                providerMessageIds: ["provider-message-52"],
                facts: [],
              };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-race-0002",
      campaignId,
      authorizationId: authorized.authorization.id,
    });
    const opened = await application.scheduler.execute(requested.operation.id);
    expect(opened.state).toBe("ambiguous");
    expect(sends).toBe(1);

    // Executor A reads the uncertain operation, hears `not_sent`, and waits
    // before it claims.
    pauseNextLoad = true;
    const executorA = application.scheduler.execute(requested.operation.id);
    await pausedAtLoad;
    // Executor B hears that the attempt went out, and records that without a
    // claim.
    const executorB = await application.scheduler.execute(
      requested.operation.id,
    );
    expect(executorB.providerVerification).not.toBeNull();

    // Executor A goes on from what it read before.
    resumePaused();
    await executorA.catch(() => null);

    expect(sends).toBe(1);
  });

  it("makes no second provider request when a paused executor claims after another one sent", async () => {
    let sends = 0;
    let pauseNextLoad = false;
    let resumePaused: () => void = () => {};
    let pausedLoadStarted: () => void = () => {};
    const pausedAtLoad = new Promise<void>((resolve) => {
      pausedLoadStarted = resolve;
    });
    const { application } = fixture({
      // The source is read after an executor reads the operation and before
      // it claims it. Executor A waits there.
      loadSource: async () => {
        if (pauseNextLoad) {
          pauseNextLoad = false;
          pausedLoadStarted();
          await new Promise<void>((resolve) => {
            resumePaused = resolve;
          });
        }
        return source();
      },
      adapter: {
        async sendBulk() {
          sends += 1;
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-52",
            code: "provider_timeout",
          };
        },
        async reconcileBulk() {
          return {
            outcome: "ambiguous",
            providerCampaignId: "provider-campaign-52",
            code: "provider_result_ambiguous",
          };
        },
      },
    });
    const authorized = await authorize(application);
    const requested = await application.commands.sendNow({
      actor: owner,
      requestId: "bulk-send-race-0001",
      campaignId,
      authorizationId: authorized.authorization.id,
    });

    // Executor A reads the operation in `preparing`, then waits.
    pauseNextLoad = true;
    const executorA = application.scheduler.execute(requested.operation.id);
    await pausedAtLoad;
    // Executor B claims it, sends, and records an uncertain answer.
    const executorB = await application.scheduler.execute(
      requested.operation.id,
    );
    expect(executorB.state).toBe("ambiguous");
    expect(sends).toBe(1);

    // Executor A goes on from what it read before.
    resumePaused();
    await executorA.catch(() => null);

    expect(sends).toBe(1);
  });
});

// A button that cannot succeed must not show. The screen reads only the
// Owner's words, so this decides from them (#440).
describe("a retry can help only for a reason a retry can fix (#440)", () => {
  const link =
    "This campaign has a link that cannot open in an email. Open the campaign and save it, then send again.";

  it("says no for the link check, with or without the provider's answer", () => {
    expect(bulkSendRetryCanHelp(link)).toBe(false);
    expect(
      bulkSendRetryCanHelp(
        `The email provider confirmed that this campaign was not sent. ${link}`,
      ),
    ).toBe(false);
  });

  it("says no when the approving owner lost access", () => {
    expect(
      bulkSendRetryCanHelp(
        "This campaign was not sent, because the owner who approved it no longer has access. Another owner can approve it and send it.",
      ),
    ).toBe(false);
  });

  it("says no when the campaign was changed while the send was prepared", () => {
    expect(
      bulkSendRetryCanHelp(
        "This campaign was not sent, because it was changed while the send was being prepared. Send a test, approve it, then send it again.",
      ),
    ).toBe(false);
  });

  it("says yes when an earlier attempt may have gone out, and for any other reason", () => {
    expect(
      bulkSendRetryCanHelp(
        "This campaign was not sent, because an earlier attempt to send it may have gone out. Sending it now could send it twice. Check the earlier attempt in your email provider's account. Try the send again later. It is sent only when the provider shows that the earlier attempt did not go out.",
      ),
    ).toBe(true);
    expect(bulkSendRetryCanHelp("provider_timeout")).toBe(true);
    expect(bulkSendRetryCanHelp("bulk_artifact_publication_failed")).toBe(true);
    expect(bulkSendRetryCanHelp(null)).toBe(true);
  });
});
