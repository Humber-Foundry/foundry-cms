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
  type BlogPost,
} from "@humber-foundry/site-definition";
import { BlogPostRenderer } from "@/components/blog-post-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import {
  siteWithBlog,
  translatedId,
} from "@/src/test-support/two-language-blog";
import { siteNameFrench } from "@/src/test-support/two-language-site";

import LanguageBlogPostRoute, {
  dynamicParams,
  generateMetadata,
  generateStaticParams,
} from "./page";

type RendererProps = {
  post: BlogPost;
  language: string;
  publicLanguage?: { language: string };
};

async function routeChildren(slug: string, page: string, post: string): Promise<ReactElement[]> {
  const element = await LanguageBlogPostRoute({
    params: Promise.resolve({ slug, page, post }),
  });
  const children = (element.props as { children: unknown }).children;
  return [children].flat().filter(isValidElement) as ReactElement[];
}

async function route(slug: string, page: string, post: string) {
  const renderer = (await routeChildren(slug, page, post)).find(
    (child) => child.type === BlogPostRenderer,
  );
  if (renderer === undefined) throw new Error("no_blog_post_renderer");
  return renderer as ReactElement<RendererProps>;
}

describe("the blog post at /<lang>/<blog word>/<slug> (#302)", () => {
  beforeEach(() => {
    mocks.getPublishedSite.mockResolvedValue(siteWithBlog());
  });

  it("lists each public post shown in each language, at its web address in that language", async () => {
    expect(await generateStaticParams({ params: {} })).toEqual([
      { slug: "en", page: "blog", post: "open-day" },
      { slug: "en", page: "blog", post: "english-only" },
      { slug: "en", page: "blog", post: "untranslated" },
      { slug: "fr", page: "blogue", post: "portes-ouvertes" },
      { slug: "fr", page: "blogue", post: "untranslated" },
    ]);
  });

  it("lists only the posts of the parent address, when Next.js gives one", async () => {
    expect(await generateStaticParams({ params: { slug: "fr", page: "blogue" } })).toEqual([
      { slug: "fr", page: "blogue", post: "portes-ouvertes" },
      { slug: "fr", page: "blogue", post: "untranslated" },
    ]);
    expect(await generateStaticParams({ params: { slug: "fr", page: "a-propos" } })).toEqual([]);
  });

  it("serves no address it did not list, so every post is a static file", () => {
    expect(dynamicParams).toBe(false);
  });

  it("draws the stored post in the address language", async () => {
    const element = await route("fr", "blogue", "portes-ouvertes");
    expect(element.props.post.id).toBe(translatedId);
    expect(element.props.post.slug).toBe("open-day");
    expect(element.props.language).toBe("fr");
    expect(element.props.publicLanguage?.language).toBe("fr");
  });

  it("does not serve a post at another language's blog word or web address", async () => {
    await expect(route("fr", "blog", "portes-ouvertes")).rejects.toThrow("not_found");
    await expect(route("fr", "blogue", "open-day")).rejects.toThrow("not_found");
    await expect(route("en", "blog", "portes-ouvertes")).rejects.toThrow("not_found");
  });

  it("does not serve a post that is not shown in the address language", async () => {
    await expect(route("fr", "blogue", "english-only")).rejects.toThrow("not_found");
    expect((await route("en", "blog", "english-only")).props.language).toBe("en");
  });

  it("sends one page-view beacon", async () => {
    const children = await routeChildren("fr", "blogue", "portes-ouvertes");
    expect(children.filter((child) => child.type === PageViewBeacon)).toHaveLength(1);
  });

  it("serves nothing on a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(referenceSiteDefinition);
    expect(await generateStaticParams({ params: {} })).toEqual([]);
    await expect(route("en", "blog", "anything")).rejects.toThrow("not_found");
  });

  it("gives the French post a French article head that links the post in each language", async () => {
    const origin = referenceSiteDefinition.site.canonicalOrigin;
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "fr", page: "blogue", post: "portes-ouvertes" }),
    });

    expect(metadata.title).toBe(`Journée portes ouvertes — ${siteNameFrench}`);
    expect(metadata.description).toBe("Ce qui vous attend.");
    expect(metadata.alternates).toEqual({
      canonical: `${origin}/fr/blogue/portes-ouvertes`,
      languages: {
        en: `${origin}/en/blog/open-day`,
        fr: `${origin}/fr/blogue/portes-ouvertes`,
        "x-default": `${origin}/`,
      },
    });
    expect(metadata.openGraph).toMatchObject({
      type: "article",
      locale: "fr",
      alternateLocale: ["en"],
      images: [{ url: `${origin}/foundry-workshop.svg`, alt: "Un établi" }],
    });
  });

  it("links an English-only post in English only", async () => {
    const origin = referenceSiteDefinition.site.canonicalOrigin;
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "en", page: "blog", post: "english-only" }),
    });
    expect(metadata.alternates?.languages).toEqual({
      en: `${origin}/en/blog/english-only`,
      "x-default": `${origin}/`,
    });
    expect(metadata.openGraph).not.toHaveProperty("alternateLocale");
  });
});
