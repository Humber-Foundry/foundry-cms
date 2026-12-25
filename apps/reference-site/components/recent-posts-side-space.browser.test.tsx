import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/public.css";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { SiteRenderer } from "./site-renderer";

/**
 * Issue #272 in a real browser with the public styles: a Recent posts
 * section has the same side space as the sections next to it. Its heading
 * starts at the same left edge as the heading of the next section, on a
 * phone and on a wide screen. The automatic "Latest posts" list on a home
 * page with no such section shares the class and gets the same space.
 */

const sectionId = "section_recent_posts";

/** The installed site with one public post. */
function siteWithPost(): SiteDefinition {
  return {
    ...installedSiteDefinition,
    blog: {
      ...installedSiteDefinition.blog,
      posts: [
        {
          id: createBlogPostId("00000000-0000-4000-8000-000000000601"),
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
          slug: "side-space-post",
          title: "A post for the side space",
          excerpt: "Shown in the list.",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("Body."),
        },
      ],
    },
  };
}

/**
 * The same site with a Recent posts section right after the hero, so the
 * services section comes next. The first check names the fault on a release
 * that has no such section.
 */
function siteWithSection(): SiteDefinition {
  expect(
    installedPageComponentRegistry.allowedComponents,
    "the Recent posts section is registered",
  ).toContain("recentPosts");
  const site = siteWithPost();
  const home = homePage(site);
  const section = installedPageComponentRegistry.createDefault("recentPosts", sectionId);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [candidate.sections[0]!, section, ...candidate.sections.slice(1)] }
        : candidate,
    ),
  };
}

const mounted: Array<Readonly<{ host: HTMLElement; root: ReturnType<typeof createRoot> }>> = [];

function draw(definition: SiteDefinition): void {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(createElement(SiteRenderer, { definition, page: homePage(definition) })));
  mounted.push({ host, root });
}

function leftEdge(id: string): number {
  const heading = document.getElementById(id);
  expect(heading, `the heading #${id}`).not.toBeNull();
  return heading!.getBoundingClientRect().left;
}

afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    flushSync(() => root.unmount());
    host.remove();
  }
});

describe("a Recent posts section has the side space of the sections next to it (#272)", () => {
  for (const [width, height] of [[375, 812], [1440, 900]] as const) {
    it(`at ${width} px`, async () => {
      await page.viewport(width, height);
      draw(siteWithSection());
      expect(leftEdge(`${sectionId}_title`), "the left edge of the Recent posts heading").toBeCloseTo(
        leftEdge("section_services_title"),
        0,
      );
    });

    // The automatic list follows the contact section on a home page with no
    // Recent posts section. It shares the class, so it gets the same space.
    it(`the automatic "Latest posts" list at ${width} px`, async () => {
      await page.viewport(width, height);
      draw(siteWithPost());
      expect(leftEdge("blog_index_title"), "the left edge of the automatic list heading").toBeCloseTo(
        leftEdge("section_contact_title"),
        0,
      );
    });
  }
});
