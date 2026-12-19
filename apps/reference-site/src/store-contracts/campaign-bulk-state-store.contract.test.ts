import { beforeEach, describe, expect, it } from "vitest";

import {
  createCampaignId,
  createCampaignRevisionId,
  createInMemoryCampaignBulkStateStore,
  type CampaignBulkAudienceSnapshot,
  type CampaignBulkAuthorization,
  type CampaignBulkSchedule,
  type CampaignBulkSendArtifact,
  type CampaignBulkSendOperation,
  type CampaignBulkStateStore,
} from "@humber-foundry/application";
import { createSiteId } from "@humber-foundry/site-definition";

import { createD1CampaignBulkStateStore } from "../d1-campaign-bulk-state-store";
import type { D1DatabaseBinding } from "../d1-human-access-store";
import {
  migrationStatements,
  useMigratedTestDatabase,
} from "../test-support/migrated-test-database";

// One case list for the campaign bulk state store. Every case runs against
// the in-memory store and the D1 store, so the two cannot drift apart (#429).
//
// The cases cover the writes #304 changes: an audience snapshot whose
// recipients each hold a language, and a v3 send artifact that holds the
// email of each other complete language and only the total recipient count
// (ADR-0071). They also cover the refusal of a send whose stored revision
// holds a link that cannot open in an email (ADR-0071 section 9).

const { database } = useMigratedTestDatabase([
  "0001_human_access.sql",
  "0002_subscriber_ledger.sql",
  "0016_campaign_authoring.sql",
  "0021_campaign_test_delivery.sql",
  "0023_campaign_bulk_delivery.sql",
]);

const siteId = createSiteId("site_reference");
const campaignId = createCampaignId("20000000-0000-4000-8000-000000000304");
const revisionId = createCampaignRevisionId(
  "30000000-0000-4000-8000-000000000304",
);
const testExecutionId = "40000000-0000-4000-8000-000000000304";
const operationId = "60000000-0000-4000-8000-000000000304";
const subscribers = ["subscriber-en", "subscriber-fr"] as const;

beforeEach(async () => {
  // The D1 store reads its fences from these rows. The in-memory store is
  // given the same facts through its constructor.
  const seed = `
    INSERT INTO human_users (id, email, created_at)
    VALUES
      ('user-owner', 'owner@example.test', '2026-08-01T00:00:00.000Z'),
      ('user-editor', 'editor@example.test', '2026-08-01T00:00:00.000Z');
    INSERT INTO human_memberships (
      id, site_id, user_id, email, identity_issuer, identity_subject,
      role, status, created_at, updated_at
    ) VALUES
      (
        'membership-owner', 'site_reference', 'user-owner',
        'owner@example.test', 'https://access.example', 'owner',
        'owner', 'active', '2026-08-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z'
      ),
      (
        'membership-editor', 'site_reference', 'user-editor',
        'editor@example.test', 'https://access.example', 'editor',
        'editor', 'active', '2026-08-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z'
      );
    INSERT INTO campaigns (
      id, site_id, lifecycle_state, current_revision_id,
      version, created_at, updated_at
    ) VALUES (
      '${campaignId}', 'site_reference', 'draft', '${revisionId}', 1,
      '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
    );
    INSERT INTO campaign_revisions (
      id, site_id, campaign_id, revision_number, revision_json, created_at
    ) VALUES (
      '${revisionId}', 'site_reference', '${campaignId}', 1, '{}',
      '2026-08-01T00:00:00.000Z'
    );
    INSERT INTO campaign_test_deliveries (
      execution_id, site_id, actor_id, request_id, campaign_id,
      campaign_revision_id, binding_json, recipient_ids_json, state,
      attempt_number, attempt_lease_until, provider_campaign_id,
      provider_message_id, foundry_send_proof, failure_code, evidence_json,
      created_at, updated_at
    ) VALUES (
      '${testExecutionId}', 'site_reference', 'membership-editor',
      'test-request-304', '${campaignId}', '${revisionId}',
      '{"campaignFingerprint":"${"a".repeat(64)}","htmlFingerprint":"${"1".repeat(64)}","textFingerprint":"${"2".repeat(64)}","senderFingerprint":"${"3".repeat(64)}","providerConfigurationFingerprint":"${"4".repeat(64)}"}',
      '["membership-owner"]', 'accepted', 1, NULL, 'test-provider-304',
      'test-message-en,test-message-fr', '${"b".repeat(64)}', NULL,
      '{"providerCampaignId":"test-provider-304","providerMessageId":"test-message-en,test-message-fr","providerReceiptHash":"${"c".repeat(64)}"}',
      '2026-08-01T00:01:00.000Z', '2026-08-01T00:01:00.000Z'
    );
    INSERT INTO campaign_test_receipt_confirmations (
      execution_id, site_id, owner_actor_id, request_id, confirmed_at
    ) VALUES (
      '${testExecutionId}', 'site_reference', 'membership-owner',
      'confirm-request-304', '2026-08-01T00:02:00.000Z'
    );
    INSERT INTO subscribers (
      id, site_id, identity_key, email, state, created_at, updated_at
    ) VALUES
      (
        'subscriber-en', 'site_reference', '${"d".repeat(64)}',
        'reader@example.test', 'active',
        '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
      ),
      (
        'subscriber-fr', 'site_reference', '${"e".repeat(64)}',
        'lecteur@example.test', 'active',
        '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
      );
  `;
  for (const statement of migrationStatements(seed)) {
    await database.exec(statement);
  }
});

