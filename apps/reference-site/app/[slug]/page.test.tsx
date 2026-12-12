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
  homePage,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";
import { generateStaticParams } from "./page";

describe("public page build", () => {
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
});
