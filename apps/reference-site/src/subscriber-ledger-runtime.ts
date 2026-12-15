import "server-only";

import {
  AccessDeniedError,
  createInMemorySubscriberLedgerStore,
  createSubscriberLedgerApplication,
  type SubscriberLedgerApplication,
  type SubscriberLedgerStore,
} from "@humber-foundry/application";

import {
  countSubscribersByDisplayState,
  type SubscriberStateCounts,
} from "./subscriber-display";

import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanIdentityRequestContext,
  type AuthenticatedHumanIdentityContext,
  type HumanAccessRequestContext,
} from "./human-access-runtime";
import { loadHumanAccessEnvironment } from "./human-access-environment";
import {
  createSubscriberLedgerIntegrationApplication,
  subscriberLedgerDependenciesFromBindings,
  type SubscriberLedgerDependencies,
} from "./subscriber-ledger-integration";
import { installedSite } from "../foundry/site-definition.server";

export type SubscriberLedgerRequestContext = Readonly<{
  identity: HumanAccessRequestContext["identity"];
  application: SubscriberLedgerApplication;
}>;

const localStore = createInMemorySubscriberLedgerStore();

async function createContext({
  humanContext,
  store,
  identityKeySecret,
}: {
  humanContext: HumanAccessRequestContext;
  store: SubscriberLedgerStore;
  identityKeySecret: string;
}): Promise<SubscriberLedgerRequestContext> {
  if (humanContext.state !== "authorized") {
    throw new AccessDeniedError("capability_not_authorized");
  }
  return {
    identity: humanContext.identity,
    application: createSubscriberLedgerApplication({
      siteId: installedSite.application.siteId,
      store,
      identityKeySecret,
      authorize: (actor, capability) =>
        humanContext.application.queries.requireCapability({
          actor,
          capability,
        }),
    }),
  };
}

async function loadDependencies(): Promise<SubscriberLedgerDependencies> {
  if (process.env.NODE_ENV === "development") {
    return {
      store: localStore,
      identityKeySecret:
        "local-development-subscriber-identity-secret",
    };
  }
  return subscriberLedgerDependenciesFromBindings(
    await loadHumanAccessEnvironment(),
  );
}

export async function loadSubscriberLedgerIntegrationApplication() {
  return createSubscriberLedgerIntegrationApplication(await loadDependencies());
}

export async function authorizeSubscriberLedgerIdentity(
  identityContext: AuthenticatedHumanIdentityContext,
) {
  const dependencies = await loadDependencies();
  return createContext({
    humanContext:
      await authorizeAuthenticatedHumanIdentity(identityContext),
    ...dependencies,
  });
}

/**
 * The subscriber ledger for a person the caller has already loaded and
 * authorized. It loads no person itself. An API route loads the person with
 * `loadHumanIdentityRequestContext` and uses `authorizeSubscriberLedgerIdentity`;
 * a page under /dash uses `loadDashboardSubscriberLedgerRequestContext` (#413).
 */
export async function subscriberLedgerRequestContextFor(
  humanContext: HumanAccessRequestContext,
) {
  const dependencies = await loadDependencies();
  return createContext({ humanContext, ...dependencies });
}

/**
 * How many subscribers are in each display state. The count itself carries
 * no identity — it can never return an address, so it needs no capability
 * check and no sensitive-access audit record, unlike `listIdentities`. This
 * is what an Editor and an MCP client see on the Subscribers screen, exactly
 * as an Owner does.
 *
 * It still takes the caller's authorized dashboard access context, not
 * because the count needs it, but so only a route that has already
 * authenticated a dashboard member can reach it at all — this must never
 * become a query anyone can call from an unauthenticated path.
 */
export async function loadSubscriberStateCounts(
  access: Extract<HumanAccessRequestContext, { state: "authorized" }>,
): Promise<SubscriberStateCounts> {
  void access;
  const { store } = await loadDependencies();
  const subscribers = await store.listSubscribers(
    installedSite.application.siteId,
  );
  return countSubscribersByDisplayState(subscribers);
}

export { loadHumanIdentityRequestContext };
