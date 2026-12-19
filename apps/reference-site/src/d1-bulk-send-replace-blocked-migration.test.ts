import { readdir } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestDatabaseRuntime,
  migrateTestDatabase,
  migrationStatements,
  type TestD1Database,
} from "./test-support/migrated-test-database";

// Migration 0044 lets a new send operation replace a blocked one that never
// reached the email provider (#440). It adds one column, makes the
// one-send-per-campaign index partial and replaces two triggers. It changes
// no stored row. This test runs it on a database that already holds a
// blocked send without a provider proof, a blocked send with a proof, and an
// uncertain (`ambiguous`) send.
//
// The database gets every earlier migration, the seed, and then 0044 once.
// The baseline reset between tests cannot take back a new column, so each
// test works on its own campaign.

const replaceBlockedMigration = "0044_bulk_send_replace_blocked.sql";
const runtime = createTestDatabaseRuntime(["FOUNDRY_DB"]);
let database: TestD1Database;
let before: ReadonlyArray<Record<string, unknown>> = [];

const at = "2026-08-01T00:00:00.000Z";

/** One campaign with a delivered, confirmed test and an active approval. */
function approvedCampaign(key: string) {
  return `
    INSERT INTO campaigns (
      id, site_id, lifecycle_state, current_revision_id, version,
      created_at, updated_at
    ) VALUES (
      'campaign-${key}', 'site_reference', 'draft', 'revision-${key}', 1,
      '${at}', '${at}'
    );
    INSERT INTO campaign_revisions (
      id, site_id, campaign_id, revision_number, revision_json, created_at
    ) VALUES (
      'revision-${key}', 'site_reference', 'campaign-${key}', 1, '{}', '${at}'
    );
    INSERT INTO campaign_test_deliveries (
      execution_id, site_id, actor_id, request_id, campaign_id,
      campaign_revision_id, binding_json, recipient_ids_json, state,
      attempt_number, attempt_lease_until, provider_campaign_id,
      provider_message_id, foundry_send_proof, failure_code, evidence_json,
      created_at, updated_at
    ) VALUES (
      'test-${key}', 'site_reference', 'membership-owner', 'test-request-${key}',
      'campaign-${key}', 'revision-${key}',
      '{"campaignFingerprint":"${"a".repeat(64)}","htmlFingerprint":"${"1".repeat(64)}","textFingerprint":"${"2".repeat(64)}","senderFingerprint":"${"3".repeat(64)}","providerConfigurationFingerprint":"${"4".repeat(64)}"}',
      '["membership-owner"]', 'accepted', 1, NULL, 'test-provider-${key}',
      'test-message-${key}', '${"b".repeat(64)}', NULL,
      '{"providerCampaignId":"test-provider-${key}","providerMessageId":"test-message-${key}","providerReceiptHash":"${"c".repeat(64)}"}',
      '${at}', '${at}'
    );
    INSERT INTO campaign_test_receipt_confirmations (
      execution_id, site_id, owner_actor_id, request_id, confirmed_at
    ) VALUES (
      'test-${key}', 'site_reference', 'membership-owner',
      'confirm-request-${key}', '${at}'
    );
    INSERT INTO campaign_bulk_authorizations (
      id, site_id, campaign_id, campaign_revision_id, campaign_fingerprint,
      test_execution_id, test_provider_receipt_hash, test_html_fingerprint,
      test_text_fingerprint, test_sender_fingerprint,
      test_provider_configuration_fingerprint, authorization_fingerprint,
      owner_actor_id, state, request_id, input_hash, authorized_at,
      invalidated_at
    ) VALUES (
      'authorization-${key}', 'site_reference', 'campaign-${key}',
      'revision-${key}', '${"a".repeat(64)}', 'test-${key}',
      '${"c".repeat(64)}', '${"1".repeat(64)}', '${"2".repeat(64)}',
      '${"3".repeat(64)}', '${"4".repeat(64)}', '${"e".repeat(64)}',
      'membership-owner', 'active', 'authorize-${key}', '${"5".repeat(64)}',
      '${at}', NULL
    );
  `;
}

/** A send now that is still being prepared. */
function sendOperation(key: string, id: string) {
  return `
    INSERT INTO campaign_bulk_send_operations (
      id, site_id, campaign_id, campaign_revision_id, authorization_id,
      stable_send_key, state, attempt, request_actor_id, request_id,
      input_hash, created_at, updated_at
    ) VALUES (
      '${id}', 'site_reference', 'campaign-${key}', 'revision-${key}',
      'authorization-${key}', 'key-${id}', 'preparing', 1,
      'membership-owner', 'request-${id}', '${"6".repeat(64)}', '${at}', '${at}'
    );
  `;
}

async function run(sql: string) {
  for (const statement of migrationStatements(sql)) {
    await database.exec(statement);
  }
}

