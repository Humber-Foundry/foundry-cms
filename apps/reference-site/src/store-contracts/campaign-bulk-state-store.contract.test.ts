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
  "0044_bulk_send_replace_blocked.sql",
]);

const siteId = createSiteId("site_reference");
const campaignId = createCampaignId("20000000-0000-4000-8000-000000000304");
const revisionId = createCampaignRevisionId(
  "30000000-0000-4000-8000-000000000304",
);
const testExecutionId = "40000000-0000-4000-8000-000000000304";
// The revision a save writes, with its own delivered and confirmed test.
const savedRevisionId = createCampaignRevisionId(
  "30000000-0000-4000-8000-000000000440",
);
const savedTestExecutionId = "40000000-0000-4000-8000-000000000440";
const operationId = "60000000-0000-4000-8000-000000000304";
const subscribers = ["subscriber-en", "subscriber-fr"] as const;

// The in-memory store learns a save and an Owner's lost access through these
// two values. The D1 store learns them from the rows (#440).
let inMemoryRevision = revisionId;
let inMemoryOwners = new Set(["membership-owner"]);

beforeEach(async () => {
  inMemoryRevision = revisionId;
  inMemoryOwners = new Set(["membership-owner"]);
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
    INSERT INTO campaign_revisions (
      id, site_id, campaign_id, revision_number, revision_json, created_at
    ) VALUES (
      '${savedRevisionId}', 'site_reference', '${campaignId}', 2, '{}',
      '2026-08-01T00:30:00.000Z'
    );
    INSERT INTO campaign_test_deliveries (
      execution_id, site_id, actor_id, request_id, campaign_id,
      campaign_revision_id, binding_json, recipient_ids_json, state,
      attempt_number, attempt_lease_until, provider_campaign_id,
      provider_message_id, foundry_send_proof, failure_code, evidence_json,
      created_at, updated_at
    ) VALUES (
      '${savedTestExecutionId}', 'site_reference', 'membership-editor',
      'test-request-440', '${campaignId}', '${savedRevisionId}',
      '{"campaignFingerprint":"${"f".repeat(64)}","htmlFingerprint":"${"1".repeat(64)}","textFingerprint":"${"2".repeat(64)}","senderFingerprint":"${"3".repeat(64)}","providerConfigurationFingerprint":"${"4".repeat(64)}"}',
      '["membership-owner"]', 'accepted', 1, NULL, 'test-provider-440',
      'test-message-440', '${"b".repeat(64)}', NULL,
      '{"providerCampaignId":"test-provider-440","providerMessageId":"test-message-440","providerReceiptHash":"${"c".repeat(64)}"}',
      '2026-08-01T00:31:00.000Z', '2026-08-01T00:31:00.000Z'
    );
    INSERT INTO campaign_test_receipt_confirmations (
      execution_id, site_id, owner_actor_id, request_id, confirmed_at
    ) VALUES (
      '${savedTestExecutionId}', 'site_reference', 'membership-owner',
      'confirm-request-440', '2026-08-01T00:32:00.000Z'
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
        currentRevision: () => inMemoryRevision,
        activeOwners: inMemoryOwners,
        activeSubscribers: new Set(subscribers),
        clock: () => new Date("2026-08-01T00:30:00.000Z"),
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
  providerAbsenceConfirmedAt: null,
  rowVersion: 0,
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
    expectedRowVersion: 0,
    heldLeaseToken: null,
    now: "2026-08-01T00:04:01.000Z",
    leaseToken: "lease-304",
    leaseExpiresAt: "2026-08-01T00:09:01.000Z",
  });
  expect(claimed).not.toBeNull();
  return claimed!;
}

const savedAuthorization: CampaignBulkAuthorization = {
  ...authorization,
  id: "50000000-0000-4000-8000-000000000440",
  campaignRevisionId: savedRevisionId,
  campaignFingerprint: "f".repeat(64),
  testExecutionId: savedTestExecutionId,
  authorizationFingerprint: "d".repeat(64),
  authorizedAt: "2026-08-01T00:33:00.000Z",
};

const replacementId = "60000000-0000-4000-8000-000000000441";

const replacement: CampaignBulkSendOperation = {
  ...operation,
  id: replacementId,
  campaignRevisionId: savedRevisionId,
  authorizationId: savedAuthorization.id,
  stableSendKey: "3".repeat(64),
  createdAt: "2026-08-01T00:34:00.000Z",
  updatedAt: "2026-08-01T00:34:00.000Z",
};

