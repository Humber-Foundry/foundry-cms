import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "../app/public.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { waitFor } from "../src/test-support/wait-for";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #272 in a real browser: the editor's browse mode draws one post list
 * on the home page. The editor keeps a section that is hidden in French, as
 * it keeps every hidden section, so the French browse mode draws the section
 * and no automatic "Latest posts" list. Edit mode dims it, with the line
 * above it, as it dims every hidden section.
 */

const sectionId = "section_recent_posts";

/**
 * The installed site in English and French, with one public post and a
 * Recent posts section at the end of the home page, hidden in French. The
 * first check names the fault on a release that has no such section.
 */
function siteWithHiddenSection(): SiteDefinition {
  expect(
    installedPageComponentRegistry.allowedComponents,
    "the Recent posts section is registered",
  ).toContain("recentPosts");
  const section = {
    ...installedPageComponentRegistry.createDefault("recentPosts", sectionId),
    hiddenIn: ["fr"],
  } as PageSection;
  const home = homePage(installedSiteDefinition);
  return {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
    blog: {
      ...installedSiteDefinition.blog,
      posts: [
        {
          id: createBlogPostId("00000000-0000-4000-8000-000000000401"),
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
          slug: "browse-post",
          title: "A post in browse mode",
          excerpt: "Shown in both languages.",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("Body."),
        },
      ],
    },
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [...candidate.sections, section] }
        : candidate,
    ),
  };
}

const mounted: Array<Readonly<{ host: HTMLElement; root: ReturnType<typeof createRoot> }>> = [];

function openEditor(workspaceId: string, definition: SiteDefinition, language: string): HTMLElement {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/foundry-cms/publications")
        ? Response.json({ publication: null })
        : new Promise<Response>(() => undefined),
    ),
  );
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const revision = {
    workspaceId,
    revision: 2,
    definition,
    inputs: {
      contentHash: "recent-posts-hash-2",
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-recent-posts",
      productionBase: "published-recent-posts",
    },
    createdAt: "2026-12-25T00:00:00.000Z",
    createdBy: "membership-recent-posts",
  };
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-recent-posts",
        initialRevision: revision as never,
        initialPreviewUrl: "/preview/recent-posts",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        revisionHead: revision as never,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"],
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        selectedLanguage: language,
      }),
    ),
  );
  mounted.push({ host, root });
  return host;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    host.remove();
  }
  vi.unstubAllGlobals();
});

describe("the home page in the editor's browse mode has one post list (#272)", () => {
  it("draws the section and no automatic list in English", async () => {
    const workspaceId = "workspace_recent_posts_english";
    await clearContentEditorOutbox(workspaceId);
    const host = openEditor(workspaceId, siteWithHiddenSection(), "en");
    await waitFor(
      () => host.querySelector(".editor-browse #section_services") !== null,
      "browse mode",
    );
    expect(host.querySelector(`.editor-browse #${sectionId}`)?.textContent).toContain(
      "A post in browse mode",
    );
    expect(host.querySelector(".editor-browse #blog_index_title"), "the automatic list").toBeNull();
  });

  it("in French, keeps the hidden section and draws no automatic list", async () => {
    const workspaceId = "workspace_recent_posts_french";
    await clearContentEditorOutbox(workspaceId);
    const host = openEditor(workspaceId, siteWithHiddenSection(), "fr");
    await waitFor(
      () => host.querySelector(".editor-browse #section_services") !== null,
      "browse mode",
    );
    expect(host.querySelector(`.editor-browse #${sectionId}`)?.textContent).toContain(
      "A post in browse mode",
    );
    expect(host.querySelector(".editor-browse #blog_index_title"), "the automatic list").toBeNull();

    const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    );
    await userEvent.click(edit!);
    const frame = () =>
      host
        .querySelector("iframe")
        ?.contentDocument?.getElementById(sectionId)
        ?.closest<HTMLElement>('.section-hidden-in-language[data-hidden-in="fr"]') ?? null;
    await waitFor(() => frame() !== null, "the dimmed section in Edit mode");
    expect(frame()!.querySelector(".section-hidden-note")?.textContent).toBe(
      "Shown in English only — Show in French",
    );
    const body = frame()!.querySelector<HTMLElement>(".section-hidden-body")!;
    expect(body.ownerDocument.defaultView!.getComputedStyle(body).opacity).toBe("0.45");
  });
});
