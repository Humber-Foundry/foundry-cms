import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createHumanMembershipId,
  createInMemorySubscriberLedgerStore,
  createSubscriberEventId,
  createSubscriberId,
  createSubscriberIdentityKey,
  type Subscriber,
  type SubscriberLedgerStore,
} from "@humber-foundry/application";
import { createSiteId } from "@humber-foundry/site-definition";

import type { D1DatabaseBinding } from "../d1-human-access-store";
import { createD1SubscriberLedgerStore } from "../d1-subscriber-ledger-store";
import { useMigratedTestDatabase } from "../test-support/migrated-test-database";

// One case list for the subscriber ledger store. Every case runs against the
// in-memory store and the D1 store, so the two cannot drift apart (#429).
//
// The case covers the erasure gap #304 closes: an erasure removes the
// subscriber's language as it removes the email (ADR-0071).

const { database } = useMigratedTestDatabase([
  "0001_human_access.sql",
  "0002_subscriber_ledger.sql",
  "0003_public_forms.sql",
  "0004_public_form_notifications.sql",
  "0006_public_form_privacy.sql",
  "0029_newsletter_signup.sql",
  "0041_form_and_newsletter_languages.sql",
]);

const siteId = createSiteId("site_reference");
const now = "2026-12-15T07:00:00.000Z";
const owner = {
  type: "human" as const,
  membershipId: createHumanMembershipId("membership-owner"),
};

const factories: ReadonlyArray<
  readonly [string, () => SubscriberLedgerStore]
> = [
  ["in-memory", () => createInMemorySubscriberLedgerStore()],
  [
    "D1",
    () =>
      createD1SubscriberLedgerStore(database as unknown as D1DatabaseBinding),
  ],
];

describe.each(factories)("subscriber ledger store: %s", (_name, create) => {
  it("removes the language with the email when a subscriber is erased", async () => {
    const store = create();
    const subscriber: Subscriber = {
      id: createSubscriberId("subscriber-fr"),
      siteId,
      identityKey: await createSubscriberIdentityKey(
        "lecteur@example.test",
        "test-subscriber-identity-secret-value",
      ),
      email: "lecteur@example.test",
      state: "active",
      preferredLanguage: "fr",
      createdAt: now,
      updatedAt: now,
    };
    await store.createWithEvent({
      subscriber,
      event: {
        id: createSubscriberEventId("event-consent-fr"),
        siteId,
        subscriberId: subscriber.id,
        type: "consent_recorded",
        occurredAt: now,
        recordedAt: now,
        actor: owner,
        evidence: {
          lawfulBasis: "express",
          source: "public_form",
          occurredAt: now,
          disclosureVersion: "newsletter-v1",
          collectionSurface: "/fr/newsletter",
          evidenceReference: "newsletter-signup:request-fr",
        },
      },
    });

    // The store is given the subscriber as the caller last read it, language
    // and all. Erasure must remove the language even so.
    const erased = await store.appendEvent({
      subscriber: { ...subscriber, email: null, state: "erased" },
      event: {
        id: createSubscriberEventId("event-erased-fr"),
        siteId,
        subscriberId: subscriber.id,
        type: "erased",
        occurredAt: now,
        recordedAt: now,
        actor: owner,
        evidence: null,
      },
    });

    expect(erased).not.toHaveProperty("preferredLanguage");
    const read = await store.findByIdentityKey({
      siteId,
      identityKey: subscriber.identityKey,
    });
    expect(read).toMatchObject({ state: "erased", email: null });
    expect(read).not.toHaveProperty("preferredLanguage");
    expect(await store.listSubscribers(siteId)).toEqual([
      expect.not.objectContaining({ preferredLanguage: expect.anything() }),
    ]);
  });
});
