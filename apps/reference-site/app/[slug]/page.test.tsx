import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedSite: vi.fn(),
  languages: {
    default: "en",
    available: ["en"] as readonly string[],
    addressMode: "single" as "single" | "prefixed",
  },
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

vi.mock("@/src/site-languages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/site-languages")>()),
  siteLanguages: () => mocks.languages,
}));

import {
  homePage,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";
import { SiteRenderer } from "@/components/site-renderer";
import { PageViewBeacon } from "@/components/page-view-beacon";
import { PhotoFallback } from "@/components/photo-fallback";
import {
  heroTitleFrench,
  siteNameFrench,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";
import SitePageRoute, { generateMetadata, generateStaticParams } from "./page";

const twoPageSite = {
  ...referenceSiteDefinition,
  pages: [
    homePage(referenceSiteDefinition),
    { ...homePage(referenceSiteDefinition), id: "page_about", slug: "about" },
  ],
};

const prefixed = {
  default: "en",
  available: ["en", "fr"] as readonly string[],
  addressMode: "prefixed" as const,
};

type RouteChild = ReactElement<unknown>;

/** The route's children: the page renderer and the page-view beacon. */
async function routeChildren(slug: string): Promise<RouteChild[]> {
  const element = await SitePageRoute({ params: Promise.resolve({ slug }) });
  const children = (element.props as { children: unknown }).children;
  return [children].flat().filter(isValidElement) as RouteChild[];
}

/** The page renderer the route draws for one slug. */
async function route(
  slug: string,
): Promise<ReactElement<{ page: { id: string }; language?: string }>> {
  const renderer = (await routeChildren(slug)).find(
    (child) => child.type === SiteRenderer,
  );
  if (renderer === undefined) throw new Error("no_site_renderer");
  return renderer as ReactElement<{ page: { id: string }; language?: string }>;
}

describe("public page build", () => {
  beforeEach(() => {
    mocks.languages = { default: "en", available: ["en"], addressMode: "single" };
  });

  it("lists every page below home for prerendering", async () => {
    mocks.getPublishedSite.mockResolvedValue({
      ...referenceSiteDefinition,
      pages: [
        homePage(referenceSiteDefinition),
        { ...homePage(referenceSiteDefinition), id: "page_about", slug: "about" },
        { ...homePage(referenceSiteDefinition), id: "page_contact", slug: "contact" },
      ],
    });

    expect(await generateStaticParams()).toEqual([
      { slug: "about" },
      { slug: "contact" },
    ]);
  });

  it("lists one home page per language, and no other page, on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;

    expect(await generateStaticParams()).toEqual([{ slug: "en" }, { slug: "fr" }]);
  });

  it("serves the home page at /<lang> on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;

    const element = await route("fr");
    expect(element.props.page.id).toBe(homePage(referenceSiteDefinition).id);
  });

  it("gives /<lang>/ the head of the home page in that language", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;
    const origin = referenceSiteDefinition.site.canonicalOrigin;

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: "fr" }) });
    expect(metadata.title).toBe(siteNameFrench);
    expect(metadata.description).toBeNull();
    expect(metadata.alternates?.canonical).toBe(`${origin}/fr/`);
    expect(metadata.openGraph).toMatchObject({ locale: "fr", alternateLocale: ["en"] });
  });

  it("draws the product strings in the language of the address on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;

    expect((await route("fr")).props.language).toBe("fr");
    expect((await route("en")).props.language).toBe("en");
  });

  it("draws a language home page from the language view, with its language links", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;

    const element = (await route("fr")) as unknown as ReactElement<{
      definition: { pages: ReadonlyArray<{ sections: ReadonlyArray<{ id: string; title?: string }> }> };
      publicLanguage?: { language: string; homeHref: string };
    }>;
    const hero = element.props.definition.pages[0]!.sections.find(
      ({ id }) => id === "section_hero",
    );
    expect(hero?.title).toBe(heroTitleFrench);
    expect(element.props.publicLanguage?.language).toBe("fr");
    expect(element.props.publicLanguage?.homeHref).toBe("/fr/");
  });

  it("gives a page of a single-language site no language links", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    const element = (await route("about")) as unknown as ReactElement<{
      publicLanguage?: unknown;
    }>;
    expect(element.props.publicLanguage).toBeUndefined();
  });

  it("draws the product strings in the default language on a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    expect((await route("about")).props.language).toBe("en");
  });

  it("serves no page without a language on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    mocks.languages = prefixed;

    await expect(route("about")).rejects.toThrow("not_found");
  });

  it("reads no language from the address on a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    expect((await route("about")).props.page.id).toBe("page_about");
    await expect(route("fr")).rejects.toThrow("not_found");
  });

  it("sends one page-view beacon from a public page", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    const children = await routeChildren("about");

    const beacons = children.filter((child) => child.type === PageViewBeacon);
    expect(beacons).toHaveLength(1);
  });

  it("writes the photo fallback once, before the page content", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    const children = await routeChildren("about");

    expect(children[0]?.type).toBe(PhotoFallback);
    expect(children.filter((child) => child.type === PhotoFallback)).toHaveLength(1);
  });
});
