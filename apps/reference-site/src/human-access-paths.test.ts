import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  environment: {} as Record<string, unknown>,
  createStore: vi.fn(),
  createSynchronizer: vi.fn(),
  createApplication: vi.fn(),
  requireCapability: vi.fn(),
  authenticate: vi.fn(),
  readHeader: vi.fn(),
}));

vi.mock("./human-access-environment", () => ({
  loadHumanAccessEnvironment: async () => mocks.environment,
}));
vi.mock("./d1-human-access-store", () => ({
  createD1HumanAccessStore: mocks.createStore,
}));
vi.mock("./human-access-configuration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./human-access-configuration")>()),
  createDeferredAccessEligibilitySynchronizer: mocks.createSynchronizer,
}));
vi.mock("./access-authentication", () => ({
  authenticateCloudflareAccessIdentity: mocks.authenticate,
}));
vi.mock("./verified-dashboard-identity", () => ({
  readVerifiedDashboardIdentity: mocks.readHeader,
}));
vi.mock("@humber-foundry/application", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@humber-foundry/application")>();
  return {
    ...actual,
    createHumanAccessApplication: (
      ...args: Parameters<typeof actual.createHumanAccessApplication>
    ) => {
      mocks.createApplication(...args);
      const application = actual.createHumanAccessApplication(...args);
      return {
        ...application,
        queries: {
          ...application.queries,
          requireCapability: (
            input: Parameters<typeof application.queries.requireCapability>[0],
          ) => {
            mocks.requireCapability(input.capability);
            return application.queries.requireCapability(input);
          },
        },
      };
    },
  };
});

import {
  createHumanMembershipId,
  createHumanUserId,
  createInMemoryHumanAccessStore,
} from "@humber-foundry/application";

import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanAccessRequestContext,
  loadHumanIdentityRequestContext,
} from "./human-access-runtime";
import { HumanAccessConfigurationError } from "./human-access-configuration";
import { installedSite } from "../foundry/site-definition.server";

const identity = Object.freeze({
  binding: Object.freeze({
    issuer: "https://foundry.cloudflareaccess.com",
    subject: "owner-subject",
  }),
  email: "owner@example.com",
  nonce: "owner-nonce",
});
const database = { name: "FOUNDRY_DB" };
const synchronizer = { async replaceExactEmailEligibility() {} };

/**
 * The two ways a request loads a person (#413).
 *
 * A page under /dash reads the identity the Worker verified and put in a
 * header. An API route checks the Cloudflare Access assertion itself. Both
 * must then authorize the person in exactly the same way: the capability
 * `dashboard.view`, the D1 human access store on `FOUNDRY_DB`, and the
 * deferred eligibility sync built from the same environment.
 */
describe("the /dash header path and the /api assertion path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.environment = {
      FOUNDRY_DB: database,
      FOUNDRY_ACCESS_ISSUER: identity.binding.issuer,
      FOUNDRY_ACCESS_AUDIENCE: "reference-audience",
    };
    mocks.createStore.mockImplementation(() =>
      createInMemoryHumanAccessStore({
        memberships: [
          {
            id: createHumanMembershipId("membership-owner"),
            siteId: installedSite.application.siteId,
            userId: createHumanUserId("user-owner"),
            email: identity.email,
            identityBinding: identity.binding,
            role: "owner",
            status: "active",
          },
        ],
      }),
    );
    mocks.createSynchronizer.mockReturnValue(synchronizer);
    mocks.authenticate.mockResolvedValue(identity);
    mocks.readHeader.mockReturnValue(identity);
  });

  async function authorizationOf(load: () => Promise<unknown>) {
    vi.clearAllMocks();
    const result = await load();
    return {
      result,
      stores: mocks.createStore.mock.calls,
      synchronizers: mocks.createSynchronizer.mock.calls,
      applications: mocks.createApplication.mock.calls.map(([options]) => ({
        siteId: options.siteId,
        eligibilitySynchronizer: options.eligibilitySynchronizer,
      })),
      capabilities: mocks.requireCapability.mock.calls,
    };
  }

  it("authorizes with the same capability, store and eligibility sync", async () => {
    const dash = await authorizationOf(() =>
      loadHumanAccessRequestContext(new Headers()),
    );
    const api = await authorizationOf(async () =>
      authorizeAuthenticatedHumanIdentity(
        await loadHumanIdentityRequestContext(new Headers()),
      ),
    );

    expect(dash.stores).toEqual([[database]]);
    expect(dash.synchronizers).toEqual([[mocks.environment]]);
    expect(dash.applications).toEqual([
      {
        siteId: installedSite.application.siteId,
        eligibilitySynchronizer: synchronizer,
      },
    ]);
    expect(dash.capabilities).toEqual([["dashboard.view"]]);

    expect(api.stores).toEqual(dash.stores);
    expect(api.synchronizers).toEqual(dash.synchronizers);
    expect(api.applications).toEqual(dash.applications);
    expect(api.capabilities).toEqual(dash.capabilities);
    expect(api.result).toMatchObject({
      state: "authorized",
      identity,
      membership: { role: "owner", status: "active" },
    });
    expect(api.result).toMatchObject({
      state: (dash.result as { state: string }).state,
      identity: (dash.result as { identity: unknown }).identity,
    });
  });

  it("checks the assertion with the environment the header path also reads", async () => {
    await loadHumanIdentityRequestContext(
      new Headers({ "cf-access-jwt-assertion": "assertion" }),
    );
    expect(mocks.authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ environment: mocks.environment }),
    );
    expect(mocks.readHeader).not.toHaveBeenCalled();
  });

  it("fails closed with the same error on both paths when the database is absent", async () => {
    mocks.environment = { ...mocks.environment, FOUNDRY_DB: undefined };
    await expect(
      loadHumanAccessRequestContext(new Headers()),
    ).rejects.toBeInstanceOf(HumanAccessConfigurationError);
    await expect(
      loadHumanIdentityRequestContext(new Headers()),
    ).rejects.toBeInstanceOf(HumanAccessConfigurationError);
    // The API path refuses before it checks the assertion.
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });
});
