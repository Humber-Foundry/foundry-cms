import { describe, expect, it } from "vitest";

import {
  createSubscriberId,
  type SubscriberLedgerStore,
} from "@humber-foundry/application";
import { createSiteId } from "@humber-foundry/site-definition";

import { createCampaignBulkAudience } from "./campaign-bulk-audience";

const siteId = createSiteId("site_reference");

function storeOf(
  subscribers: ReadonlyArray<Record<string, unknown>>,
): SubscriberLedgerStore {
  return {
    listSubscribers: async () => subscribers,
  } as unknown as SubscriberLedgerStore;
}

describe("the bulk audience", () => {
  it("gives each eligible subscriber's stored language, and null for one with none", async () => {
    const audience = createCampaignBulkAudience({
      siteId,
      store: storeOf([
        {
          id: createSubscriberId("subscriber-1"),
          identityKey: "a".repeat(64),
          email: "french@example.test",
          state: "active",
          preferredLanguage: "fr",
        },
        {
          id: createSubscriberId("subscriber-2"),
          identityKey: "b".repeat(64),
          email: "none@example.test",
          state: "active",
        },
        {
          id: createSubscriberId("subscriber-3"),
          identityKey: "c".repeat(64),
          email: "gone@example.test",
          state: "unsubscribed",
          preferredLanguage: "fr",
        },
      ]),
    });

    await expect(
      audience.resolve({
        audienceDefinition: {
          id: "canonical-consent-and-suppression",
          version: 1,
        },
      } as never),
    ).resolves.toEqual([
      {
        subscriberId: "subscriber-1",
        identityKey: "a".repeat(64),
        address: "french@example.test",
        preferredLanguage: "fr",
      },
      {
        subscriberId: "subscriber-2",
        identityKey: "b".repeat(64),
        address: "none@example.test",
        preferredLanguage: null,
      },
    ]);
  });
});
