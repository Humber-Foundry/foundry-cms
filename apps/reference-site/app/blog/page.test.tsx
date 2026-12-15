import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedSite: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound() {
    throw new Error("not_found");
  },
}));
vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: { queries: { getPublishedSite: mocks.getPublishedSite } },
  },
}));

import {
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { siteWithBlog } from "@/src/test-support/two-language-blog";

import BlogPage, { generateMetadata } from "./page";

describe("the /blog route and site languages (#302)", () => {
  it("serves nothing on a prefixed site, where each language has its own blog", async () => {
    mocks.getPublishedSite.mockResolvedValue(siteWithBlog());

    await expect(BlogPage()).rejects.toThrow("not_found");
    await expect(generateMetadata()).rejects.toThrow("not_found");
  });

  it("keeps /blog on a single site with a blog word, byte for byte", async () => {
    mocks.getPublishedSite.mockResolvedValue(referenceSiteDefinition);
    const before = renderToStaticMarkup(await BlogPage());
    const metadataBefore = await generateMetadata();
    const withWord: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { ...referenceSiteDefinition.site.languages, blogWords: { en: "news" } },
      },
    };
    mocks.getPublishedSite.mockResolvedValue(withWord);

    expect(renderToStaticMarkup(await BlogPage())).toBe(before);
    expect(await generateMetadata()).toEqual(metadataBefore);
    expect(before).toContain("<h1>Blog</h1>");
  });
});
