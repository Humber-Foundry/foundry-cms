import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedSite: vi.fn(),
  languages: {
    default: "en",
    available: ["en"] as readonly string[],
    addressMode: "single" as "single" | "prefixed",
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

import { referenceSiteDefinition } from "@humber-foundry/site-definition";
import SegmentLayout from "./layout";

async function documentFor(slug: string) {
  mocks.getPublishedSite.mockResolvedValue(referenceSiteDefinition);
  const element = await SegmentLayout({
    children: <main>page</main>,
    params: Promise.resolve({ slug }),
  });
  return renderToStaticMarkup(element);
}

describe("the root layout of a one-segment address", () => {
  it("gives a page of a single-language site the default language", async () => {
    mocks.languages = { default: "en", available: ["en"], addressMode: "single" };
    expect(await documentFor("about")).toBe(
      '<html lang="en"><head></head><body><main>page</main></body></html>',
    );
  });

  it("gives /<lang>/ of a prefixed site the language of its address", async () => {
    mocks.languages = {
      default: "en",
      available: ["en", "fr"],
      addressMode: "prefixed",
    };
    expect(await documentFor("fr")).toContain('<html lang="fr">');
    expect(await documentFor("en")).toContain('<html lang="en">');
  });
});
