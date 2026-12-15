import type { Campaign, CampaignRevision } from "@humber-foundry/application";

import type { CampaignListEntry } from "../components/campaign-operations";
import { formatDashboardMoment } from "./dashboard-time";

/**
 * The campaign list as the server sends it: each email as the application
 * listed it, plus when it was last changed, written once here in the site's
 * time zone. The page and the list read in the campaigns route both use this,
 * so the first draw and every later read show the same server-made text
 * (#390).
 */
export function campaignListEntries(
  campaigns: ReadonlyArray<
    Readonly<{ campaign: Campaign; revision: CampaignRevision }>
  >,
  timeZone: string,
): ReadonlyArray<CampaignListEntry> {
  return campaigns.map((entry) => ({
    ...entry,
    updatedAtText: formatDashboardMoment(entry.campaign.updatedAt, timeZone),
  }));
}
