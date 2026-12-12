import {
  AccessDeniedError,
  createSubscriberLedgerApplication,
  type SubscriberLedgerApplication,
  type SubscriberLedgerStore,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "../foundry/site-definition";

import { createD1SubscriberLedgerStore } from "./d1-subscriber-ledger-store";
import {
  HumanAccessConfigurationError,
  readSubscriberIdentityKeySecret,
  type HumanAccessEnvironment,
} from "./human-access-configuration";

/**
 * This module has no `server-only` marker, because that marker throws outside
 * a Next.js server component. The Worker entry reaches this module through
 * `public-worker-routes.ts`.
 *
 * Importers: `public-worker-routes.ts` and `subscriber-ledger-runtime.ts`.
 * No browser code imports it.
 */

/** The ledger store and the secret that makes a subscriber identity key. */
export type SubscriberLedgerDependencies = Readonly<{
  store: SubscriberLedgerStore;
  identityKeySecret: string;
}>;

/**
 * The subscriber ledger for callers with no person signed in: the public
 * unsubscribe page and provider callbacks. Every human capability is refused,
 * so only the provider commands work.
 *
 * The site id comes from `foundry/site-definition.ts`, which has no
 * `server-only` marker.
 */
export function createSubscriberLedgerIntegrationApplication({
  store,
  identityKeySecret,
}: SubscriberLedgerDependencies): SubscriberLedgerApplication {
  return createSubscriberLedgerApplication({
    siteId: installedSiteDefinition.site.id,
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
): SubscriberLedgerDependencies {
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
  return createSubscriberLedgerIntegrationApplication(
    subscriberLedgerDependenciesFromBindings(environment),
  );
}
