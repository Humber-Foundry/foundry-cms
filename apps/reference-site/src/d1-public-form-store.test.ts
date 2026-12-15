import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createPublicFormAuditEventId,
  createPublicFormClassificationId,
  createPublicFormDeliveryId,
  createPublicFormId,
  createPublicFormOutboxEventId,
  createPublicFormReceiptId,
  createPublicFormRequestHash,
  createPublicFormSubmissionId,
  type PublicFormAcceptance,
} from "@humber-foundry/application";
import { createSiteId } from "@humber-foundry/site-definition";

import { createD1PublicFormAcceptanceStore } from "./d1-public-form-store";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";

// 0041 also changes the newsletter and subscriber tables, so their
// migrations run first.
const { database } = useMigratedTestDatabase([
  "0002_subscriber_ledger.sql",
  "0003_public_forms.sql",
  "0004_public_form_notifications.sql",
  "0006_public_form_privacy.sql",
  "0029_newsletter_signup.sql",
  "0041_form_and_newsletter_languages.sql",
]);

const acceptance: PublicFormAcceptance = {
  identity: {
    siteId: createSiteId("site_reference"),
    formId: createPublicFormId("contact"),
    submissionId: createPublicFormSubmissionId(
      "00000000-0000-4000-8000-000000000046",
    ),
  },
  schemaVersion: "1.0.0",
  receiptId: createPublicFormReceiptId(
    "receipt_01J00000000000000000000000",
  ),
  requestHash: createPublicFormRequestHash("payload-sha256"),
  fields: { name: "Ada", message: "Please tell me more." },
  pageLanguage: null,
  classification: "accepted",
  deliveryStatus: "pending",
  classificationId: createPublicFormClassificationId(
    "classification_01J00000000000000000000000",
  ),
  auditEventId: createPublicFormAuditEventId(
    "audit_01J00000000000000000000000",
  ),
  deliveryId: createPublicFormDeliveryId(
    "delivery_01J00000000000000000000000",
  ),
  outboxEventId: createPublicFormOutboxEventId(
    "outbox_01J00000000000000000000000",
  ),
  acceptedAt: "2026-07-27T20:00:00.000Z",
};

describe("D1 public form acceptance store", () => {
  it("stores the language of the page, and NULL when the page sent none", async () => {
    const store = createD1PublicFormAcceptanceStore(database);
    await store.accept(acceptance);
    await store.accept({
      ...acceptance,
      identity: {
        ...acceptance.identity,
        submissionId: createPublicFormSubmissionId(
          "00000000-0000-4000-8000-000000000047",
        ),
      },
      receiptId: createPublicFormReceiptId("receipt_french"),
      pageLanguage: "fr",
      classificationId: createPublicFormClassificationId("classification_french"),
      auditEventId: createPublicFormAuditEventId("audit_french"),
      deliveryId: createPublicFormDeliveryId("delivery_french"),
      outboxEventId: createPublicFormOutboxEventId("outbox_french"),
    });

    const rows = await database
      .prepare(
        `SELECT receipt_id, page_language FROM public_form_submissions
         ORDER BY receipt_id`,
      )
      .all<{ receipt_id: string; page_language: string | null }>();
    expect(rows.results).toEqual([
      { receipt_id: "receipt_01J00000000000000000000000", page_language: null },
      { receipt_id: "receipt_french", page_language: "fr" },
    ]);
  });

  it("atomically persists the complete acceptance and replays without duplicates", async () => {
    const store = createD1PublicFormAcceptanceStore(database);

    await expect(store.accept(acceptance)).resolves.toEqual({
      outcome: "accepted",
      receiptId: acceptance.receiptId,
    });
    await expect(
      store.findReceipt({
        identity: acceptance.identity,
        requestHash: acceptance.requestHash,
      }),
    ).resolves.toEqual({
      outcome: "replayed",
      receiptId: acceptance.receiptId,
    });
    await expect(store.accept(acceptance)).resolves.toEqual({
      outcome: "replayed",
      receiptId: acceptance.receiptId,
    });

    for (const table of [
      "public_form_submissions",
      "public_form_classifications",
      "public_form_audit_events",
      "public_form_delivery_intents",
      "public_form_outbox_events",
      "public_form_notification_jobs",
    ]) {
      const row = await database
        .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
        .first<{ count: number }>();
      expect(row?.count, table).toBe(1);
    }
  });

  it("rejects a changed retry and prevents mutation of an accepted submission", async () => {
    const store = createD1PublicFormAcceptanceStore(database);
    await store.accept(acceptance);

    await expect(
      store.findReceipt({
        identity: acceptance.identity,
        requestHash: createPublicFormRequestHash(
          "different-payload-sha256",
        ),
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      database
        .prepare(
          `UPDATE public_form_submissions
           SET fields_json = ?1
           WHERE site_id = ?2 AND form_id = ?3 AND submission_id = ?4`,
        )
        .bind(
          "{}",
          acceptance.identity.siteId,
          acceptance.identity.formId,
          acceptance.identity.submissionId,
        )
        .run(),
    ).rejects.toThrow();
  });

  it("rolls back every acceptance fact when any statement cannot persist", async () => {
    await database
      .prepare(
        `INSERT INTO public_form_audit_events (
           id, site_id, event_type, subject_id, occurred_at
         ) VALUES (?1, ?2, 'submission_accepted', ?3, ?4)`,
      )
      .bind(
        acceptance.auditEventId,
        acceptance.identity.siteId,
        "different:submission",
        acceptance.acceptedAt,
      )
      .run();
    const store = createD1PublicFormAcceptanceStore(database);

    await expect(store.accept(acceptance)).rejects.toThrow();

    for (const table of [
      "public_form_submissions",
      "public_form_classifications",
      "public_form_delivery_intents",
      "public_form_outbox_events",
      "public_form_notification_jobs",
    ]) {
      const row = await database
        .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
        .first<{ count: number }>();
      expect(row?.count, table).toBe(0);
    }
  });
});
