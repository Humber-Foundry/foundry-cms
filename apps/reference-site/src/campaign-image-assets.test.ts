import { describe, expect, it } from "vitest";

import type { CampaignRevision } from "@humber-foundry/application";
import type { RichTextDocument } from "@humber-foundry/site-definition";

import { collectCampaignImageAssetIds } from "./campaign-image-assets";

function body(...sources: ReadonlyArray<string>): RichTextDocument {
  return {
    version: "1.0.0",
    type: "document",
    children: sources.map((src) => ({ type: "image", src, alt: "" })),
  } as unknown as RichTextDocument;
}

const revision = {
  headerImage: {
    url: "https://example.test/api/media/asset_header",
    alt: "Harbour",
  },
  shareImage: null,
  emailContent: body("https://example.test/api/media/asset_body"),
} as unknown as CampaignRevision;

describe("the gallery pictures a campaign revision shows", () => {
  it("finds the header picture and the pictures in the default body", () => {
    const ids = new Set<string>();
    collectCampaignImageAssetIds(revision, ids);
    expect([...ids].sort()).toEqual(["asset_body", "asset_header"]);
  });

  it("finds a picture used only in a translated body, so its email can load it (ADR-0071)", () => {
    const ids = new Set<string>();
    collectCampaignImageAssetIds(
      {
        ...revision,
        translations: {
          fr: {
            emailContent: {
              value: body("https://example.test/api/media/asset_french_body"),
              basis: revision.emailContent,
            },
          },
          de: { subject: { value: "Hafen", basis: "Harbour" } },
        },
      } as CampaignRevision,
      ids,
    );
    expect([...ids].sort()).toEqual([
      "asset_body",
      "asset_french_body",
      "asset_header",
    ]);
  });
});
