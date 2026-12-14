import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  homePage,
  languageSeoView,
  referenceSiteDefinition,
  resolveBlogPostSeo,
  resolvePageSeo,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "./index";

/**
 * The SEO fallback inside a language (spec #291 section 5.2, decision 16).
 * A French meta tag never shows English text. Each test reads the metadata
 * of the French language SEO view.
 */
const siteId = referenceSiteDefinition.site.id;
const postId = createBlogPostId("22222222-2222-4222-8222-222222222222");

function post(): BlogPost {
  return {
    id: postId,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: "harbour-notes",
    title: "Harbour notes",
    excerpt: "Three things we learned.",
    seo: {
      title: "",
      description: "",
      keywords: ["harbour"],
      shareImage: { url: "/api/media/asset_post", alt: "A harbour at dawn" },
    },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("Body copy."),
  };
}

/** English and French, with an about page that has no French text. */
function site(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      canonicalOrigin: "https://example.com",
      description: "A useful site.",
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: [
      {
        ...home,
        seo: { ...home.seo, keywords: ["useful"] },
      },
      {
        id: "page_about",
        slug: "about",
        title: "About",
        seo: {
          title: "",
          description: "",
          keywords: ["about"],
          shareImage: { url: "/api/media/asset_about", alt: "Our office" },
        },
        sections: [],
      },
    ],
    blog: { ...referenceSiteDefinition.blog, posts: [post()] },
  };
}

function about(definition: SiteDefinition) {
  const page = definition.pages.find(({ id }) => id === "page_about");
  if (page === undefined) throw new Error("page_about is not in the view");
  return page;
}

describe("the SEO fallback inside a language", () => {
  it("shows no English text when the page, the site name and the site description have no French", () => {
    const view = languageSeoView(site(), "fr");
    const seo = resolvePageSeo(view, about(view), "/fr/about");

    expect(seo.title).toBe("");
    expect(seo.description).toBe("");
    expect(seo.keywords).toEqual([]);
    expect(seo.shareImage).toEqual({ url: "https://example.com/api/media/asset_about", alt: "" });
    expect(view.site.name).toBe("");
  });

  it("uses the French page name and the French site name", () => {
    let definition = site();
    definition = setTranslation(definition, "fr", "page_about.title", "À propos");
    definition = setTranslation(definition, "fr", `${siteId}.name`, "Référence Foundry");
    const view = languageSeoView(definition, "fr");

    expect(resolvePageSeo(view, about(view), "/fr/about").title).toBe(
      "À propos — Référence Foundry",
    );
  });

  it("uses the French page name alone when the site name has no French", () => {
    const definition = setTranslation(site(), "fr", "page_about.title", "À propos");
    const view = languageSeoView(definition, "fr");

    expect(resolvePageSeo(view, about(view), "/fr/about").title).toBe("À propos");
  });

  it("uses the French site description for a blank French SEO description", () => {
    const definition = setTranslation(
      site(),
      "fr",
      `${siteId}.description`,
      "Un site utile.",
    );
    const view = languageSeoView(definition, "fr");

    expect(resolvePageSeo(view, about(view), "/fr/about").description).toBe(
      "Un site utile.",
    );
  });

  it("treats a missing French SEO description as blank even when the English one is written", () => {
    let definition = site();
    definition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id === "page_about"
          ? { ...page, seo: { ...page.seo, description: "About the team." } }
          : page,
      ),
    };
    definition = setTranslation(definition, "fr", `${siteId}.description`, "Un site utile.");
    const view = languageSeoView(definition, "fr");

    expect(resolvePageSeo(view, about(view), "/fr/about").description).toBe(
      "Un site utile.",
    );
  });

  it("uses the French share image description and the French keywords", () => {
    let definition = site();
    definition = setTranslation(
      definition,
      "fr",
      "page_about.seo.shareImage.alt",
      "Notre bureau",
    );
    definition = setTranslation(definition, "fr", "page_about.seo.keywords", "à propos");
    const view = languageSeoView(definition, "fr");
    const seo = resolvePageSeo(view, about(view), "/fr/about");

    expect(seo.shareImage?.alt).toBe("Notre bureau");
    expect(seo.keywords).toEqual(["à propos"]);
  });

  it("uses the French post summary for a blank French post SEO description", () => {
    let definition = site();
    definition = setTranslation(definition, "fr", `${postId}.title`, "Notes du port");
    definition = setTranslation(definition, "fr", `${postId}.excerpt`, "Trois leçons.");
    const view = languageSeoView(definition, "fr");
    const seo = resolveBlogPostSeo(view, view.blog.posts[0]!);

    expect(seo.title).toBe("Notes du port");
    expect(seo.description).toBe("Trois leçons.");
    expect(seo.shareImage?.alt).toBe("");
  });

  it("gives the post no English description when the summary has no French", () => {
    const view = languageSeoView(site(), "fr");
    const seo = resolveBlogPostSeo(view, view.blog.posts[0]!);

    expect(seo.title).toBe("");
    expect(seo.description).toBe("");
  });

  it("keeps the default-language text in the default language", () => {
    const view = languageSeoView(site(), "en");
    const seo = resolvePageSeo(view, about(view), "/en/about");

    expect(seo.title).toBe(`About — ${referenceSiteDefinition.site.name}`);
    expect(seo.description).toBe("A useful site.");
    expect(seo.keywords).toEqual(["about"]);
    expect(seo.shareImage?.alt).toBe("Our office");
  });

  it("makes the canonical address from the address of the page in its language", () => {
    const view = languageSeoView(site(), "fr");

    expect(resolvePageSeo(view, about(view), "/fr/about").canonicalUrl).toBe(
      "https://example.com/fr/about",
    );
  });
});
