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
import SitePageRoute, { generateStaticParams } from "./page";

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

function route(slug: string) {
  return SitePageRoute({ params: Promise.resolve({ slug }) });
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
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);
    mocks.languages = prefixed;

    expect(await generateStaticParams()).toEqual([{ slug: "en" }, { slug: "fr" }]);
  });

  it("serves the home page at /<lang> on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);
    mocks.languages = prefixed;

    const element = await route("fr");
    expect(element.props.page.id).toBe(homePage(referenceSiteDefinition).id);
  });

  it("serves no page without a language on a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);
    mocks.languages = prefixed;

    await expect(route("about")).rejects.toThrow("not_found");
  });

  it("reads no language from the address on a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoPageSite);

    expect((await route("about")).props.page.id).toBe("page_about");
    await expect(route("fr")).rejects.toThrow("not_found");
  });
});