/** The Owner saves the campaign: its current revision changes. */
async function saveCampaign(name: string) {
  if (name === "in-memory") {
    inMemoryRevision = savedRevisionId;
    return;
  }
  await database
    .prepare(
      `UPDATE campaigns SET current_revision_id = ?1, version = 2,
         updated_at = '2026-08-01T00:30:00.000Z'
       WHERE id = ?2`,
    )
    .bind(savedRevisionId, campaignId)
    .run();
}

/** The Owner who approved the send loses access. */
async function removeOwner(name: string) {
  if (name === "in-memory") {
    inMemoryOwners.delete("membership-owner");
    return;
  }
  // A site keeps at least one Owner, so a second Owner joins first.
  for (const statement of migrationStatements(`
    INSERT OR IGNORE INTO human_users (id, email, created_at)
    VALUES ('user-owner-2', 'owner2@example.test', '2026-08-01T00:00:00.000Z');
    INSERT OR IGNORE INTO human_memberships (
      id, site_id, user_id, email, identity_issuer, identity_subject,
      role, status, created_at, updated_at
    ) VALUES (
      'membership-owner-2', 'site_reference', 'user-owner-2',
      'owner2@example.test', 'https://access.example', 'owner-2',
      'owner', 'active', '2026-08-01T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z'
    );
  `)) {
    await database.exec(statement);
  }
  await database
    .prepare(
      `UPDATE human_memberships SET status = 'suspended',
         updated_at = '2026-08-01T00:30:00.000Z'
       WHERE id = 'membership-owner'`,
    )
    .run();
}

/** The Owner who approved the send gets access back. */
async function restoreOwner(name: string) {
  if (name === "in-memory") {
    inMemoryOwners.add("membership-owner");
    return;
  }
  await database
    .prepare(
      `UPDATE human_memberships SET status = 'active',
         updated_at = '2026-08-01T00:31:00.000Z'
       WHERE id = 'membership-owner'`,
    )
    .run();
}

/** Save, test and approve the campaign again, then make a new send. */
async function sendSavedCampaign(store: CampaignBulkStateStore) {
  await store.saveAuthorization({
    requestId: "bulk-owner-authorization-440",
    inputHash: "6".repeat(64),
    authorization: savedAuthorization,
  });
  return store.createSendOperation({
    requestId: "bulk-send-operation-440",
    inputHash: "7".repeat(64),
    operation: replacement,
  });
}

/** An operation whose provider attempt has opened. */
async function attemptingOperation(store: CampaignBulkStateStore) {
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
  expect(attempting?.state).toBe("attempting");
  return attempting!;
}

/** An attempt the provider's answer left uncertain. */
async function ambiguousOperation(store: CampaignBulkStateStore) {
  return store.recordProviderOutcome({
    operation: await attemptingOperation(store),
    outcome: {
      outcome: "ambiguous",
      providerCampaignId: "provider-campaign-304",
      code: "provider_result_ambiguous",
    },
    now: "2026-08-01T00:04:05.000Z",
  });
}

/** Reads the operation, then claims it from that read, as an executor does. */
async function claimAgain(store: CampaignBulkStateStore, now: string) {
  const read = await store.findOperation({ siteId, operationId });
  return store.claimOperation({
    siteId,
    operationId,
    expectedCampaignRevisionId: revisionId,
    expectedOwnerActorId: "membership-owner",
    expectedRowVersion: read!.rowVersion,
    heldLeaseToken: null,
    now,
    leaseToken: "lease-again",
    leaseExpiresAt: "2026-08-01T01:00:00.000Z",
  });
}

/**
 * A claim made from an earlier read of the operation, at a time when every
 * lease has expired. Only the read's row version can make it take nothing.
 */
function staleClaim(
  store: CampaignBulkStateStore,
  read: CampaignBulkSendOperation,
) {
  return store.claimOperation({
    siteId,
    operationId: read.id,
    expectedCampaignRevisionId: read.campaignRevisionId,
    expectedOwnerActorId: "membership-owner",
    expectedRowVersion: read.rowVersion,
    heldLeaseToken: null,
    now: "2026-08-01T02:00:00.000Z",
    leaseToken: "lease-stale",
    leaseExpiresAt: "2026-08-01T02:05:00.000Z",
  });
}

/** The provider's answer that the attempt went out. */
const verifiedOutcome = {
  outcome: "verified",
  providerCampaignId: "provider-campaign-304",
  providerMessageIds: ["provider-message-304"],
} as const;

/** An uncertain attempt that the provider then showed went out. */
async function verifiedOperation(store: CampaignBulkStateStore) {
  return store.recordProviderOutcome({
    operation: await ambiguousOperation(store),
    outcome: verifiedOutcome,
    now: "2026-08-01T00:04:06.000Z",
  });
}

