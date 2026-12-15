import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccessDeniedError } from "@humber-foundry/application";
import { loadSecondApplicationCopy } from "../../../../src/test-support/second-application-copy";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  exportLedger: vi.fn(),
  listIdentities: vi.fn(),
  recordConsent: vi.fn(),
  resubscribe: vi.fn(),
  suppress: vi.fn(),
  loadIdentity: vi.fn(),
  authorizeIdentity: vi.fn(),
  verifyMutation: vi.fn(),
}));

const identity = {
  binding: { issuer: "https://access.example", subject: "owner" },
  email: "owner@example.com",
  nonce: "owner-nonce",
};
const application = {
  queries: {
    exportLedger: mocks.exportLedger,
    listIdentities: mocks.listIdentities,
  },
  commands: {
    recordConsent: mocks.recordConsent,
    resubscribe: mocks.resubscribe,
    suppress: mocks.suppress,
  },
};

// The /dash-only header loader is not offered here: an API request never
// carries the verified dashboard identity header (#413).
vi.mock("../../../../src/subscriber-ledger-runtime", () => ({
  loadHumanIdentityRequestContext: mocks.loadIdentity,
  authorizeSubscriberLedgerIdentity: mocks.authorizeIdentity,
}));
vi.mock("../../../../src/human-mutation-runtime", () => ({
  executeIdempotentHumanMutation: async ({
    execute,
  }: {
    execute: () => Promise<Response>;
  }) => execute(),
  HumanMutationExecutionNotStartedError: class extends Error {
    override readonly cause: unknown;
    constructor(cause: unknown) {
      super("not_started");
      this.cause = cause;
    }
  },
  HumanMutationIdempotencyError: class extends Error {},
  verifyHumanMutation: mocks.verifyMutation,
}));

import { GET, POST } from "./route";

const evidence = {
  lawfulBasis: "express",
  source: "public_form",
  occurredAt: "2026-07-27T18:00:00.000Z",
  disclosureVersion: "newsletter-v1",
  collectionSurface: "/newsletter",
  evidenceReference: "submission-1",
} as const;

