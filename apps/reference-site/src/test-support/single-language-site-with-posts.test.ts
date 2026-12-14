import { describe, expect, it } from "vitest";

import { isSiteDefinition, type SiteDefinition } from "@humber-foundry/site-definition";

import fixture from "./single-language-site-with-posts.json";

/**
 * `single-language-site-with-posts.json` is the published site that the
 * one-language HTML comparison in ADR-0061 builds on `main` and on a branch.
 * It must stay a valid one-language site with a page below the home page and
 * public posts with each kind of card image, so the comparison covers them.
 * Its page text is a fixed copy of the reference content. It does not follow
 * later changes to the reference definition, and it does not need to.
 */
describe("the one-language comparison fixture", () => {
  it("is a valid site with one language, a second page and public posts", () => {
    expect(isSiteDefinition(fixture)).toBe(true);
    const site = fixture as unknown as SiteDefinition;
    expect(site.site.languages).toEqual({ default: "en", available: ["en"], addressMode: "single" });
    expect(site.pages.map((page) => page.slug)).toEqual(["", "about"]);
    expect(
      site.blog.posts.map((post) => ({
        visibility: post.targetVisibility,
        shareImage: post.seo.shareImage !== null,
        mainImage: post.mainImage !== null,
      })),
    ).toEqual([
      { visibility: "public", shareImage: true, mainImage: false },
      { visibility: "public", shareImage: false, mainImage: true },
    ]);
  });
});
