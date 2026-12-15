import { SiteNotFoundPage } from "@/components/site-not-found";
import { dashboardLanguage } from "@/src/dashboard-language";

// The site's not-found page inside this root layout. See ADR-0053. The
// dashboard is in English only (spec #291, decision 10).
export default function DashboardNotFound() {
  return <SiteNotFoundPage language={dashboardLanguage} />;
}
