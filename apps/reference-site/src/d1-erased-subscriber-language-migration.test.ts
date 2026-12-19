import { describe, expect, it } from "vitest";

import {
  migrateTestDatabase,
  migrationStatements,
  useMigratedTestDatabase,
} from "./test-support/migrated-test-database";

// Migration 0043 clears the language of a subscriber erased before #304
// (ADR-0071). It is data only. It changes no other row and no table.

const { database } = useMigratedTestDatabase([
  "0001_human_access.sql",
  "0002_subscriber_ledger.sql",
  "0003_public_forms.sql",
  "0004_public_form_notifications.sql",
  "0006_public_form_privacy.sql",
  "0029_newsletter_signup.sql",
  "0041_form_and_newsletter_languages.sql",
]);

async function seed() {
  const rows = `
    INSERT INTO subscribers (
      id, site_id, identity_key, email, state, preferred_language,
      created_at, updated_at
    ) VALUES
      ('erased-fr', 'site_reference', '${"1".repeat(64)}', NULL, 'erased',
       'fr', '2026-08-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'),
      ('erased-none', 'site_reference', '${"2".repeat(64)}', NULL, 'erased',
       NULL, '2026-08-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'),
      ('active-fr', 'site_reference', '${"3".repeat(64)}',
       'lecteur@example.test', 'active', 'fr',
       '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'),
      ('unsubscribed-fr', 'site_reference', '${"4".repeat(64)}',
       'ancien@example.test', 'unsubscribed', 'fr',
       '2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z');
  `;
  for (const statement of migrationStatements(rows)) {
    await database.exec(statement);
  }
}

async function subscribers() {
  const { results } = await database
    .prepare(
      `SELECT id, identity_key, email, state, preferred_language,
         created_at, updated_at
       FROM subscribers ORDER BY id`,
    )
    .all<Record<string, unknown>>();
  return results;
}

async function schema() {
  const { results } = await database
    .prepare(`SELECT type, name, sql FROM sqlite_master ORDER BY type, name`)
    .all();
  return results;
}

describe("migration 0043: the language of a subscriber erased before #304", () => {
  it("clears the language of an erased subscriber and changes nothing else", async () => {
    await seed();
    const before = await subscribers();
    const schemaBefore = await schema();

    await migrateTestDatabase(database, [
      "0043_erased_subscriber_language.sql",
    ]);

    const after = await subscribers();
    expect(after).toEqual(
      before.map((row: Record<string, unknown>) =>
        row.state === "erased"
          ? { ...row, preferred_language: null }
          : row,
      ),
    );
    expect(
      after.find(
        (row: Record<string, unknown>) => row.id === "erased-fr",
      ),
    ).toMatchObject({ preferred_language: null, email: null });
    expect(await schema()).toEqual(schemaBefore);
  });

  it("changes nothing when it runs a second time", async () => {
    await seed();
    await migrateTestDatabase(database, [
      "0043_erased_subscriber_language.sql",
    ]);
    const once = await subscribers();

    await migrateTestDatabase(database, [
      "0043_erased_subscriber_language.sql",
    ]);

    expect(await subscribers()).toEqual(once);
  });
});