describe("subscriber ledger endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadIdentity.mockResolvedValue({ identity });
    mocks.authorizeIdentity.mockResolvedValue({ identity, application });
    mocks.verifyMutation.mockResolvedValue(undefined);
  });

  it("loads the reader from the Access assertion on a read", async () => {
    mocks.listIdentities.mockResolvedValue([]);
    const request = new Request(
      "https://foundry.example/api/foundry-cms/subscribers",
      { headers: { "cf-access-jwt-assertion": "assertion" } },
    );

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(mocks.loadIdentity).toHaveBeenCalledWith(request.headers);
    expect(mocks.authorizeIdentity).toHaveBeenCalledWith({ identity });
    expect(mocks.listIdentities).toHaveBeenCalledWith({ actor: identity });
  });

  it("returns an audited provider-neutral ledger as a private download", async () => {
    mocks.exportLedger.mockResolvedValue({
      schemaVersion: 1,
      siteId: "site_reference",
      exportedAt: "2026-07-27T18:00:00.000Z",
      subscribers: [],
      events: [],
    });

    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/subscribers?format=ledger",
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toContain(
      "foundry-subscriber-ledger.json",
    );
    expect(mocks.exportLedger).toHaveBeenCalledWith({ actor: identity });
  });

  it("downloads the subscriber list as an audited CSV", async () => {
    mocks.exportLedger.mockResolvedValue({
      schemaVersion: 1,
      siteId: "site_reference",
      exportedAt: "2026-07-27T18:00:00.000Z",
      subscribers: [
        {
          id: "subscriber-1",
          siteId: "site_reference",
          identityKey: "a".repeat(64),
          email: "person@example.com",
          state: "active",
          createdAt: "2025-06-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      events: [
        {
          id: "event-1",
          siteId: "site_reference",
          subscriberId: "subscriber-1",
          type: "consent_recorded",
          occurredAt: "2026-01-01T00:00:00.000Z",
          recordedAt: "2026-01-01T00:00:00.000Z",
          actor: { type: "human", membershipId: "membership-owner" },
          evidence: {
            lawfulBasis: "express",
            source: "public_form",
            occurredAt: "2026-01-01T00:00:00.000Z",
            disclosureVersion: "newsletter-v1",
            collectionSurface: "/newsletter",
            evidenceReference: "submission-1",
          },
        },
      ],
    });

    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/subscribers?format=csv",
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain(
      "subscribers.csv",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.text();
    expect(body).toContain("Email address,State,Consent date");
    // The consent date comes from the event history, not the subscriber
    // record's own createdAt (deliberately left different above).
    expect(body).toContain(
      "person@example.com,Confirmed,2026-01-01T00:00:00.000Z",
    );
    // The export goes through the same Owner-only, audited query the table
    // uses — the CSV that reaches an Editor's request refuses exactly like
    // that query does, with no separate unaudited path.
    expect(mocks.exportLedger).toHaveBeenCalledWith({ actor: identity });
  });

  it("refuses the CSV export when the human is unauthorized", async () => {
    mocks.exportLedger.mockRejectedValueOnce(
      new AccessDeniedError("capability_not_authorized"),
    );

    const response = await GET(
      new Request(
        "https://foundry.example/api/foundry-cms/subscribers?format=csv",
      ),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "not_authorized",
    });
  });

  it("does not expose identities when the human is unauthorized", async () => {
    mocks.listIdentities.mockRejectedValueOnce(
      new AccessDeniedError("capability_not_authorized"),
    );

    const response = await GET(
      new Request("https://foundry.example/api/foundry-cms/subscribers"),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "not_authorized",
    });
  });

  it("rejects incomplete consent evidence before command dispatch", async () => {
    const response = await POST(
      new Request("https://foundry.example/api/foundry-cms/subscribers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "record_consent",
          email: "person@example.com",
          evidence: { ...evidence, disclosureVersion: undefined },
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.authorizeIdentity).not.toHaveBeenCalled();
  });

  it("dispatches explicit resubscription with the recorded mutation marker", async () => {
    mocks.resubscribe.mockResolvedValue({
      id: "subscriber-1",
      email: "person@example.com",
      state: "active",
    });

    const response = await POST(
      new Request("https://foundry.example/api/foundry-cms/subscribers", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "subscriber-resubscribe-1",
        },
        body: JSON.stringify({
          action: "resubscribe",
          email: "person@example.com",
          evidence,
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(
      response.headers.get("x-foundry-mutation-result"),
    ).toBe("recorded");
    expect(mocks.resubscribe).toHaveBeenCalledWith({
      actor: identity,
      email: "person@example.com",
      evidence,
    });
  });

  describe("an error thrown by another module copy of the application package", () => {
    // See #409: a development store can throw another copy's error class.
    function post(action: string, key: string) {
      return POST(
        new Request("https://foundry.example/api/foundry-cms/subscribers", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify({
            action,
            email: "person@example.com",
            evidence,
          }),
        }),
      );
    }

    it("answers 409 when the subscriber already exists", async () => {
      const otherCopy = await loadSecondApplicationCopy();
      mocks.recordConsent.mockRejectedValue(
        new otherCopy.SubscriberAlreadyExistsError(),
      );
      const response = await post("record_consent", "subscriber-other-copy-1");
      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 409,
        body: { error: "subscriber_already_exists" },
      });
    });

    it("answers 409 when an erased subscriber asks to come back", async () => {
      const otherCopy = await loadSecondApplicationCopy();
      mocks.resubscribe.mockRejectedValue(
        new otherCopy.ErasedSubscriberError(),
      );
      const response = await post("resubscribe", "subscriber-other-copy-2");
      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 409,
        body: { error: "erased_subscriber_cannot_be_reactivated" },
      });
    });
  });
});
