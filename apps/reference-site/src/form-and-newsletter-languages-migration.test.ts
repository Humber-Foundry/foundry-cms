import { readdir } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSiteId } from "@humber-foundry/site-definition";

import type { D1DatabaseBinding } from "./d1-human-access-store";
import { createD1NewsletterSignupStore } from "./d1-newsletter-signup-store";
import { createD1SubscriberLedgerStore } from "./d1-subscriber-ledger-store";
import {
  createTestDatabaseRuntime,
  migrateTestDatabase,
  type TestD1Database,
} from "./test-support/migrated-test-database";

/**
 * Migration 0041 adds language columns (#303). It must not change any row
 * that already exists: a subscriber, a consent record, a pending signup and
 * a form message written before it stay exactly as they were, and read back
 * the same way.
 */
const languagesMigration = "0041_form_and_newsletter_languages.sql";
const siteId = createSiteId("site_reference");
const at = "2026-03-01T10:00:00.000Z";
const later = "2026-03-02T10:00:00.000Z";
const identityKey = "b".repeat(64);
const oldEvidence = JSON.stringify({
  lawfulBasis: "express",
  source: "public_form",
  occurredAt: at,
  disclosureVersion: "wording-sha256:0123456789abcdef0123456789abcdef",
  collectionSurface: "https://example.test/",
  evidenceReference: "newsletter-signup:old-request",
});

const runtime = createTestDatabaseRuntime(["FOUNDRY_DB"]);
let database: TestD1Database;

async function rows(table: string) {
  return (
    await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all<Record<string, unknown>>()
  ).results;
}

const oldTables = [
  "subscribers",
  "subscriber_ledger_events",
  "newsletter_signup_requests",
  "newsletter_confirmation_jobs",
  "public_form_submissions",
] as const;
const before = new Map<string, ReadonlyArray<Record<string, unknown>>>();

beforeAll(async () => {
  database = await runtime.getDatabase("FOUNDRY_DB");
  const earlier = (await readdir(new URL("../migrations/", import.meta.url)))
    .filter((name) => name.endsWith(".sql") && name < languagesMigration)
    .sort();
  await migrateTestDatabase(database, earlier);

  await database.batch([
    database
      .prepare(
        `INSERT INTO subscribers (id, site_id, identity_key, email, state, created_at, updated_at)
         VALUES ('subscriber-old', ?1, ?2, 'reader@example.test', 'active', ?3, ?3)`,
      )
      .bind(siteId, identityKey, at),
    database
      .prepare(
        `INSERT INTO subscriber_ledger_events (
           id, site_id, subscriber_id, event_type, occurred_at, recorded_at,
           actor_type, provider, provider_event_id, evidence_json
         )
         VALUES ('event-old', ?1, 'subscriber-old', 'consent_recorded', ?2, ?2,
                 'provider', 'foundry_newsletter_signup', 'newsletter-signup:old-request', ?3)`,
      )
      .bind(siteId, at, oldEvidence),
    database
      .prepare(
        `INSERT INTO newsletter_signup_requests (
           id, site_id, submission_id, identity_key, email, disclosure_version,
           collection_surface, requested_at, expires_at, state, settled_at
         )
         VALUES ('request-waiting', ?1, 'submission-waiting', ?2, 'other@example.test',
                 'wording-sha256:fedcba9876543210fedcba9876543210',
                 'https://example.test/', ?3, ?4, 'pending', NULL)`,
      )
      .bind(siteId, "c".repeat(64), at, later),
    database
      .prepare(
        `INSERT INTO newsletter_confirmation_jobs (
           request_id, site_id, address, identity_key, expires_at, status,
           attempts, available_at, first_available_at, updated_at
         )
         VALUES ('request-waiting', ?1, 'other@example.test', ?2, ?3, 'pending', 0, ?4, ?4, ?4)`,
      )
      .bind(siteId, "c".repeat(64), later, at),
    database
      .prepare(
        `INSERT INTO public_form_submissions (
           site_id, form_id, submission_id, schema_version, receipt_id,
           request_hash, fields_json, accepted_at
         )
         VALUES (?1, 'contact', 'submission-old', '1', 'receipt-old', 'hash-old',
                 '{"name":"A reader","message":"Hello"}', ?2)`,
      )
      .bind(siteId, at),
  ]);
  for (const table of oldTables) before.set(table, await rows(table));

  await migrateTestDatabase(database, [languagesMigration]);
});

afterAll(async () => {
  await runtime.dispose();
});

describe("migration 0041", () => {
  it("adds only nullable language columns and leaves every old value as it was", async () => {
    const added: Record<string, ReadonlyArray<string>> = {
      subscribers: ["preferred_language"],
      subscriber_ledger_events: [],
      newsletter_signup_requests: ["disclosure_wording", "disclosure_language", "signup_language"],
      newsletter_confirmation_jobs: [],
      public_form_submissions: ["page_language"],
    };
    for (const table of oldTables) {
      const expected = before.get(table)!.map((row) => ({
        ...row,
        ...Object.fromEntries(added[table]!.map((column) => [column, null])),
      }));
      expect(await rows(table), table).toEqual(expected);
    }
  });

  it("reads an old consent record and an old subscriber back exactly as before", async () => {
    const ledger = createD1SubscriberLedgerStore(database as unknown as D1DatabaseBinding);
    const snapshot = await ledger.readSnapshot(siteId);
    expect(snapshot.subscribers).toEqual([
      {
        id: "subscriber-old",
        siteId,
        identityKey,
        email: "reader@example.test",
        state: "active",
        createdAt: at,
        updatedAt: at,
      },
    ]);
    expect(snapshot.events[0]!.evidence).toEqual(JSON.parse(oldEvidence));
  });

  it("reads a request waiting to confirm with no sentence and no languages", async () => {
    const store = createD1NewsletterSignupStore(database as unknown as D1DatabaseBinding);
    const pending = await store.findPendingSignupBySubmissionId({
      siteId,
      submissionId: "submission-waiting",
    });
    expect(pending).toMatchObject({
      disclosureVersion: "wording-sha256:fedcba9876543210fedcba9876543210",
      disclosureWording: null,
      disclosureLanguage: null,
      signupLanguage: null,
    });
    const [job] = await store.claimDueConfirmationJobs({
      siteId,
      now: at,
      leaseToken: "lease-old",
      leaseUntil: later,
      limit: 5,
    });
    expect(job).toMatchObject({ requestId: "request-waiting", language: null });
  });
});
