import {
  AccessDeniedError,
  createSubscriberLedgerApplication,
  type SubscriberLedgerApplication,
  type SubscriberLedgerStore,
} from "@humber-foundry/application";

import type { SiteId } from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "../foundry/site-definition";

import { createD1SubscriberLedgerStore } from "./d1-subscriber-ledger-store";
import {
  HumanAccessConfigurationError,
  readSubscriberIdentityKeySecret,
  type HumanAccessEnvironment,
} from "./human-access-configuration";

/**
 * The subscriber ledger for callers with no person signed in: the public
 * unsubscribe page and provider callbacks. Every human capability is refused,
 * so only the provider commands work.
 *
 * This module carries no `server-only` marker. The Worker entry records an
 * unsubscribe through it before OpenNext runs (#285), and that marker throws
 * outside a Next.js server component. The site id comes from
 * `foundry/site-definition.ts` for the same reason.
 */
export function createSubscriberLedgerIntegrationApplication({
  siteId,
  store,
  identityKeySecret,
}: {
  siteId: SiteId;
  store: SubscriberLedgerStore;
  identityKeySecret: string;
}): SubscriberLedgerApplication {
  return createSubscriberLedgerApplication({
    siteId,
    store,
    identityKeySecret,
    authorize: async () => {
      throw new AccessDeniedError("capability_not_authorized");
    },
  });
}

/** The ledger store and identity key secret from one set of bindings. */
export function subscriberLedgerDependenciesFromBindings(
  environment: HumanAccessEnvironment,
): { store: SubscriberLedgerStore; identityKeySecret: string } {
  if (environment.FOUNDRY_DB === undefined) {
    throw new HumanAccessConfigurationError();
  }
  return {
    store: createD1SubscriberLedgerStore(environment.FOUNDRY_DB),
    identityKeySecret: readSubscriberIdentityKeySecret(environment),
  };
}

/** The same ledger, built from one set of Cloudflare bindings. */
export function subscriberLedgerIntegrationApplicationFromBindings(
  environment: HumanAccessEnvironment,
): SubscriberLedgerApplication {
  return createSubscriberLedgerIntegrationApplication({
    siteId: installedSiteDefinition.site.id,
    ...subscriberLedgerDependenciesFromBindings(environment),
  });
}