const factories: ReadonlyArray<
  readonly [string, () => CampaignBulkStateStore]
> = [
  [
    "in-memory",
    () =>
      createInMemoryCampaignBulkStateStore({
        currentRevision: () => revisionId,
        activeOwners: new Set(["membership-owner"]),
        activeSubscribers: new Set(subscribers),
      }),
  ],
  [
    "D1",
    () =>
      createD1CampaignBulkStateStore(database as unknown as D1DatabaseBinding),
  ],
];

const authorization: CampaignBulkAuthorization = {
  id: "50000000-0000-4000-8000-000000000304",
  siteId,
  campaignId,
  campaignRevisionId: revisionId,
  campaignFingerprint: "a".repeat(64),
  testExecutionId,
  testProviderReceiptHash: "c".repeat(64),
  testHtmlFingerprint: "1".repeat(64),
  testTextFingerprint: "2".repeat(64),
  testSenderFingerprint: "3".repeat(64),
  testProviderConfigurationFingerprint: "4".repeat(64),
  authorizationFingerprint: "e".repeat(64),
  ownerActorId: "membership-owner",
  state: "active",
  authorizedAt: "2026-08-01T00:03:00.000Z",
  invalidatedAt: null,
};

const operation: CampaignBulkSendOperation = {
  id: operationId,
  siteId,
  campaignId,
  campaignRevisionId: revisionId,
  authorizationId: authorization.id,
  scheduleId: null,
  scheduledInstant: null,
  stableSendKey: "2".repeat(64),
  state: "preparing",
  attempt: 0,
  leaseToken: null,
  leaseExpiresAt: null,
  audienceSnapshot: null,
  sendArtifact: null,
  sendArtifactHash: null,
  sendArtifactCommitSha: null,
  providerCampaignId: null,
  providerMessageId: null,
  providerSendProof: null,
  providerVerification: null,
  detail: null,
  createdAt: "2026-08-01T00:04:00.000Z",
  updatedAt: "2026-08-01T00:04:00.000Z",
};

function bilingualSnapshot(
  frenchLanguage = "fr",
  fingerprint = "4".repeat(64),
): CampaignBulkAudienceSnapshot {
  return {
    id: "70000000-0000-4000-8000-000000000304",
    fingerprint,
    subscriberIds: [...subscribers],
    recipients: [
      {
        subscriberId: "subscriber-en",
        identityKey: "d".repeat(64),
        address: "reader@example.test",
        language: "en",
      },
      {
        subscriberId: "subscriber-fr",
        identityKey: "e".repeat(64),
        address: "lecteur@example.test",
        language: frenchLanguage,
      },
    ],
    recipientCount: 2,
    resolvedAt: "2026-08-01T00:04:02.000Z",
  };
}

const bilingualArtifact: CampaignBulkSendArtifact = {
  version: "foundry.campaign-bulk-send-artifact.v3",
  operationId,
  stableSendKey: "2".repeat(64),
  siteId,
  campaignId,
  campaignRevisionId: revisionId,
  authorizationId: authorization.id,
  authorizationFingerprint: "e".repeat(64),
  campaignFingerprint: "a".repeat(64),
  senderIdentityId: "sender_primary",
  sender: { email: "sender@example.test", name: "Foundry Sender" },
  senderFingerprint: "3".repeat(64),
  providerConfigurationFingerprint: "4".repeat(64),
  complianceVersion: "footer-v1",
  audienceDefinition: { id: "canonical-consent-and-suppression", version: 1 },
  scheduledInstant: null,
  recipientCount: 2,
  subject: "Harbour news",
  htmlContent: '<html lang="en"><p>Exact body</p></html>',
  textContent: "Exact body",
  htmlFingerprint: "1".repeat(64),
  textFingerprint: "2".repeat(64),
  audienceFingerprint: "4".repeat(64),
  defaultLanguage: "en",
  languages: [
    {
      language: "fr",
      subject: "Nouvelles du port",
      htmlContent: '<html lang="fr"><p>Corps exact</p></html>',
      textContent: "Corps exact",
      htmlFingerprint: "5".repeat(64),
      textFingerprint: "6".repeat(64),
    },
  ],
};

