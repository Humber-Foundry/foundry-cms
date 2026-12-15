import type { CampaignStrings } from "@humber-foundry/application";

import { productStringsFor } from "./product-strings";

/**
 * The fixed words of a campaign email in one language, from the product
 * string catalogue with the installation's overrides (ADR-0060). A campaign
 * revision stores the words of its languages when it is written, so a later
 * catalogue change never changes the bytes of a revision (ADR-0071).
 */
export function campaignStringsFor(language: string): CampaignStrings {
  const { campaignEmail } = productStringsFor(language);
  return Object.freeze({
    unsubscribe: campaignEmail.unsubscribe,
    readMore: campaignEmail.readMore,
  });
}
