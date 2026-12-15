import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createContentWorkspaceId } from "@humber-foundry/application";
import { type SiteHref } from "@humber-foundry/site-definition";

import { twoPageSiteDefinition } from "@/src/test-support/two-page-site-definition";

const mocks = vi.hoisted(() => ({
  loadRevisionPreview: vi.fn(),
}));

// `revision-preview-page.ts` is server-only and calls React's `cache`. This
// test never runs its real `loadRevisionPreview`, but importing the actual
// module (to keep `buildRevisionPreviewLinks` real) still evaluates those
// top-level imports, exactly as `revision-preview-page.test.ts` mocks them.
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

vi.mock("@/src/revision-preview-page", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/src/revision-preview-page")>();
  return { ...actual, loadRevisionPreview: mocks.loadRevisionPreview };
});

import { twoLanguageSite } from "@/src/test-support/two-language-site";

import RevisionPreviewPage, { generateMetadata } from "./page";

/**
 * A revision whose home page links to the second page through a navigation
 * item. Proves the home preview route's own `pageHref` (from
 * `buildRevisionPreviewLinks`, kept real above) sends that link to the other
 * page's preview address, not its live public path.
 */
function previewRevision() {
  const definition = {
    ...twoPageSiteDefinition,
    site: {
      ...twoPageSiteDefinition.site,
      navigation: [
        ...twoPageSiteDefinition.site.navigation,
        {
          id: "nav_about",
          label: "About",
          href: "page:page_about" as SiteHref,
        },
      ],
    },
  };
  return {
    workspaceId: createContentWorkspaceId("workspace_home_197"),
    revision: 7,
    createdAt: "2026-09-19T00:00:00.000Z",
    definition,
    inputs: {
      contentHash: "a".repeat(64),
      schemaVersion: definition.schemaVersion,
      rendererVersion: "renderer-197",
      productionBase: "b".repeat(40),
    },
  };
}

const props = {
  params: Promise.resolve({
    workspaceId: "workspace_home_197",
    revision: "7",
  }),
  searchParams: Promise.resolve({
    capability: "cap-197",
    bookmark: "bookmark-197",
  }),
};

describe("home revision preview route", () => {
  it("keeps a page: link inside this revision's preview", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const markup = renderToStaticMarkup(await RevisionPreviewPage(props));

    expect(markup).toContain(
      'href="/__foundry/preview/workspace_home_197/7/about' +
        '?capability=cap-197&amp;bookmark=bookmark-197"',
    );
    expect(markup).not.toContain('href="/about"');
    expect(markup).not.toContain("lh-preview-language");
    expect(markup).not.toMatch(/<aside[^>]* lang=/u);
  });

  it("emits the home page's own metadata", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(previewRevision());

    const metadata = await generateMetadata(props);

    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});

describe("home revision preview route on a site with language addresses (#301)", () => {
  function twoLanguageRevision() {
    return { ...previewRevision(), definition: twoLanguageSite() };
  }

  it("draws the language chooser, with each language linked inside the preview", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const markup = renderToStaticMarkup(await RevisionPreviewPage(props));

    const query = "?capability=cap-197&amp;bookmark=bookmark-197";
    expect(markup).toContain("lh-language-chooser");
    expect(markup).toContain(`href="/__foundry/preview/workspace_home_197/7/en${query}"`);
    expect(markup).toContain(`href="/__foundry/preview/workspace_home_197/7/fr${query}"`);
    expect(markup).not.toContain('href="/fr/"');
  });

  it("keeps the panel in the dashboard language on a French-default site", async () => {
    const definition = twoLanguageSite();
    mocks.loadRevisionPreview.mockResolvedValue({
      ...previewRevision(),
      definition: {
        ...definition,
        site: {
          ...definition.site,
          languages: { ...definition.site.languages, default: "fr" },
        },
      },
    });

    const markup = renderToStaticMarkup(await RevisionPreviewPage(props));

    expect(markup).toMatch(/<aside class="preview-provenance"[^>]* lang="en">/u);
    expect(markup).toMatch(
      /<\/aside><div class="lh-preview-language" lang="fr">[\s\S]*lh-language-chooser/u,
    );
  });

  it("keeps the panel in the dashboard language on an English-default site", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const markup = renderToStaticMarkup(await RevisionPreviewPage(props));

    expect(markup).toMatch(/<aside class="preview-provenance"[^>]* lang="en">/u);
    expect(markup).toContain('<div class="lh-preview-language" lang="en">');
  });

  it("emits the chooser's head, never indexed", async () => {
    mocks.loadRevisionPreview.mockResolvedValue(twoLanguageRevision());

    const metadata = await generateMetadata(props);

    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});

