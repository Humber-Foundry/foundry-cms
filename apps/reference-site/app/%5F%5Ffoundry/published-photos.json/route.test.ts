import { describe, expect, it } from "vitest";

import { siteDefinitionMediaAssetIds } from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "@/foundry/site-definition";

import { dynamic, GET } from "./route";

describe("/__foundry/published-photos.json", () => {
  it("is prerendered at build time", () => {
    expect(dynamic).toBe("force-static");
  });

  it("returns only the sorted published photo ids of the installed site", async () => {
    const response = GET();

    expect(response.headers.get("content-type")).toMatch(/^application\/json/u);
    const body: unknown = await response.json();
    expect(body).toStrictEqual(
      [...siteDefinitionMediaAssetIds(installedSiteDefinition)].sort(),
    );
  });
});
