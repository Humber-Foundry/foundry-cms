import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPublishedSite: vi.fn() }));

vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: { queries: { getPublishedSite: mocks.getPublishedSite } },
  },
}));

import { referenceSiteDefinition } from "@humber-foundry/site-definition";
import { LanguageChooser } from "@/components/language-chooser";
import { SiteRenderer } from "@/components/site-renderer";
import { twoLanguageSite } from "@/src/test-support/two-language-site";
import PublicHomePage, { generateMetadata } from "./page";

async function children(): Promise<ReactElement[]> {
  const element = await PublicHomePage();
  return [(element.props as { children: unknown }).children]
    .flat()
    .filter(isValidElement) as ReactElement[];
}

describe("the page at /", () => {
  it("is the home page of a single-language site", async () => {
    mocks.getPublishedSite.mockResolvedValue(referenceSiteDefinition);
    const types = (await children()).map(({ type }) => type);
    expect(types).toContain(SiteRenderer);
    expect(types).not.toContain(LanguageChooser);
  });

  it("is the language chooser of a prefixed site", async () => {
    mocks.getPublishedSite.mockResolvedValue(twoLanguageSite());
    const types = (await children()).map(({ type }) => type);
    expect(types).toContain(LanguageChooser);
    expect(types).not.toContain(SiteRenderer);
    expect(await generateMetadata()).toEqual({
      title: referenceSiteDefinition.site.name,
      description: referenceSiteDefinition.site.description,
    });
  });
});