async function claimedOperation(store: CampaignBulkStateStore) {
  await store.saveAuthorization({
    requestId: "bulk-owner-authorization-304",
    inputHash: "1".repeat(64),
    authorization,
  });
  await store.createSendOperation({
    requestId: "bulk-send-operation-304",
    inputHash: "3".repeat(64),
    operation,
  });
  const claimed = await store.claimOperation({
    siteId,
    operationId,
    expectedCampaignRevisionId: revisionId,
    expectedOwnerActorId: "membership-owner",
    heldLeaseToken: null,
    now: "2026-08-01T00:04:01.000Z",
    leaseToken: "lease-304",
    leaseExpiresAt: "2026-08-01T00:09:01.000Z",
  });
  expect(claimed).not.toBeNull();
  return claimed!;
}

function dueSchedule(id: string, executeAtUtc: string): CampaignBulkSchedule {
  return {
    id,
    siteId,
    campaignId,
    authorizationId: authorization.id,
    localDateTime: executeAtUtc.slice(0, 19),
    ianaTimeZone: "UTC",
    utcOffsetChoice: "+00:00",
    executeAtUtc,
    timeZoneDatabaseVersion: "2026a",
    activatedBy: "membership-owner",
    state: "active",
    createdAt: "2026-08-01T00:05:00.000Z",
    updatedAt: "2026-08-01T00:05:00.000Z",
  };
}

