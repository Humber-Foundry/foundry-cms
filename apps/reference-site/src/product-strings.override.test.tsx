import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { referenceSiteDefinition } from "@humber-foundry/site-definition";

vi.mock("server-only", () => ({}));

// An installation that changes one product string, in its own
// `foundry/product-strings.ts`.
vi.mock("../foundry/product-strings", () => ({
  productStringOverrides: {
    en: { siteShell: { blogLink: "Journal" } },
  },
}));

import { BlogFooter, SiteHeader } from "../foundry/site-shell";
import { shippedProductStrings } from "./product-strings";

describe("an installation override of one product string", () => {
  it("is used in place of the product string", () => {
    const header = renderToStaticMarkup(
      <SiteHeader definition={referenceSiteDefinition} />,
    );
    expect(header).toContain('<a href="/blog">Journal</a>');
    expect(header).not.toContain('<a href="/blog">Blog</a>');
  });

  it("leaves every other string as the product ships it", () => {
    const header = renderToStaticMarkup(
      <SiteHeader definition={referenceSiteDefinition} />,
    );
    const footer = renderToStaticMarkup(
      <BlogFooter definition={referenceSiteDefinition} />,
    );
    expect(header).toContain(shippedProductStrings.en.siteShell.skipToContent);
    expect(footer).toContain(shippedProductStrings.en.siteShell.backToSite);
  });
});
