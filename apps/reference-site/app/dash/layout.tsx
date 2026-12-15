import type { Metadata } from "next";
import type { ReactNode } from "react";

// First, so the shared stylesheet comes before the dashboard's own rules.
import { RootDocument, rootMetadata } from "@/components/root-document";
import { roleDisplayLabel } from "@/components/access-display";
import { DashboardNav } from "@/components/dashboard-nav";
import { InvitationActivation } from "@/components/invitation-activation";
import { dashboardLanguage } from "@/src/dashboard-language";
import { createHumanMutationToken } from "@/src/human-mutation-runtime";
import { siteInitial } from "@/src/site-display";
import {
  loadDashboardAccess,
  loadPublishedDefinition,
} from "@/src/dashboard-page-context";

import "./dashboard.css";
// The site's own stylesheet: the editing canvas and previews render real
// sections, and syncHostStyles copies these rules into the canvas iframe.
// Without it the canvas shows a bare skeleton instead of the real site.
import "../public.css";
// The editor's own vendor stylesheet, chosen deliberately over
// "@puckeditor/core/puck.css": that default file `@import`s a font
// stylesheet from an outside server (rsms.me) on every dashboard page load.
// This build has no `@font-face` for that font, and the dashboard's own type
// system (dashboard.css) already uses the system font stack everywhere, so
// the editor gains nothing from the outside request. This variant is the
// same stylesheet with that one `@import` removed; everything else is
// identical, and the editor falls back to the same system font stack.
import "@puckeditor/core/no-external.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = rootMetadata;

/**
 * The dashboard is English only in v1 (spec #291, decision 10), so its
 * document language is `dashboardLanguage` (`en`) on every site. This is a
 * root layout (ADR-0053).
 */
export default async function DashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <RootDocument lang={dashboardLanguage}>
      <DashboardChrome>{children}</DashboardChrome>
    </RootDocument>
  );
}

/**
 * The chrome every dashboard destination shares: who is signed in, a link back
 * to the public site, and the one navigation. Each destination supplies its own
 * `<main>` so there is exactly one per page.
 */
async function DashboardChrome({ children }: { children: ReactNode }) {
  const access = await loadDashboardAccess();

  if (access.state === "invited") {
    return (
      <InvitationActivation
        csrfToken={await createHumanMutationToken(access.identity)}
        email={access.identity.email}
      />
    );
  }

  const definition = await loadPublishedDefinition();

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <a className="wordmark wordmark-dashboard" href="/dash">
          <span aria-hidden="true">{siteInitial(definition.site.name)}</span>
          {definition.site.name}
        </a>
        <div className="dashboard-header-meta">
          <span className="signed-in-as">
            <span className="signed-in-as-email">{access.membership.email}</span>
            <span className="signed-in-as-dot" aria-hidden="true">
              ·
            </span>
            <span className="signed-in-as-role">
              {roleDisplayLabel[access.membership.role]}
            </span>
          </span>
          <a href="/">View public site ↗</a>
        </div>
      </header>
      <div className="dashboard-layout">
        <DashboardNav role={access.membership.role} />
        {children}
      </div>
    </div>
  );
}
