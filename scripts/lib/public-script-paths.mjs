export function publicScriptPaths(html) {
  const scriptSources = Array.from(
    html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"[^>]*>/g),
    (match) => match[1],
  );
  const preloadSources = Array.from(
    html.matchAll(
      /<link\b(?=[^>]*\brel="(?:preload|modulepreload)")(?=[^>]*(?:\bas="script"|\brel="modulepreload"))[^>]*\bhref="([^"]+\.js)"[^>]*>/g,
    ),
    (match) => match[1],
  );

  return [...new Set([...scriptSources, ...preloadSources])];
}

/** Local scripts whose bytes the bundle verifier can inspect. */
export function publicBundleScriptPaths(html) {
  const sources = publicScriptPaths(html);
  const webAnalyticsScript =
    "https://static.cloudflareinsights.com/beacon.min.js";
  const unexpected = sources.filter(
    (source) => !source.startsWith("/_next/") && source !== webAnalyticsScript,
  );
  if (unexpected.length > 0) {
    throw new Error("An unexpected script was found on a public page.");
  }
  if (sources.includes(webAnalyticsScript)) {
    if (!html.includes("data-cf-beacon=") || html.includes("/api/analytics/page-view")) {
      throw new Error("The Web Analytics page has an invalid traffic beacon.");
    }
  }
  return sources.filter((source) => source.startsWith("/_next/"));
}

export function publicStylePaths(html) {
  return [
    ...new Set(
      Array.from(
        html.matchAll(
          /<link\b(?=[^>]*\brel="stylesheet")[^>]*\bhref="([^"]+\.css)"[^>]*>/g,
        ),
        (match) => match[1],
      ),
    ),
  ];
}
