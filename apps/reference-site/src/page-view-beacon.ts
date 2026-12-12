/**
 * The page-view beacon. See ADR-0055.
 *
 * Public pages are static files that Cloudflare serves without the Worker
 * (ADR-0051), so the Worker no longer sees a page view. Each public page
 * carries this small inline script instead. It runs once when the page loads
 * and sends one `navigator.sendBeacon` request to the site's own beacon
 * route. The Worker answers that route before OpenNext loads Next.js.
 *
 * The beacon carries two values: the page's path, and the host of the page
 * the reader came from. The referring path and query string never leave the
 * browser. The script reads no cookie, sets no cookie and stores nothing in
 * the browser.
 *
 * The script is inline, so it needs no extra request and no file outside
 * `/_next/`. Every failure is caught, so a browser with no beacon, a blocked
 * beacon or a failed route never changes the page.
 *
 * `custom-worker.ts` reaches this module, so it must not import
 * `server-only`.
 */

/** The beacon route. It is below `/api/`, so the Worker serves it. */
export const pageViewBeaconPath = "/api/analytics/page-view";

export const pageViewBeaconScript =
  "(function(){try{var h='';try{h=document.referrer?" +
  "new URL(document.referrer).hostname:''}catch(e){}" +
  `navigator.sendBeacon(${JSON.stringify(pageViewBeaconPath)},` +
  "JSON.stringify({path:location.pathname,referrerHost:h}))}catch(e){}})();";
