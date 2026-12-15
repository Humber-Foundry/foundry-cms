import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  loadHeaderIdentity: vi.fn(),
  loadAssertionIdentity: vi.fn(),
  campaignContextFor: vi.fn(),
  subscriberContextFor: vi.fn(),
}));

vi.mock("./human-access-runtime", () => ({
  loadHumanAccessRequestContext: mocks.loadHeaderIdentity,
  loadHumanIdentityRequestContext: mocks.loadAssertionIdentity,
}));
vi.mock("./campaign-runtime", () => ({
  campaignRequestContextFor: mocks.campaignContextFor,
}));
vi.mock("./subscriber-ledger-runtime", () => ({
  subscriberLedgerRequestContextFor: mocks.subscriberContextFor,
}));

import {
  loadDashboardCampaignRequestContext,
  loadDashboardSubscriberLedgerRequestContext,
} from "./dashboard-request-contexts";

const person = {
  state: "authorized",
  identity: {
    binding: { issuer: "https://access.example", subject: "owner" },
    email: "owner@example.com",
    nonce: "nonce",
  },
};

/**
 * Under /dash the Worker removes the Access assertion and passes the person in
 * the verified dashboard identity header. So a /dash page keeps loading the
 * person from that header (#413).
 */
describe("the /dash request contexts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadHeaderIdentity.mockResolvedValue(person);
    mocks.campaignContextFor.mockResolvedValue({ kind: "campaign" });
    mocks.subscriberContextFor.mockResolvedValue({ kind: "subscriber" });
  });

  it("builds the campaign context for the person in the dashboard header", async () => {
    const headers = new Headers();
    await expect(
      loadDashboardCampaignRequestContext(headers),
    ).resolves.toEqual({ kind: "campaign" });
    expect(mocks.loadHeaderIdentity).toHaveBeenCalledWith(headers);
    expect(mocks.campaignContextFor).toHaveBeenCalledWith(person);
    expect(mocks.loadAssertionIdentity).not.toHaveBeenCalled();
  });

  it("builds the subscriber ledger context for the person in the dashboard header", async () => {
    const headers = new Headers();
    await expect(
      loadDashboardSubscriberLedgerRequestContext(headers),
    ).resolves.toEqual({ kind: "subscriber" });
    expect(mocks.loadHeaderIdentity).toHaveBeenCalledWith(headers);
    expect(mocks.subscriberContextFor).toHaveBeenCalledWith(person);
    expect(mocks.loadAssertionIdentity).not.toHaveBeenCalled();
  });
});
