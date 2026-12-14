"use client";

import { useCallback, useState } from "react";

import type { ContentRevision } from "@humber-foundry/application";

import {
  ContentEditor,
  designFieldGroups,
  pageFieldGroups,
} from "./content-editor";
import { advanceWorkspaceRevisionHead } from "./workspace-revision";
import type { EditorPageSummary } from "../src/editor-page-selection";
// Type only — erased at compile, so the server-only module is never bundled
// into this client component.
import type { SiteImageTile } from "../src/site-used-photos";

/**
 * The editing surface Pages and Design share. Both destinations edit the same
 * revision through the same save and publish controls; they differ only in
 * which part of it they put in front of the owner — Pages shows the canvas and
 * the site-wide text fields, Design shows the design tokens.
 *
 * The surface holds the revision head so the editor keeps working across
 * saves without a reload.
 */
const variants = {
  pages: {
    heading: "Pages",
    fieldGroups: pageFieldGroups,
    showComposition: true,
    showPublicationHistory: true,
  },
  design: {
    // Names the editing surface for a screen reader. The page's own <h1> is
    // already "Design", so this says which part of the page it is.
    heading: "Design controls",
    fieldGroups: designFieldGroups,
    showComposition: false,
    showDesignDestination: true,
    showPublicationHistory: false,
  },
} as const;

export function WorkspaceEditorSurface({
  variant,
  csrfToken,
  contentRevision,
  initialPreviewUrl,
  initialContentStale,
  activeWorkspaceUrl,
  staleRecovery,
  siteImages,
  selectedPageId,
  selectedLanguage,
  pages = [],
}: {
  variant: keyof typeof variants;
  csrfToken: string;
  contentRevision: ContentRevision;
  initialPreviewUrl: string;
  initialContentStale?: boolean;
  activeWorkspaceUrl: string;
  staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>;
  siteImages: ReadonlyArray<SiteImageTile>;
  /** The page the owner opened. Design edits the whole site and passes none. */
  selectedPageId?: string;
  /** The language from `&lang=` in the address. Design passes none. */
  selectedLanguage?: string;
  /** Every page of the draft, for the page switcher. */
  pages?: ReadonlyArray<EditorPageSummary>;
}) {
  const [head, setHead] = useState({
    revision: contentRevision,
    previewUrl: initialPreviewUrl,
  });
  const advanceRevisionHead = useCallback(
    (incoming: ContentRevision, previewUrl: string) => {
      setHead((current) =>
        advanceWorkspaceRevisionHead(current, incoming, previewUrl),
      );
    },
    [],
  );

  return (
    <ContentEditor
      csrfToken={csrfToken}
      initialRevision={contentRevision}
      revisionHead={head.revision}
      revisionHeadPreviewUrl={head.previewUrl}
      onRevisionSaved={advanceRevisionHead}
      initialPreviewUrl={initialPreviewUrl}
      initialStale={initialContentStale}
      activeWorkspaceUrl={activeWorkspaceUrl}
      staleRecovery={staleRecovery}
      siteImages={siteImages}
      selectedPageId={selectedPageId}
      selectedLanguage={selectedLanguage}
      pages={pages}
      {...variants[variant]}
    />
  );
}