/**
 * Every store method that writes an operation row. Each one must advance
 * the row version (#478).
 */
const operationRowWrites = [
  "createSendOperation",
  "claimDueSchedule",
  "claimOperation",
  "saveAudienceSnapshot",
  "recordArtifactPublication",
  "releaseLease",
  "recordPreparationRefusal",
  "recordProviderAbsence",
  "recordEarlierAttemptNotRuledOut",
  "beginProviderAttempt",
  "recordProviderOutcome",
  "confirmProviderAcceptance",
] as const;

/** Every other store method. None writes an operation row. */
const otherStoreMethods = [
  "recordAudit",
  "findAuthorizationByRequest",
  "findAuthorization",
  "saveAuthorization",
  "activateSchedule",
  "cancelSchedule",
  "findOperation",
  "listReconciliationCandidates",
  "listConfirmedAbsentOperations",
  "recordEvent",
  "findCampaignBulkState",
] as const;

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

describe.each(factories)("campaign bulk state store: %s", (name, create) => {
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

  // #478: an executor reads the operation, then claims it. A claim made from
  // a read that another executor has since moved on must take nothing, or a
  // second provider request can follow.
  it("refuses a claim when the operation changed since the caller read it", async () => {
    const store = create();
    const uncertain = await ambiguousOperation(store);
    expect(uncertain.attempt).toBe(1);

    // This caller read the operation after the first claim, before the
    // provider attempt opened.
    await expect(
      store.claimOperation({
        siteId,
        operationId,
        expectedCampaignRevisionId: revisionId,
        expectedOwnerActorId: "membership-owner",
        expectedRowVersion: 1,
        heldLeaseToken: null,
        now: "2026-08-01T01:00:00.000Z",
        leaseToken: "lease-stale",
        leaseExpiresAt: "2026-08-01T01:05:00.000Z",
      }),
    ).resolves.toBeNull();
    // This caller read it before the first claim.
    await expect(
      store.claimOperation({
        siteId,
        operationId,
        expectedCampaignRevisionId: revisionId,
        expectedOwnerActorId: "membership-owner",
        expectedRowVersion: 0,
        heldLeaseToken: null,
        now: "2026-08-01T01:00:00.000Z",
        leaseToken: "lease-stale",
        leaseExpiresAt: "2026-08-01T01:05:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(store.findOperation({ siteId, operationId })).resolves.toEqual(
      uncertain,
    );

    // A caller that read the operation as it is now can claim it.
    const claimed = await store.claimOperation({
      siteId,
      operationId,
      expectedCampaignRevisionId: revisionId,
      expectedOwnerActorId: "membership-owner",
      expectedRowVersion: uncertain.rowVersion,
      heldLeaseToken: null,
      now: "2026-08-01T01:00:00.000Z",
      leaseToken: "lease-current",
      leaseExpiresAt: "2026-08-01T01:05:00.000Z",
    });
    expect(claimed).toMatchObject({
      state: "ambiguous",
      attempt: 2,
      leaseToken: "lease-current",
    });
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
      expectedRowVersion: blocked.rowVersion,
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

  // #440, way in 1: the Owner saves the campaign while its send is prepared.
  it("lets a new send replace one a save stopped during preparation", async () => {
    const store = create();
    await claimedOperation(store);
    await saveCampaign(name);

    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({
      state: "blocked",
      detail: "campaign_revision_changed",
      providerSendProof: null,
      leaseToken: null,
    });
    const replaced = await sendSavedCampaign(store);

    expect(replaced.value).toMatchObject({
      id: replacementId,
      state: "preparing",
    });
    const state = await store.findCampaignBulkState({ siteId, campaignId });
    expect(state.operation?.id).toBe(replacementId);
    expect(state.authorization?.id).toBe(savedAuthorization.id);
  });

  // #440, way in 2: the link check stopped a scheduled send.
  it("lets a new schedule and send replace one the link check stopped", async () => {
    const store = create();
    await store.recordPreparationRefusal({
      operation: await claimedOperation(store),
      reason: "bulk_send_link_cannot_open",
      now: "2026-08-01T00:04:02.000Z",
    });
    await saveCampaign(name);
    await store.saveAuthorization({
      requestId: "bulk-owner-authorization-440",
      inputHash: "6".repeat(64),
      authorization: savedAuthorization,
    });
    const scheduleId = "80000000-0000-4000-8000-000000000441";
    await store.activateSchedule({
      requestId: "bulk-schedule-441",
      inputHash: "8".repeat(64),
      schedule: {
        ...dueSchedule(scheduleId, "2026-08-01T00:40:00.000Z"),
        authorizationId: savedAuthorization.id,
        createdAt: "2026-08-01T00:35:00.000Z",
        updatedAt: "2026-08-01T00:35:00.000Z",
      },
    });

    const claimed = await store.claimDueSchedule({
      now: "2026-08-01T00:40:30.000Z",
      latenessCutoff: "2026-08-01T00:30:00.000Z",
      leaseToken: "lease-claim-441",
      leaseExpiresAt: "2026-08-01T00:45:30.000Z",
      createOperationId: () => replacementId,
    });

    expect(claimed).toMatchObject({
      id: replacementId,
      scheduleId,
      campaignRevisionId: savedRevisionId,
      state: "preparing",
    });
    const state = await store.findCampaignBulkState({ siteId, campaignId });
    expect(state.operation?.id).toBe(replacementId);
  });

  // #440: the Owner who approved the send lost access during preparation.
  it("ends a send being prepared as blocked when its Owner loses access", async () => {
    const store = create();
    await claimedOperation(store);
    await removeOwner(name);

    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({
      state: "blocked",
      detail: "owner_authority_revoked",
    });
    const state = await store.findCampaignBulkState({ siteId, campaignId });
    expect(state.authorization).toBeNull();
  });

  // #440, way in 3: the provider answered not_sent for an opened attempt.
  it("ends an attempt the provider never got as blocked, never sends it again, and lets a new send replace it", async () => {
    const store = create();
    const ambiguous = await ambiguousOperation(store);
    expect(ambiguous.state).toBe("ambiguous");

    const ended = await store.recordProviderAbsence({
      operation: ambiguous,
      reason: "bulk_send_link_cannot_open",
      now: "2026-08-01T00:20:00.000Z",
    });

    expect(ended).toMatchObject({
      state: "blocked",
      detail: "bulk_send_link_cannot_open",
      providerSendProof: "9".repeat(64),
      providerAbsenceConfirmedAt: "2026-08-01T00:20:00.000Z",
      leaseToken: null,
    });
    // Its authority is still current, and still it is never claimed again.
    await expect(
      claimAgain(store, "2026-08-01T00:21:00.000Z"),
    ).resolves.toBeNull();
    await expect(
      store.listConfirmedAbsentOperations({ siteId, campaignId }),
    ).resolves.toEqual([ended]);

    await saveCampaign(name);
    const replaced = await sendSavedCampaign(store);
    expect(replaced.value.id).toBe(replacementId);
    await expect(store.findOperation({ siteId, operationId })).resolves.toEqual(
      ended,
    );
  });

  it("records an absence only for an uncertain attempt the caller read last", async () => {
    const store = create();
    const ambiguous = await ambiguousOperation(store);

    await expect(
      store.recordProviderAbsence({
        operation: { ...ambiguous, updatedAt: "2026-08-01T00:04:04.500Z" },
        reason: "bulk_send_link_cannot_open",
        now: "2026-08-01T00:20:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(store.findOperation({ siteId, operationId })).resolves.toEqual(
      ambiguous,
    );
  });

  it("records no absence for a send still being prepared", async () => {
    const store = create();
    const claimed = await claimedOperation(store);

    await expect(
      store.recordProviderAbsence({
        operation: claimed,
        reason: "bulk_send_link_cannot_open",
        now: "2026-08-01T00:20:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({
      state: "preparing",
      providerAbsenceConfirmedAt: null,
    });
  });

  // #440: a blocked send that may have reached the provider is never replaced.
  it("never replaces a blocked send that holds a provider proof and no confirmed absence", async () => {
    const store = create();
    const failed = await store.recordProviderOutcome({
      operation: await attemptingOperation(store),
      outcome: { outcome: "rejected", code: "provider_bulk_send_rejected" },
      now: "2026-08-01T00:04:05.000Z",
    });
    expect(failed.state).toBe("failed");
    // The Owner's retry claims it again, with its proof, and a save stops it.
    await expect(
      claimAgain(store, "2026-08-01T00:10:00.000Z"),
    ).resolves.toMatchObject({ state: "preparing" });
    await saveCampaign(name);
    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({
      state: "blocked",
      providerSendProof: "9".repeat(64),
      providerAbsenceConfirmedAt: null,
    });

    await expect(sendSavedCampaign(store)).rejects.toThrow(
      "bulk_send_already_exists",
    );
    await expect(
      store.activateSchedule({
        requestId: "bulk-schedule-442",
        inputHash: "9".repeat(64),
        schedule: {
          ...dueSchedule(
            "80000000-0000-4000-8000-000000000442",
            "2026-08-01T00:40:00.000Z",
          ),
          authorizationId: savedAuthorization.id,
        },
      }),
    ).rejects.toThrow("bulk_send_already_exists");
  });

  // #440: a send that reached, or may have reached, the provider is never
  // replaced, and a send that can still run is never replaced either.
  it.each([
    [
      "preparing",
      async (store: CampaignBulkStateStore) => claimedOperation(store),
    ],
    ["attempting", attemptingOperation],
    ["ambiguous", ambiguousOperation],
    [
      "provider_queued",
      async (store: CampaignBulkStateStore) =>
        store.recordProviderOutcome({
          operation: await attemptingOperation(store),
          outcome: {
            outcome: "accepted",
            providerCampaignId: "provider-campaign-304",
            providerMessageId: null,
          },
          now: "2026-08-01T00:04:05.000Z",
        }),
    ],
    [
      "failed",
      async (store: CampaignBulkStateStore) =>
        store.recordProviderOutcome({
          operation: await attemptingOperation(store),
          outcome: { outcome: "rejected", code: "provider_bulk_send_rejected" },
          now: "2026-08-01T00:04:05.000Z",
        }),
    ],
  ] as const)("never replaces a send that is %s", async (state, reach) => {
    const store = create();
    await expect(reach(store)).resolves.toMatchObject({ state });

    await expect(
      store.createSendOperation({
        requestId: "bulk-send-operation-443",
        inputHash: "7".repeat(64),
        operation: {
          ...replacement,
          campaignRevisionId: revisionId,
          authorizationId: authorization.id,
        },
      }),
    ).rejects.toThrow("bulk_send_already_exists");
    const state440 = await store.findCampaignBulkState({ siteId, campaignId });
    expect(state440.operation?.id).toBe(operationId);
  });

  // #440 1(b): a replacement whose replaced attempt may have gone out.
  it("ends a replacement as failed before its first provider request, and keeps it LIVE while it is failed", async () => {
    const store = create();
    const claimed = await claimedOperation(store);

    const ended = await store.recordEarlierAttemptNotRuledOut({
      operation: claimed,
      now: "2026-08-01T00:04:02.000Z",
    });

    expect(ended).toMatchObject({
      state: "failed",
      detail: "bulk_send_earlier_attempt_not_ruled_out",
      providerSendProof: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    // While it is failed it holds the campaign's one send, so no new send
    // can be made for the campaign.
    await saveCampaign(name);
    await expect(sendSavedCampaign(store)).rejects.toThrow(
      "bulk_send_already_exists",
    );
  });

  it("refuses to end a send as failed once its provider attempt has opened", async () => {
    const store = create();
    const attempting = await attemptingOperation(store);

    await expect(
      store.recordEarlierAttemptNotRuledOut({
        operation: attempting,
        now: "2026-08-01T00:04:05.000Z",
      }),
    ).rejects.toThrow("bulk_execution_lease_lost");
    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({ state: "attempting" });
  });

  // #478: a claim takes nothing when any write touched the operation row
  // after the caller read it. Every write is listed here, so a new one cannot
  // be missed.
  describe("every write to an operation row makes a claim from an earlier read take nothing (#478)", () => {
    it("lists every store method as a write to an operation row or not", () => {
      const store = create();
      expect(Object.keys(store).sort()).toEqual(
        [...operationRowWrites, ...otherStoreMethods].sort(),
      );
    });

    it("starts a new operation at row version 0", async () => {
      const store = create();
      await store.saveAuthorization({
        requestId: "bulk-owner-authorization-478",
        inputHash: "1".repeat(64),
        authorization,
      });
      const created = await store.createSendOperation({
        requestId: "bulk-send-operation-478",
        inputHash: "3".repeat(64),
        operation,
      });
      expect(created.value.rowVersion).toBe(0);
      await expect(
        store.findOperation({ siteId, operationId }),
      ).resolves.toMatchObject({ rowVersion: 0 });
    });

    it("starts an operation a due schedule makes at row version 0", async () => {
      const store = create();
      await store.saveAuthorization({
        requestId: "bulk-owner-authorization-478",
        inputHash: "1".repeat(64),
        authorization,
      });
      await store.activateSchedule({
        requestId: "bulk-schedule-478",
        inputHash: "5".repeat(64),
        schedule: dueSchedule(
          "80000000-0000-4000-8000-000000000478",
          "2026-08-01T00:10:00.000Z",
        ),
      });
      const claimedDue = await store.claimDueSchedule({
        now: "2026-08-01T00:10:30.000Z",
        latenessCutoff: "2026-08-01T00:00:00.000Z",
        leaseToken: "lease-due-478",
        leaseExpiresAt: "2026-08-01T00:15:30.000Z",
        createOperationId: () => "60000000-0000-4000-8000-000000000478",
      });
      expect(claimedDue).not.toBeNull();
      await expect(
        store.findOperation({
          siteId,
          operationId: "60000000-0000-4000-8000-000000000478",
        }),
      ).resolves.toMatchObject({ rowVersion: 0 });
    });

    // Each case reads the operation, makes one write, and returns the read.
    const writes: ReadonlyArray<
      readonly [
        string,
        (store: CampaignBulkStateStore) => Promise<CampaignBulkSendOperation>,
      ]
    > = [
      [
        "claimOperation",
        async (store) => {
          await store.saveAuthorization({
            requestId: "bulk-owner-authorization-304",
            inputHash: "1".repeat(64),
            authorization,
          });
          const created = await store.createSendOperation({
            requestId: "bulk-send-operation-304",
            inputHash: "3".repeat(64),
            operation,
          });
          await claimAgain(store, "2026-08-01T00:04:01.000Z");
          return created.value;
        },
      ],
      [
        "saveAudienceSnapshot",
        async (store) => {
          const read = await claimedOperation(store);
          await store.saveAudienceSnapshot({
            operation: read,
            snapshot: bilingualSnapshot(),
            sendArtifact: bilingualArtifact,
            sendArtifactHash: "7".repeat(64),
            now: "2026-08-01T00:04:02.000Z",
          });
          return read;
        },
      ],
      [
        "recordArtifactPublication",
        async (store) => {
          const read = (await store.saveAudienceSnapshot({
            operation: await claimedOperation(store),
            snapshot: bilingualSnapshot(),
            sendArtifact: bilingualArtifact,
            sendArtifactHash: "7".repeat(64),
            now: "2026-08-01T00:04:02.000Z",
          }))!;
          await store.recordArtifactPublication({
            operation: read,
            outcome: { outcome: "committed", commitSha: "8".repeat(40) },
            now: "2026-08-01T00:04:03.000Z",
          });
          return read;
        },
      ],
      [
        "releaseLease",
        async (store) => {
          const read = await claimedOperation(store);
          await store.releaseLease({
            operation: read,
            now: "2026-08-01T00:04:02.000Z",
          });
          return read;
        },
      ],
      [
        "recordPreparationRefusal",
        async (store) => {
          const read = await claimedOperation(store);
          await store.recordPreparationRefusal({
            operation: read,
            reason: "bulk_send_link_cannot_open",
            now: "2026-08-01T00:04:02.000Z",
          });
          return read;
        },
      ],
      [
        "recordProviderAbsence",
        async (store) => {
          const read = await ambiguousOperation(store);
          await store.recordProviderAbsence({
            operation: read,
            reason: "bulk_send_link_cannot_open",
            now: "2026-08-01T00:20:00.000Z",
          });
          return read;
        },
      ],
      [
        "recordEarlierAttemptNotRuledOut",
        async (store) => {
          const read = await claimedOperation(store);
          await store.recordEarlierAttemptNotRuledOut({
            operation: read,
            now: "2026-08-01T00:04:02.000Z",
          });
          return read;
        },
      ],
      [
        "beginProviderAttempt",
        async (store) => {
          const saved = await store.saveAudienceSnapshot({
            operation: await claimedOperation(store),
            snapshot: bilingualSnapshot(),
            sendArtifact: bilingualArtifact,
            sendArtifactHash: "7".repeat(64),
            now: "2026-08-01T00:04:02.000Z",
          });
          const read = await store.recordArtifactPublication({
            operation: saved!,
            outcome: { outcome: "committed", commitSha: "8".repeat(40) },
            now: "2026-08-01T00:04:03.000Z",
          });
          await store.beginProviderAttempt({
            operation: read,
            activeSubscriberIds: [...subscribers],
            providerCampaignId: "provider-campaign-304",
            providerSendProof: "9".repeat(64),
            now: "2026-08-01T00:04:04.000Z",
          });
          return read;
        },
      ],
      [
        "recordProviderOutcome (an uncertain answer)",
        async (store) => {
          const read = await attemptingOperation(store);
          await store.recordProviderOutcome({
            operation: read,
            outcome: {
              outcome: "ambiguous",
              providerCampaignId: "provider-campaign-304",
              code: "provider_result_ambiguous",
            },
            now: "2026-08-01T00:04:05.000Z",
          });
          return read;
        },
      ],
      [
        "recordProviderOutcome (the provider's verification)",
        async (store) => {
          const read = await ambiguousOperation(store);
          await store.recordProviderOutcome({
            operation: read,
            outcome: verifiedOutcome,
            now: "2026-08-01T00:04:06.000Z",
          });
          return read;
        },
      ],
      [
        "confirmProviderAcceptance",
        async (store) => {
          const read = await verifiedOperation(store);
          for (const identityKey of ["d".repeat(64), "e".repeat(64)]) {
            await store.recordEvent({
              eventId: identityKey.slice(0, 1).repeat(63) + "8",
              payloadFingerprint: "9".repeat(64),
              siteId,
              operationId,
              providerCampaignId: "provider-campaign-304",
              providerMessageId: "provider-message-304",
              providerSendProof: "9".repeat(64),
              recipientIdentityKey: identityKey,
              type: "delivered",
              occurredAt: "2026-08-01T00:04:07.000Z",
              receivedAt: "2026-08-01T00:04:07.000Z",
              source: "webhook",
            });
          }
          await expect(
            store.confirmProviderAcceptance({
              siteId,
              operationId,
              providerCampaignId: "provider-campaign-304",
              providerMessageIds: ["provider-message-304"],
              now: "2026-08-01T00:04:08.000Z",
            }),
          ).resolves.toMatchObject({ state: "sent" });
          return read;
        },
      ],
      [
        "the save trigger (campaign_edit_invalidates_bulk_authority)",
        async (store) => {
          const read = await claimedOperation(store);
          await saveCampaign(name);
          await expect(
            store.findOperation({ siteId, operationId }),
          ).resolves.toMatchObject({
            state: "blocked",
            detail: "campaign_revision_changed",
          });
          return read;
        },
      ],
      [
        "the lost-owner trigger (campaign_owner_revocation_invalidates_bulk_authority)",
        async (store) => {
          const read = await claimedOperation(store);
          await removeOwner(name);
          await expect(
            store.findOperation({ siteId, operationId }),
          ).resolves.toMatchObject({
            state: "blocked",
            detail: "owner_authority_revoked",
          });
          return read;
        },
      ],
    ];

    it.each(writes)(
      "%s advances the row version, and a claim from the read before it takes nothing",
      async (_write, writeAfterRead) => {
        const store = create();
        const read = await writeAfterRead(store);
        const written = (await store.findOperation({ siteId, operationId }))!;
        expect(written.rowVersion).toBe(read.rowVersion + 1);

        await expect(staleClaim(store, read)).resolves.toBeNull();
        // Nothing changed, and no lease was given, so no provider attempt
        // can open from that read.
        await expect(
          store.findOperation({ siteId, operationId }),
        ).resolves.toEqual(written);
      },
    );

    it("names every write to an operation row in a case", () => {
      const named = new Set(writes.map(([write]) => write.split(" ")[0]!));
      for (const write of operationRowWrites) {
        if (write === "createSendOperation" || write === "claimDueSchedule") {
          continue;
        }
        expect(named.has(write)).toBe(true);
      }
    });
  });

  // #478, round 2: an attempt the provider showed went out is never sent
  // again.
  it("opens no provider attempt for an operation the provider showed went out", async () => {
    const store = create();
    const verified = await verifiedOperation(store);
    const claimed = await claimAgain(store, "2026-08-01T00:10:00.000Z");
    expect(claimed).not.toBeNull();

    await expect(
      store.beginProviderAttempt({
        operation: claimed!,
        activeSubscriberIds: [...subscribers],
        providerCampaignId: "provider-campaign-304",
        providerSendProof: "9".repeat(64),
        now: "2026-08-01T00:10:01.000Z",
      }),
    ).resolves.toBeNull();
    await expect(
      store.findOperation({ siteId, operationId }),
    ).resolves.toMatchObject({
      state: "ambiguous",
      providerVerification: verified.providerVerification,
    });
  });

  it("records no absence for an operation the provider showed went out", async () => {
    const store = create();
    const verified = await verifiedOperation(store);

    await expect(
      store.recordProviderAbsence({
        operation: verified,
        reason: "bulk_send_link_cannot_open",
        now: "2026-08-01T00:20:00.000Z",
      }),
    ).resolves.toBeNull();
    await expect(store.findOperation({ siteId, operationId })).resolves.toEqual(
      verified,
    );
  });

  // #440 round 2: a send that ended failed because an earlier attempt may
  // have gone out follows the normal rule. When a save or a lost Owner stops
  // its retry before any provider request, a new send can replace it. The
  // earlier attempt's tag is never skipped: every operation of the campaign
  // with a confirmed absence stays in the list a replacement reads.
  describe.each([
    ["a save", "campaign_revision_changed"],
    ["a lost Owner", "owner_authority_revoked"],
  ] as const)(
    "a send stopped because an earlier attempt may have gone out, then by %s during its retry",
    (stop, detail) => {
      const notRuledOutId = "60000000-0000-4000-8000-000000000478";

      it("can be replaced, and the replacement still reads the earlier attempt", async () => {
        const store = create();
        // The earlier attempt: the provider answered not_sent after its
        // Owner lost access.
        const uncertain = await ambiguousOperation(store);
        await removeOwner(name);
        const earlier = await store.recordProviderAbsence({
          operation: uncertain,
          reason: "owner_authority_revoked",
          now: "2026-08-01T00:20:00.000Z",
        });
        expect(earlier).toMatchObject({ state: "blocked" });
        expect(earlier!.providerAbsenceConfirmedAt).not.toBeNull();

        // The Owner gets access back and approves the same revision again.
        // That send's check finds the earlier attempt may have gone out.
        await restoreOwner(name);
        const approval = {
          ...authorization,
          id: "50000000-0000-4000-8000-000000000478",
          authorizedAt: "2026-08-01T00:32:00.000Z",
        };
        await store.saveAuthorization({
          requestId: "bulk-owner-authorization-478",
          inputHash: "8".repeat(64),
          authorization: approval,
        });
        await store.createSendOperation({
          requestId: "bulk-send-operation-478",
          inputHash: "9".repeat(64),
          operation: {
            ...operation,
            id: notRuledOutId,
            authorizationId: approval.id,
            stableSendKey: "4".repeat(64),
            createdAt: "2026-08-01T00:32:00.000Z",
            updatedAt: "2026-08-01T00:32:00.000Z",
          },
        });
        const claimed = (await store.claimOperation({
          siteId,
          operationId: notRuledOutId,
          expectedCampaignRevisionId: revisionId,
          expectedOwnerActorId: "membership-owner",
          expectedRowVersion: 0,
          heldLeaseToken: null,
          now: "2026-08-01T00:32:01.000Z",
          leaseToken: "lease-478",
          leaseExpiresAt: "2026-08-01T00:37:01.000Z",
        }))!;
        await expect(
          store.listConfirmedAbsentOperations({ siteId, campaignId }),
        ).resolves.toEqual([earlier]);
        const notRuledOut = await store.recordEarlierAttemptNotRuledOut({
          operation: claimed,
          now: "2026-08-01T00:32:02.000Z",
        });
        expect(notRuledOut).toMatchObject({
          state: "failed",
          detail: "bulk_send_earlier_attempt_not_ruled_out",
        });

        // The Owner's retry claims it, and the stop comes while it is being
        // prepared.
        await expect(
          store.claimOperation({
            siteId,
            operationId: notRuledOutId,
            expectedCampaignRevisionId: revisionId,
            expectedOwnerActorId: "membership-owner",
            expectedRowVersion: notRuledOut.rowVersion,
            heldLeaseToken: null,
            now: "2026-08-01T00:33:00.000Z",
            leaseToken: "lease-478-retry",
            leaseExpiresAt: "2026-08-01T00:38:00.000Z",
          }),
        ).resolves.toMatchObject({ state: "preparing" });
        if (stop === "a save") {
          await saveCampaign(name);
        } else {
          await removeOwner(name);
        }
        await expect(
          store.findOperation({ siteId, operationId: notRuledOutId }),
        ).resolves.toMatchObject({
          state: "blocked",
          detail,
          providerSendProof: null,
        });

        // A new send replaces it, and the earlier attempt is still the one
        // its check reads.
        if (stop === "a save") {
          await expect(sendSavedCampaign(store)).resolves.toMatchObject({
            replayed: false,
          });
        } else {
          await restoreOwner(name);
          await store.saveAuthorization({
            requestId: "bulk-owner-authorization-479",
            inputHash: "a".repeat(64),
            authorization: {
              ...authorization,
              id: "50000000-0000-4000-8000-000000000479",
              authorizedAt: "2026-08-01T00:34:00.000Z",
            },
          });
          await store.createSendOperation({
            requestId: "bulk-send-operation-479",
            inputHash: "b".repeat(64),
            operation: {
              ...operation,
              id: replacementId,
              authorizationId: "50000000-0000-4000-8000-000000000479",
              stableSendKey: "5".repeat(64),
              createdAt: "2026-08-01T00:34:00.000Z",
              updatedAt: "2026-08-01T00:34:00.000Z",
            },
          });
        }
        const state = await store.findCampaignBulkState({ siteId, campaignId });
        expect(state.operation?.id).toBe(replacementId);
        await expect(
          store.listConfirmedAbsentOperations({ siteId, campaignId }),
        ).resolves.toEqual([earlier]);
      });
    },
  );
});
