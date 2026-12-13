import { pageViewBeaconScript } from "@/src/page-view-beacon";

/**
 * The inline page-view beacon script for one public page. See ADR-0055.
 *
 * Only the public page routes render it. Preview, the dashboard and the
 * not-found page do not, so they are never counted.
 */
export function PageViewBeacon() {
  return <script dangerouslySetInnerHTML={{ __html: pageViewBeaconScript }} />;
}