describe.each(factories)("campaign bulk state store: %s", (_name, create) => {
  it("keeps each recipient's language and the v3 artifact exactly as saved", async () => {
    const store = create();
    const saved = await store.saveAudienceSnapshot({
      operation: await claimedOperation(store),
      snapshot: bilingualSnapshot(),
      sendArtifact: bilingualArtifact,
      sendArtifactHash: "7".repeat(64),
      now: "2026-08-01T00:04:02.000Z",
    });

    expect(saved?.audienceSnapshot).toEqual(bilingualSnapshot());
    expect(saved?.sendArtifact).toEqual(bilingualArtifact);
    const read = await store.findOperation({ siteId, operationId });
    expect(read?.audienceSnapshot).toEqual(bilingualSnapshot());
    expect(read?.sendArtifact).toEqual(bilingualArtifact);
  });

  it("holds the total recipient count only, with no count per language", async () => {
    const store = create();
    await store.saveAudienceSnapshot({
      operation: await claimedOperation(store),
      snapshot: bilingualSnapshot(),
      sendArtifact: bilingualArtifact,
      sendArtifactHash: "7".repeat(64),
      now: "2026-08-01T00:04:02.000Z",
    });

    const read = await store.findOperation({ siteId, operationId });
    expect(read?.sendArtifact?.recipientCount).toBe(2);
    for (const language of read?.sendArtifact?.languages ?? []) {
      expect(Object.keys(language).sort()).toEqual(
        [
          "htmlContent",
          "htmlFingerprint",
          "language",
          "subject",
          "textContent",
          "textFingerprint",
        ].sort(),
      );
    }
  });

  it("refuses to change a recipient's language once the provider attempt has opened", async () => {
    const store = create();
    const saved = await store.saveAudienceSnapshot({
      operation: await claimedOperation(store),
      snapshot: bilingualSnapshot(),
      sendArtifact: bilingualArtifact,
      sendArtifactHash: "7".repeat(64),
      now: "2026-08-01T00:04:02.000Z",
    });
    const committed = await store.recordArtifactPublication({
      operation: saved!,
      outcome: { outcome: "committed", commitSha: "8".repeat(40) },
      now: "2026-08-01T00:04:03.000Z",
    });
    const attempting = await store.beginProviderAttempt({
      operation: committed,
      activeSubscriberIds: [...subscribers],
      providerCampaignId: "provider-campaign-304",
      providerSendProof: "9".repeat(64),
      now: "2026-08-01T00:04:04.000Z",
    });
    expect(attempting?.audienceSnapshot).toEqual(bilingualSnapshot());

    await expect(
      store.saveAudienceSnapshot({
        operation: attempting!,
        snapshot: bilingualSnapshot("en", "0".repeat(64)),
        sendArtifact: bilingualArtifact,
        sendArtifactHash: "7".repeat(64),
        now: "2026-08-01T00:04:05.000Z",
      }),
    ).resolves.toBeNull();
    const read = await store.findOperation({ siteId, operationId });
    expect(read?.audienceSnapshot).toEqual(bilingualSnapshot());
  });

  it("ends a refused preparation as blocked, with its reason and no lease", async () => {
    const store = create();
    const claimed = await claimedOperation(store);

    const refused = await store.recordPreparationRefusal({
      operation: claimed,
      reason: "bulk_send_link_cannot_open",
      now: "2026-08-01T00:04:02.000Z",
    });

    expect(refused).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
      leaseToken: null,
      leaseExpiresAt: null,
      audienceSnapshot: null,
      sendArtifact: null,
      providerSendProof: null,
      updatedAt: "2026-08-01T00:04:02.000Z",
    });
    await expect(store.findOperation({ siteId, operationId })).resolves.toEqual(
      refused,
    );
  });

  it("refuses to end a preparation it does not hold the lease for", async () => {
    const store = create();
    const claimed = await claimedOperation(store);

    await expect(
      store.recordPreparationRefusal({
        operation: { ...claimed, leaseToken: "another-lease" },
        reason: "bulk_send_link_cannot_open",
        now: "2026-08-01T00:04:02.000Z",
      }),
    ).rejects.toThrow("bulk_execution_lease_lost");
    const read = await store.findOperation({ siteId, operationId });
    expect(read).toMatchObject({ state: "preparing", detail: null });
  });

  it("refuses to end a send as blocked once the provider attempt has opened", async () => {
    const store = create();
    const saved = await store.saveAudienceSnapshot({
      operation: await claimedOperation(store),
      snapshot: bilingualSnapshot(),
      sendArtifact: bilingualArtifact,
      sendArtifactHash: "7".repeat(64),
      now: "2026-08-01T00:04:02.000Z",
    });
    const committed = await store.recordArtifactPublication({
      operation: saved!,
      outcome: { outcome: "committed", commitSha: "8".repeat(40) },
      now: "2026-08-01T00:04:03.000Z",
    });
    const attempting = await store.beginProviderAttempt({
      operation: committed,
      activeSubscriberIds: [...subscribers],
      providerCampaignId: "provider-campaign-304",
      providerSendProof: "9".repeat(64),
      now: "2026-08-01T00:04:04.000Z",
    });

    await expect(
      store.recordPreparationRefusal({
        operation: attempting!,
        reason: "bulk_send_link_cannot_open",
        now: "2026-08-01T00:04:05.000Z",
      }),
    ).rejects.toThrow("bulk_execution_lease_lost");
    const read = await store.findOperation({ siteId, operationId });
    expect(read).toMatchObject({ state: "attempting" });
  });

  // #440: a send that ended blocked before any provider request no longer
  // holds the campaign's one send. When it is claimed again it holds it once
  // more, and a schedule that comes due then must not make a second send.
  it("blocks a due schedule while another send of the campaign can still run", async () => {
    const store = create();
    const blocked = await store.recordPreparationRefusal({
      operation: await claimedOperation(store),
      reason: "bulk_send_link_cannot_open",
      now: "2026-08-01T00:04:02.000Z",
    });
    expect(blocked.state).toBe("blocked");
    const scheduleId = "80000000-0000-4000-8000-000000000440";
    await store.activateSchedule({
      requestId: "bulk-schedule-440",
      inputHash: "5".repeat(64),
      schedule: dueSchedule(scheduleId, "2026-08-01T00:10:00.000Z"),
    });
    const reclaimed = await store.claimOperation({
      siteId,
      operationId,
      expectedCampaignRevisionId: revisionId,
      expectedOwnerActorId: "membership-owner",
      heldLeaseToken: null,
      now: "2026-08-01T00:06:00.000Z",
      leaseToken: "lease-440",
      leaseExpiresAt: "2026-08-01T00:07:00.000Z",
    });
    expect(reclaimed?.state).toBe("preparing");

    await expect(
      store.claimDueSchedule({
        now: "2026-08-01T00:10:30.000Z",
        latenessCutoff: "2026-08-01T00:00:00.000Z",
        leaseToken: "lease-claim-440",
        leaseExpiresAt: "2026-08-01T00:15:30.000Z",
        createOperationId: () => "60000000-0000-4000-8000-000000000440",
      }),
    ).resolves.toBeNull();
    await expect(
      store.findOperation({
        siteId,
        operationId: "60000000-0000-4000-8000-000000000440",
      }),
    ).resolves.toBeNull();
    const state = await store.findCampaignBulkState({ siteId, campaignId });
    expect(state.schedule).toBeNull();
    expect(state.operation?.id).toBe(operationId);
  });
});