async function seed() {
  await run(`
    INSERT INTO human_users (id, email, created_at)
    VALUES ('user-owner', 'owner@example.test', '${at}');
    INSERT INTO human_memberships (
      id, site_id, user_id, email, identity_issuer, identity_subject,
      role, status, created_at, updated_at
    ) VALUES (
      'membership-owner', 'site_reference', 'user-owner',
      'owner@example.test', 'https://access.example', 'owner',
      'owner', 'active', '${at}', '${at}'
    );
    ${approvedCampaign("unsent")}
    ${approvedCampaign("spare")}
    ${approvedCampaign("proof")}
    ${approvedCampaign("uncertain")}
    ${approvedCampaign("version")}
    ${approvedCampaign("edit")}
    ${sendOperation("unsent", "operation-unsent")}
    ${sendOperation("spare", "operation-spare")}
    ${sendOperation("proof", "operation-proof")}
    ${sendOperation("uncertain", "operation-uncertain")}
    ${sendOperation("version", "operation-version")}
    ${sendOperation("edit", "operation-edit")}
  `);
  // Stopped by the link check before any provider request.
  await run(`
    UPDATE campaign_bulk_send_operations
    SET state = 'blocked', detail = 'bulk_send_link_cannot_open'
    WHERE id IN ('operation-unsent', 'operation-spare');
  `);
  // A retried send, with the proof of an earlier attempt, stopped by a save.
  await run(`
    UPDATE campaign_bulk_send_operations
    SET provider_send_proof = '${"7".repeat(64)}'
    WHERE id = 'operation-proof';
    UPDATE campaign_bulk_send_operations
    SET state = 'blocked', detail = 'campaign_revision_changed'
    WHERE id = 'operation-proof';
  `);
  // An attempt opened with the provider whose answer was uncertain.
  await run(`
    UPDATE campaign_bulk_send_operations
    SET state = 'attempting', provider_send_proof = '${"8".repeat(64)}'
    WHERE id = 'operation-uncertain';
    UPDATE campaign_bulk_send_operations
    SET state = 'ambiguous', detail = 'provider_result_ambiguous'
    WHERE id = 'operation-uncertain';
  `);
}

async function operations(): Promise<ReadonlyArray<Record<string, unknown>>> {
  const { results } = await database
    .prepare(`SELECT * FROM campaign_bulk_send_operations ORDER BY id`)
    .all<Record<string, unknown>>();
  return results;
}

function newSend(key: string, id: string) {
  return run(sendOperation(key, id));
}

function newSchedule(key: string, id: string) {
  return run(`
    INSERT INTO campaign_bulk_schedules (
      id, site_id, campaign_id, authorization_id, local_date_time,
      iana_time_zone, utc_offset_choice, execute_at_utc,
      time_zone_database_version, activated_by, state, request_id,
      input_hash, created_at, updated_at
    ) VALUES (
      '${id}', 'site_reference', 'campaign-${key}', 'authorization-${key}',
      '2026-08-02T00:00:00', 'UTC', '+00:00', '2026-08-02T00:00:00.000Z',
      '2026a', 'membership-owner', 'active', 'schedule-${id}',
      '${"9".repeat(64)}', '${at}', '${at}'
    );
  `);
}

beforeAll(async () => {
  database = await runtime.getDatabase("FOUNDRY_DB");
  const earlier = (await readdir(new URL("../migrations/", import.meta.url)))
    .filter((name) => name.endsWith(".sql") && name < replaceBlockedMigration)
    .sort();
  await migrateTestDatabase(database, earlier);
  await seed();
  before = await operations();
  await migrateTestDatabase(database, [replaceBlockedMigration]);
});

afterAll(async () => {
  await runtime.dispose();
});

