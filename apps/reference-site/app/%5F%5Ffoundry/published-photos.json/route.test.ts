import { describe, expect, it, vi } from "vitest";

const installed = vi.hoisted(() => ({ definition: undefined as unknown }));
vi.mock("@/foundry/site-definition", () => ({
  get installedSiteDefinition() {
    return installed.definition;
  },
}));

import {
  homePage,
  referenceSiteDefinition,
  RICH_TEXT_VERSION,
  setTranslation,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { dynamic, GET } from "./route";

const photo = (src: string) => ({
  version: RICH_TEXT_VERSION,
  type: "document" as const,
  children: [{ type: "image" as const, src, alt: "Photo" }],
});

/**
 * An English and French site. Its call to action shows a photo in English
 * and a translated photo in French. A story section, hidden in both
 * languages, holds a photo that no language shows.
 */
function publishedSite(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  const contact = home.sections.find(({ id }) => id === "section_contact")!;
  const site = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: [
      {
        ...home,
        sections: [
          ...home.sections.filter(({ id }) => id !== "section_contact"),
          { ...contact, body: photo("/api/media/asset_en") },
          {
            id: "section_hidden",
            type: "registered",
            component: "imageCopyStory",
            hiddenIn: ["en", "fr"],
            props: {
              eyebrow: "Eyebrow",
              title: "Title",
              body: "Body",
              imageSrc: "/api/media/asset_hidden",
              imageAlt: "Alt",
              imagePosition: "start",
            },
          },
        ],
      },
    ],
  } as unknown as SiteDefinition;
  return setTranslation(site, "fr", "section_contact.body", photo("/api/media/asset_fr"));
}

describe("/__foundry/published-photos.json", () => {
  it("is prerendered at build time", () => {
    expect(dynamic).toBe("force-static");
  });

  it("returns the sorted ids of the photos some language shows, and nothing else", async () => {
    installed.definition = publishedSite();

    const response = GET();

    expect(response.headers.get("content-type")).toMatch(/^application\/json/u);
    expect(await response.json()).toStrictEqual(["asset_en", "asset_fr"]);
  });

  it("stops the build with the field path when a language view cannot be made", () => {
    const site = publishedSite();
    const home = site.pages[0]!;
    // Two list items with one id give one field path twice.
    installed.definition = {
      ...site,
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
    };

    expect(() => GET()).toThrow(/field path service_shape\.[a-z]+ twice/u);
  });
});
