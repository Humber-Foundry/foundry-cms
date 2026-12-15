import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  published: vi.fn(),
  loadApplication: vi.fn(),
  getPublishedSource: vi.fn(),
  campaignAssets: vi.fn(),
}));
vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: {
      queries: { getPublishedSite: mocks.published },
    },
  },
}));
vi.mock("../../../../src/media-asset-runtime", () => ({
  MediaAssetConfigurationError: class extends Error {},
  loadMediaAssetApplication: mocks.loadApplication,
}));
vi.mock("../../../../src/campaign-runtime", () => ({
  listCampaignReferencedMediaAssetIds: mocks.campaignAssets,
}));

import { GET } from "./route";
import {
  homePage,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";
import { siteWithPages } from "../../../../src/test-support/site-with-pages";

describe("published media delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.campaignAssets.mockResolvedValue(new Set<string>());
    mocks.loadApplication.mockResolvedValue({
      queries: { getPublishedSource: mocks.getPublishedSource },
    });
    mocks.published.mockResolvedValue(siteWithPages({
      pages: [
        {
          slug: "",
          media: [
            {
              occurrenceId: "occurrence_home_hero",
              asset: { assetId: "asset_published" },
            },
          ],
        },
      ],
    }));
    mocks.getPublishedSource.mockResolvedValue({
      body: new Uint8Array([1, 2, 3]),
      contentType: "image/png",
    });
  });

  it("serves an anonymous request only when Git-published content references the asset", async () => {
    const response = await GET(
      new Request("https://foundry.example/api/media/asset_published"),
      { params: Promise.resolve({ assetId: "asset_published" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.getPublishedSource).toHaveBeenCalledWith("asset_published");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it("does not expose an active draft asset absent from the published manifest", async () => {
    const response = await GET(
      new Request("https://foundry.example/api/media/asset_draft"),
      { params: Promise.resolve({ assetId: "asset_draft" }) },
    );

    expect(response.status).toBe(404);
    expect(mocks.loadApplication).not.toHaveBeenCalled();
    expect(mocks.getPublishedSource).not.toHaveBeenCalled();
  });

  it("serves a photo a campaign references, because an email image is public", async () => {
    mocks.campaignAssets.mockResolvedValue(new Set(["asset_campaign"]));

    const response = await GET(
      new Request("https://foundry.example/api/media/asset_campaign"),
      { params: Promise.resolve({ assetId: "asset_campaign" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.getPublishedSource).toHaveBeenCalledWith("asset_campaign");
  });

  it("serves a photo the published page references through an image field", async () => {
    mocks.published.mockResolvedValue(siteWithPages({
      pages: [
        {
          slug: "",
          media: [],
          sections: [
            {
              id: "section_story",
              type: "registered",
              component: "photoBand",
              props: {
                imageSrc: "/api/media/asset_page_photo",
                imageAlt: "Alt",
                caption: "Caption",
              },
            },
          ],
        },
      ],
    }));

    const response = await GET(
      new Request("https://foundry.example/api/media/asset_page_photo"),
      { params: Promise.resolve({ assetId: "asset_page_photo" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.getPublishedSource).toHaveBeenCalledWith("asset_page_photo");
  });

  it("answers 503 with a reason, and logs it, when no language view of the published site can be made", async () => {
    const home = homePage(referenceSiteDefinition);
    // Two list items with one id give one field path twice.
    const twice = siteWithPages({
      pages: [
        {
          ...home,
          sections: home.sections.map((section) =>
            section.type !== "services"
              ? section
              : {
                  ...section,
                  items: [section.items[0]!, { ...section.items[1]!, id: section.items[0]!.id }],
                },
          ),
        },
      ],
    });
    mocks.published.mockResolvedValue({
      ...twice,
      site: {
        ...twice.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await GET(
      new Request("https://foundry.example/api/media/asset_published"),
      { params: Promise.resolve({ assetId: "asset_published" }) },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toStrictEqual({ error: "published_site_invalid" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("field path service_shape."));
    expect(mocks.getPublishedSource).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