describe("migration 0044: a blocked send that never reached the provider can be replaced (#440)", () => {
  it("keeps every stored send as it was, with no confirmed absence", async () => {
    expect(await operations()).toEqual(
      before.map((row) => ({
        ...row,
        provider_absence_confirmed_at: null,
        row_version: 0,
      })),
    );
    const index = await database
      .prepare(
        `SELECT sql FROM sqlite_master
         WHERE type = 'index' AND name = 'campaign_bulk_send_one_logical_operation'`,
      )
      .first<{ sql: string }>();
    expect(index?.sql).toContain("WHERE NOT");
  });

  it("lets a new send and a new schedule replace a blocked send without a provider proof", async () => {
    await newSchedule("unsent", "schedule-unsent");
    await newSend("unsent", "operation-unsent-2");

    const rows = await operations();
    expect(rows.filter((row) => row.campaign_id === "campaign-unsent")).toEqual(
      [
        expect.objectContaining({ id: "operation-unsent", state: "blocked" }),
        expect.objectContaining({
          id: "operation-unsent-2",
          state: "preparing",
        }),
      ],
    );
    // The replaced send may not run again beside its replacement.
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations SET row_version = row_version + 1, state = 'preparing'
        WHERE id = 'operation-unsent';
      `),
    ).rejects.toThrow("UNIQUE constraint failed");
  });

  it("never replaces a blocked send with a provider proof, or an uncertain send", async () => {
    await expect(newSend("proof", "operation-proof-2")).rejects.toThrow(
      "UNIQUE constraint failed",
    );
    await expect(newSchedule("proof", "schedule-proof")).rejects.toThrow(
      "campaign_bulk_send_already_exists",
    );
    await expect(newSend("uncertain", "operation-uncertain-2")).rejects.toThrow(
      "UNIQUE constraint failed",
    );
    await expect(
      newSchedule("uncertain", "schedule-uncertain"),
    ).rejects.toThrow("campaign_bulk_send_already_exists");
  });

  it("ends an uncertain send as blocked only with a confirmed absence, and never sends it again", async () => {
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 1, state = 'blocked', detail = 'bulk_send_link_cannot_open'
        WHERE id = 'operation-uncertain';
      `),
    ).rejects.toThrow("campaign_bulk_send_transition_invalid");
    await run(`
      UPDATE campaign_bulk_send_operations
      SET row_version = row_version + 1, state = 'blocked', detail = 'bulk_send_link_cannot_open',
        provider_absence_confirmed_at = '2026-08-01T00:20:00.000Z'
      WHERE id = 'operation-uncertain';
    `);
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 1, state = 'preparing'
        WHERE id = 'operation-uncertain';
      `),
    ).rejects.toThrow("campaign_bulk_send_transition_invalid");
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 1, provider_absence_confirmed_at = NULL
        WHERE id = 'operation-uncertain';
      `),
    ).rejects.toThrow("campaign_bulk_send_absence_invalid");

    await newSend("uncertain", "operation-uncertain-2");
  });

  it("refuses a confirmed absence on a send without a provider proof, or on a new row", async () => {
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 1, provider_absence_confirmed_at = '2026-08-01T00:20:00.000Z'
        WHERE id = 'operation-unsent';
      `),
    ).rejects.toThrow("campaign_bulk_send_absence_invalid");
    await expect(
      run(`
        INSERT INTO campaign_bulk_send_operations (
          id, site_id, campaign_id, campaign_revision_id, authorization_id,
          stable_send_key, state, attempt, request_actor_id, request_id,
          input_hash, provider_absence_confirmed_at, created_at, updated_at
        ) VALUES (
          'operation-unsent-3', 'site_reference', 'campaign-unsent',
          'revision-unsent', 'authorization-unsent', 'key-unsent-3',
          'preparing', 1, 'membership-owner', 'request-unsent-3',
          '${"6".repeat(64)}', '${at}', '${at}', '${at}'
        );
      `),
    ).rejects.toThrow("campaign_bulk_send_absence_invalid");
  });

  it("ends a replacement as failed before any provider request only with its own reason", async () => {
    await newSend("spare", "operation-spare-2");

    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 1, state = 'failed', detail = 'bulk_send_link_cannot_open'
        WHERE id = 'operation-spare-2';
      `),
    ).rejects.toThrow("campaign_bulk_send_transition_invalid");
    await run(`
      UPDATE campaign_bulk_send_operations
      SET row_version = row_version + 1, state = 'failed', detail = 'bulk_send_earlier_attempt_not_ruled_out'
      WHERE id = 'operation-spare-2';
    `);
    // The failed replacement holds the campaign's one send.
    await expect(newSend("spare", "operation-spare-3")).rejects.toThrow(
      "UNIQUE constraint failed",
    );
  });

  // #478: a claim compares the row version it read, so every write to a send
  // must advance it by exactly one.
  it("refuses a write to a send that does not advance its row version by one", async () => {
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations SET updated_at = '${at}'
        WHERE id = 'operation-version';
      `),
    ).rejects.toThrow("campaign_bulk_send_row_version_invalid");
    await expect(
      run(`
        UPDATE campaign_bulk_send_operations
        SET row_version = row_version + 2
        WHERE id = 'operation-version';
      `),
    ).rejects.toThrow("campaign_bulk_send_row_version_invalid");
    await run(`
      UPDATE campaign_bulk_send_operations
      SET row_version = row_version + 1
      WHERE id = 'operation-version';
    `);
    const row = await database
      .prepare(
        `SELECT row_version FROM campaign_bulk_send_operations
         WHERE id = 'operation-version'`,
      )
      .first<{ row_version: number }>();
    expect(row?.row_version).toBe(1);
  });

  it("still blocks a send being prepared when its campaign is saved, and advances its row version", async () => {
    await run(`
      INSERT INTO campaign_revisions (
        id, site_id, campaign_id, revision_number, revision_json, created_at
      ) VALUES (
        'revision-edit-2', 'site_reference', 'campaign-edit', 2, '{}', '${at}'
      );
      UPDATE campaigns
      SET current_revision_id = 'revision-edit-2', version = 2,
        updated_at = '2026-08-01T00:05:00.000Z'
      WHERE id = 'campaign-edit';
    `);
    const row = await database
      .prepare(
        `SELECT state, detail, row_version FROM campaign_bulk_send_operations
         WHERE id = 'operation-edit'`,
      )
      .first();
    expect(row).toEqual({
      state: "blocked",
      detail: "campaign_revision_changed",
      row_version: 1,
    });
  });
});
