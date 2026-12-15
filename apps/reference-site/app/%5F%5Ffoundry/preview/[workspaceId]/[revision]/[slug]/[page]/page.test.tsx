import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createContentWorkspaceId } from "@humber-foundry/application";

import {
  aboutQuoteFrench,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";
import { twoPageSiteDefinition } from "@/src/test-support/two-page-site-definition";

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

import LanguagePagePreview, { generateMetadata } from "./page";

function previewRevision(definition = twoLanguageSite()) {
  return {
    workspaceId: createContentWorkspaceId("workspace_page_301"),
    revision: 4,
    createdAt: "2026-12-14T00:00:00.000Z",
    definition,
    inputs: {
      contentHash: "a".repeat(64),
      schemaVersion: definition.schemaVersion,
      rendererVersion: "renderer-301",
      productionBase: "b".repeat(40),
    },
  };
}

function propsFor(slug: string, page: string) {
  return {
    params: Promise.resolve({
      workspaceId: "workspace_page_301",
      revision: "4",
      slug,
      page,
    }),
    searchParams: Promise.resolve({
      capability: "cap-301",
      bookmark: "bookmark-301",
    }),
  };
}

const query = "?capability=cap-301&amp;bookmark=bookmark-301";
const previewPath = "/__foundry/preview/workspace_page_301/4";

describe("language page preview route (#301)", () => {
  it("draws the French page at its French web address inside a French wrapper", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const markup = renderToStaticMarkup(
      await LanguagePagePreview(propsFor("fr", "a-propos")),
    );

    expect(markup).toContain(aboutQuoteFrench);
    expect(markup).toContain('<div class="lh-preview-language" lang="fr">');
    // The language switch opens the English about page of this preview.
    expect(markup).toContain(`href="${previewPath}/en/about${query}"`);
    // The home link stays in French, inside the preview.
    expect(markup).toContain(`href="${previewPath}/fr${query}"`);
  });

  it("draws the English page at its English web address", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const markup = renderToStaticMarkup(
      await LanguagePagePreview(propsFor("en", "about")),
    );

    expect(markup).toContain('<div class="lh-preview-language" lang="en">');
    expect(markup).toContain(`href="${previewPath}/fr/a-propos${query}"`);
  });

  it("does not find a page that is not shown in the language", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    await expect(
      LanguagePagePreview(propsFor("fr", "team")),
    ).rejects.toThrow("not_found");
  });

  it("does not find a page by its web address in another language", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    await expect(
      LanguagePagePreview(propsFor("fr", "about")),
    ).rejects.toThrow("not_found");
  });

  it("does not find a language address on a one-language site", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(
      previewRevision(twoPageSiteDefinition),
    );

    await expect(
      LanguagePagePreview(propsFor("en", "about")),
    ).rejects.toThrow("not_found");
  });

  it("emits the head of the French page, never indexed", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const metadata = await generateMetadata(propsFor("fr", "a-propos"));

    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.openGraph).toMatchObject({ locale: "fr" });
  });
});
