import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createContentWorkspaceId } from "@humber-foundry/application";

import { twoPageSiteDefinition } from "@/src/test-support/two-page-site-definition";
import {
  heroTitleFrench,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";

const mocks = vi.hoisted(() => ({
  loadRevisionPreview: vi.fn(),
}));

// See the home preview route's test for why "server-only" and React's
// `cache` need mocking even though this test never runs the real
// `loadRevisionPreview`.
vi.mock("server-only", () => ({}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache<T extends (...args: never[]) => unknown>(callback: T): T {
      return callback as T;
    },
  };
});
vi.mock("next/navigation", () => ({
  notFound() {
    throw new Error("not_found");
  },
}));
vi.mock("@/src/revision-preview-page", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/src/revision-preview-page")>();
  return { ...actual, loadRevisionPreview: mocks.loadRevisionPreview };
});

import SitePagePreviewPage, { generateMetadata } from "./page";

function previewRevision() {
  return {
    workspaceId: createContentWorkspaceId("workspace_page_197"),
    revision: 9,
    createdAt: "2026-09-19T00:00:00.000Z",
    definition: twoPageSiteDefinition,
    inputs: {
      contentHash: "a".repeat(64),
      schemaVersion: twoPageSiteDefinition.schemaVersion,
      rendererVersion: "renderer-197",
      productionBase: "b".repeat(40),
    },
  };
}

function propsFor(slug: string) {
  return {
    params: Promise.resolve({
      workspaceId: "workspace_page_197",
      revision: "9",
      slug,
    }),
    searchParams: Promise.resolve({
      capability: "cap-197",
      bookmark: "bookmark-197",
    }),
  };
}

describe("page revision preview route", () => {
  it("loads the revision, finds the page, and renders it inside the preview", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const markup = renderToStaticMarkup(
      await SitePagePreviewPage(propsFor("about")),
    );

    expect(markup).toContain(
      'href="/__foundry/preview/workspace_page_197/9' +
        '?capability=cap-197&amp;bookmark=bookmark-197"',
    );
    expect(markup).not.toContain('href="/"');
  });

  it("emits the page's own metadata", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const metadata = await generateMetadata(propsFor("about"));

    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("shows the preview's not-found state for an unknown slug", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    await expect(
      SitePagePreviewPage(propsFor("missing-page")),
    ).rejects.toThrow("not_found");
  });
});

function twoLanguageRevision() {
  return { ...previewRevision(), definition: twoLanguageSite() };
}

const query = "?capability=cap-197&amp;bookmark=bookmark-197";
const previewPath = "/__foundry/preview/workspace_page_197/9";

describe("language home page preview route (#301)", () => {
  it("draws the French home page inside a French wrapper, and keeps the panel outside it", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const markup = renderToStaticMarkup(
      await SitePagePreviewPage(propsFor("fr")),
    );

    expect(markup).toContain(heroTitleFrench);
    expect(markup).toMatch(
      /<aside class="preview-provenance"[\s\S]*<\/aside><div class="lh-preview-language" lang="fr">/,
    );
  });

  it("keeps the language switch and page links inside the preview", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const markup = renderToStaticMarkup(
      await SitePagePreviewPage(propsFor("fr")),
    );

    // The switch opens the English home page of this revision's preview.
    expect(markup).toContain(`href="${previewPath}/en${query}"`);
    // The wordmark goes to the French home page of this preview.
    expect(markup).toContain(`href="${previewPath}/fr${query}"`);
    // The call to action goes to a page not shown in French: the English
    // team page of this preview, marked with its language.
    expect(markup).toContain(`href="${previewPath}/en/team${query}"`);
    expect(markup).not.toMatch(/href="\/(en|fr)\//);
  });

  it("does not find a page slug on a site with language addresses", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    await expect(SitePagePreviewPage(propsFor("about"))).rejects.toThrow(
      "not_found",
    );
  });

  it("emits the head of the French home page, never indexed", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const metadata = await generateMetadata(propsFor("fr"));

    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.openGraph).toMatchObject({ locale: "fr" });
  });
});

describe("one-language page preview route", () => {
  it("draws no language wrapper and keeps today's addresses", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const markup = renderToStaticMarkup(
      await SitePagePreviewPage(propsFor("about")),
    );

    expect(markup).not.toContain("lh-preview-language");
    expect(markup).not.toContain(' lang="');
    expect(markup).toContain(`href="${previewPath}${query}"`);
  });
});

