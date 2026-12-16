import type { NextConfig } from "next";

import { dashboardContentSecurityPolicyHeaders } from "./src/dashboard-content-security-policy";
import { privatePreviewHostname } from "./src/private-preview-origin";

const allowedPrivatePreviewHost = privatePreviewHostname(
  process.env.FOUNDRY_PRIVATE_PREVIEW_ORIGIN,
);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: [allowedPrivatePreviewHost],
  env: {
    FOUNDRY_RELEASE_COMMIT_SHA:
      process.env.WORKERS_CI_COMMIT_SHA ??
      process.env.FOUNDRY_RELEASE_COMMIT_SHA ??
      "",
  },
  // The app has one root layout per top-level route (ADR-0053), so the page
  // for an unmatched address comes from `app/global-not-found.tsx`.
  experimental: {
    globalNotFound: true,
    // A dev server that starts on a saved Turbopack dev cache can hang at
    // "Compiling /" (#404). The browser test scripts set
    // FOUNDRY_BROWSER_TEST_DEV_CACHE=off, so each of their dev servers starts
    // with no saved cache. Without the variable, `next dev` keeps the Next
    // default and uses the cache. `next build` does not read this setting.
    turbopackFileSystemCacheForDev:
      process.env.FOUNDRY_BROWSER_TEST_DEV_CACHE !== "off",
  },
  transpilePackages: [
    "@humber-foundry/application",
    "@humber-foundry/site-definition",
  ],
  // Every dashboard document may run scripts and open frames from the site's
  // own origin only, so no editing surface can reach a third party (#234).
  async headers() {
    return dashboardContentSecurityPolicyHeaders({
      development: process.env.NODE_ENV !== "production",
    });
  },
};

export default nextConfig;
