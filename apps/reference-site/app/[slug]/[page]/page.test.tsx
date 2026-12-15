import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { LanguageBlogIndex } from "@/components/blog-index";
import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import {
  aboutPageId,
  aboutQuoteFrench,
  siteNameFrench,
  teamPageId,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";
import { siteWithBlog } from "@/src/test-support/two-language-blog";
import LanguagePageRoute, {
  dynamicParams,
  generateMetadata,
  generateStaticParams,
} from "./page";

type RendererProps = {
  page: { id: string; sections: ReadonlyArray<{ quote?: string }> };
  language: string;
  publicLanguage?: { language: string };
};

async function routeChildren(slug: string, page: string): Promise<ReactElement[]> {
  const element = await LanguagePageRoute({
    params: Promise.resolve({ slug, page }),
  });
  const children = (element.props as { children: unknown }).children;
  return [children].flat().filter(isValidElement) as ReactElement[];
}

async function route(slug: string, page: string): Promise<ReactElement<RendererProps>> {
  const renderer = (await routeChildren(slug, page)).find(
    (child) => child.type === SiteRenderer,
  );
  if (renderer === undefined) throw new Error("no_site_renderer");
  return renderer as ReactElement<RendererProps>;
}

describe("the page at /<lang>/<slug>", () => {
  beforeEach(() => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
  });

  it("lists each language and each page shown in it, at its web address in that language", async () => {
    // Next.js passes the params of the `[slug]` layout here, not those of
    // `app/[slug]/page.tsx`. That layout lists none, so this route must list
    // the language segment itself.
    // The blog word of each language comes after its pages (#302).
    expect(await generateStaticParams()).toEqual([
      { slug: "en", page: "about" },
      { slug: "en", page: "team" },
      { slug: "en", page: "blog" },
      { slug: "fr", page: "a-propos" },
      { slug: "fr", page: "blog" },
    ]);
  });

  it("serves no address it did not list, so every page is a static file", () => {
    expect(dynamicParams).toBe(false);
  });

  it("draws the page from the language view of the address language", async () => {
    const element = await route("fr", "a-propos");
    expect(element.props.page.id).toBe(aboutPageId);
    expect(element.props.page.sections[0]?.quote).toBe(aboutQuoteFrench);
    expect(element.props.language).toBe("fr");
    expect(element.props.publicLanguage?.language).toBe("fr");
  });

  it("does not serve a page that is not shown in the address language", async () => {
    await expect(route("fr", "team")).rejects.toThrow("not_found");
    expect((await route("en", "team")).props.page.id).toBe(teamPageId);
  });

  it("does not serve a page at its web address in another language", async () => {
    await expect(route("fr", "about")).rejects.toThrow("not_found");
  });

  it("sends one page-view beacon", async () => {
    const children = await routeChildren("en", "about");
    expect(children.filter((child) => child.type === PageViewBeacon)).toHaveLength(1);
  });

  it("serves nothing on a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(referenceSiteDefinition);
    expect(await generateStaticParams()).toEqual([]);
    await expect(route("en", "about")).rejects.toThrow("not_found");
  });

  it("gives /fr/a-propos the head of the page in French, with no English text", async () => {
    const origin = referenceSiteDefinition.site.canonicalOrigin;
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "fr", page: "a-propos" }),
    });

    expect(metadata.title).toBe(siteNameFrench);
    expect(metadata.description).toBeNull();
    expect(metadata.alternates).toEqual({
      canonical: `${origin}/fr/a-propos`,
      languages: {
        en: `${origin}/en/about`,
        fr: `${origin}/fr/a-propos`,
        "x-default": `${origin}/`,
      },
    });
  });
});

describe("the blog index at /<lang>/<blog word> (#302)", () => {
  beforeEach(() => {
    mocks.getPublishedSite.mockResolvedValue(siteWithBlog());
  });

  async function blogIndex(slug: string, page: string) {
    const index = (await routeChildren(slug, page)).find(
      (child) => child.type === LanguageBlogIndex,
    );
    if (index === undefined) throw new Error("no_blog_index");
    return index as ReactElement<{ language: string; definition: SiteDefinition }>;
  }

  it("lists the blog of each language after its pages, at its blog word", async () => {
    expect(await generateStaticParams()).toEqual([
      { slug: "en", page: "about" },
      { slug: "en", page: "team" },
      { slug: "en", page: "blog" },
      { slug: "fr", page: "a-propos" },
      { slug: "fr", page: "blogue" },
    ]);
  });

  it("draws the blog of the address language at its blog word only", async () => {
    expect((await blogIndex("fr", "blogue")).props.language).toBe("fr");
    expect((await blogIndex("en", "blog")).props.language).toBe("en");
    await expect(routeChildren("fr", "blog")).rejects.toThrow("not_found");
    await expect(routeChildren("en", "blogue")).rejects.toThrow("not_found");
  });

  it("draws the blog from the language view, so it lists only the posts shown in it", async () => {
    const { definition } = (await blogIndex("fr", "blogue")).props;
    expect(definition.blog.posts.map(({ slug }) => slug)).toEqual([
      "portes-ouvertes",
      "untranslated",
    ]);
  });

  it("sends one page-view beacon", async () => {
    const children = await routeChildren("fr", "blogue");
    expect(children.filter((child) => child.type === PageViewBeacon)).toHaveLength(1);
  });

  it("gives /fr/blogue a French head that links the blog in each language", async () => {
    const origin = referenceSiteDefinition.site.canonicalOrigin;
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "fr", page: "blogue" }),
    });

    expect(metadata.title).toBe(`Blogue — ${siteNameFrench}`);
    expect(metadata.alternates).toEqual({
      canonical: `${origin}/fr/blogue`,
      languages: {
        en: `${origin}/en/blog`,
        fr: `${origin}/fr/blogue`,
        "x-default": `${origin}/`,
      },
    });
    expect(metadata.openGraph).toMatchObject({ type: "website", locale: "fr", alternateLocale: ["en"] });
  });
});
