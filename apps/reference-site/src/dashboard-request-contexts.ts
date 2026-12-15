import "server-only";

import {
  campaignRequestContextFor,
  type CampaignRequestContext,
} from "./campaign-runtime";
import { loadHumanAccessRequestContext } from "./human-access-runtime";
import { subscriberLedgerRequestContextFor } from "./subscriber-ledger-runtime";

/**
 * The campaign and subscriber contexts for a page under /dash.
 *
 * Only pages under /dash may import this module. The Worker checks the
 * Cloudflare Access assertion for /dash and /dash/*, removes the assertion,
 * and passes the person on in the verified dashboard identity header. These
 * loaders read that header. An /api request never has it, so an API route
 * loads the person from the assertion with `loadHumanIdentityRequestContext`
 * instead. `dashboard-identity-header-callers.test.ts` fails when code that
 * runs outside /dash reaches this module (#413).
 */

export async function loadDashboardCampaignRequestContext(
  requestHeaders: Headers,
): Promise<CampaignRequestContext> {
  return campaignRequestContextFor(
    await loadHumanAccessRequestContext(requestHeaders),
  );
}

export async function loadDashboardSubscriberLedgerRequestContext(
  requestHeaders: Headers,
) {
  return subscriberLedgerRequestContextFor(
    await loadHumanAccessRequestContext(requestHeaders),
  );
}
