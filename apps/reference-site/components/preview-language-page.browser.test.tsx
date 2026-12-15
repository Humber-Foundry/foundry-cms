import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { createContentWorkspaceId } from "@humber-foundry/application";

import { installedPageComponentRegistry } from "@/foundry/page-components";
import {
  publicLanguageRoutePage,
  type LanguageAddresses,
} from "@/src/public-language";
import {
  aboutQuoteFrench,
  heroTitleFrench,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";

// The stylesheets a preview page loads, so the boxes below come from the
// real rules. `PreviewLanguagePage` brings `preview-language.css`.
import "../app/globals.css";
import "../app/public.css";

import { PreviewLanguagePage } from "./preview-language-page";
import { SiteRenderer } from "./site-renderer";

const previewPath = "/__foundry/preview/workspace_browser_301/4";
const query = "?capability=cap&bookmark=bookmark";
const addresses: LanguageAddresses = {
  page: (language, slug) =>
    `${previewPath}/${language}${slug === "" ? "" : `/${slug}`}${query}`,
  blog: (site) => ({
    href: `${previewPath}/${site.site.languages.default}${query}#blog_index_title`,
    language: site.site.languages.default,
  }),
  post: (site, _language, postId) => {
    const post = site.blog.posts.find(({ id }) => id === postId);
    return post === undefined
      ? null
      : {
          href: `${previewPath}/blog/${post.slug}${query}`,
          language: site.site.languages.default,
        };
  },
};

const definition = twoLanguageSite();
const revision = {
  workspaceId: createContentWorkspaceId("workspace_browser_301"),
  revision: 4,
  createdAt: "2026-12-14T00:00:00.000Z",
  inputs: {
    contentHash: "a".repeat(64),
    schemaVersion: definition.schemaVersion,
    rendererVersion: "renderer-301",
    productionBase: "b".repeat(40),
  },
};

/** The French page as the preview route finds it (`revisionPreviewLanguagePage`). */
function frenchPage(slug: string) {
  const found = publicLanguageRoutePage(
    definition,
    "fr",
    slug,
    installedPageComponentRegistry,
    addresses,
  );
  if (found === null) throw new Error("fixture_page_not_found");
  return {
    ...found,
    links: {
      accessToken: undefined,
      blogPostHref: (slug: string) => `${previewPath}/blog/${slug}${query}`,
    },
  };
}

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  document.documentElement.lang = "en";
  if (root !== undefined) flushSync(() => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function render(element: ReactElement, documentLanguage = "en") {
  // The preview's root layout gives every preview `<html lang>` in the
  // default language of the published site (ADR-0064).
  document.documentElement.lang = documentLanguage;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root!.render(element));
  return host;
}

describe("a French page in the exact preview (#301)", () => {
  it("is read as French, and its English text as English", () => {
    const host = render(
      createElement(PreviewLanguagePage, { revision, found: frenchPage("") }),
    );

    const title = host.querySelector("#section_hero_title")!;
    expect(title.textContent).toBe(heroTitleFrench);
    expect(title.matches(":lang(fr)")).toBe(true);

    const english = host.querySelector("main span[lang='en']")!;
    expect(english).not.toBeNull();
    expect(english.matches(":lang(en)")).toBe(true);
    expect(english.matches(":lang(fr)")).toBe(false);
  });

  it("keeps the preview panel in the dashboard language", () => {
    const host = render(
      createElement(PreviewLanguagePage, {
        revision,
        found: frenchPage("a-propos"),
      }),
    );

    expect(host.textContent).toContain(aboutQuoteFrench);
    const panel = host.querySelector(".preview-provenance")!;
    expect(panel.matches(":lang(en)")).toBe(true);
    expect(panel.matches(":lang(fr)")).toBe(false);
    expect(panel.closest("[lang='fr']")).toBeNull();
  });

  it("keeps the preview panel in the dashboard language on a French-default site", () => {
    // The published site's default language is French, so the preview's
    // `<html lang>` is `fr`. The panel is dashboard text, in English.
    const host = render(
      createElement(PreviewLanguagePage, { revision, found: frenchPage("") }),
      "fr",
    );

    const panel = host.querySelector(".preview-provenance")!;
    expect(panel.matches(":lang(en)")).toBe(true);
    expect(panel.matches(":lang(fr)")).toBe(false);
    expect(host.querySelector("#section_hero_title")!.matches(":lang(fr)")).toBe(true);
  });

  it("draws the page with the same boxes as without the language element", async () => {
    await page.viewport(1280, 900);
    const found = frenchPage("");
    const parts =
      ".lh-site-header, main, main > section, .lh-site-footer, footer";
    const boxes = (host: HTMLElement) =>
      [...host.querySelectorAll<HTMLElement>(parts)].map((element) => {
        const box = element.getBoundingClientRect();
        return `${element.tagName}#${element.id}:${box.x},${box.y},${box.width},${box.height}`;
      });
    const site = createElement(SiteRenderer, {
      definition: found.definition,
      page: found.page,
      language: found.language,
      publicLanguage: found.publicLanguage,
      mediaDelivery: "authenticated",
      blogPostHref: (slug: string) => `${previewPath}/blog/${slug}${query}`,
    });

    const wrapped = render(
      createElement("div", { className: "lh-preview-language", lang: "fr" }, site),
    );
    const withElement = boxes(wrapped);
    const display = getComputedStyle(wrapped.firstElementChild!).display;
    flushSync(() => root!.unmount());
    document.body.replaceChildren();
    const plain = boxes(render(site));

    expect(withElement.length).toBeGreaterThan(3);
    expect(withElement).toEqual(plain);
    expect(display).toBe("contents");
  });
});
