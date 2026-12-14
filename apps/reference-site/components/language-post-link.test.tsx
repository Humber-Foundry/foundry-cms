import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedSite: vi.fn(),
}));

vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: { queries: { getPublishedSite: mocks.getPublishedSite } },
  },
}));

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { generateStaticParams as blogPostParams } from "@/app/blog/[slug]/page";
import { installedPageComponentRegistry } from "@/foundry/page-components";
import { publicLanguageContext, publicLanguagePage } from "@/src/public-language";
import { twoLanguageSite } from "@/src/test-support/two-language-site";

import { SiteRenderer } from "./site-renderer";

const post: BlogPost = {
  id: createBlogPostId("00000000-0000-4000-8000-000000000296"),
  revision: 1,
  collectionState: "active",
  targetVisibility: "public",
  slug: "hello",
  title: "Hello",
  excerpt: "A first post.",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  mainImage: null,
  body: createRichTextDocumentFromPlainText("Body."),
};

/**
 * The two-language site with one post. Its English slug is `hello` and its
 * French slug is `bonjour`. The blog has no language addresses until #302,
 * so only `/blog/hello` is served.
 */
function siteWithTranslatedSlug(): SiteDefinition {
  const base = twoLanguageSite();
  let site: SiteDefinition = { ...base, blog: { ...base.blog, posts: [post] } };
  site = setTranslation(site, "fr", `${post.id}.title`, "Bonjour");
  site = setTranslation(site, "fr", `${post.id}.slug`, "bonjour");
  return site;
}

function frenchHomePage(definition: SiteDefinition): string {
  const found = publicLanguagePage(definition, "fr", "", installedPageComponentRegistry);
  if (found === null) throw new Error("page_not_found");
  return renderToStaticMarkup(
    <SiteRenderer
      definition={found.definition}
      page={found.page}
      language="fr"
      publicLanguage={publicLanguageContext(
        definition,
        "fr",
        found.page.id,
        installedPageComponentRegistry,
      )}
    />,
  );
}

describe("a post link on a French page, for a post with a French slug", () => {
  it("goes to the post's served default-language address, marked with hreflang", async () => {
    const site = siteWithTranslatedSlug();
    const html = frenchHomePage(site);

    expect(html).toContain(
      '<a href="/blog/hello" hrefLang="en">Bonjour (<span lang="en">English</span>)</a>',
    );
    expect(html).not.toContain("/blog/bonjour");

    mocks.getPublishedSite.mockResolvedValue(site);
    expect(await blogPostParams()).toEqual([{ slug: "hello" }]);
  });
});
