import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createBlogPostRenderModel,
  createBlogPostRenderModels,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "./index";

/**
 * Issue #302: one post holds one text per language. The render model of a
 * language is drawn from the language view of the site (spec #291 section
 * 5.5).
 */
const postId = createBlogPostId("00000000-0000-4000-8000-000000000302");

function post(overrides: Partial<BlogPost> = {}): BlogPost {
  return {
    id: postId,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: "open-day",
    title: "Open day",
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: { url: "/api/media/asset_open_day", alt: "The open door" },
    body: createRichTextDocumentFromPlainText("Doors open at ten."),
    ...overrides,
  };
}

function site(
  posts: ReadonlyArray<BlogPost>,
  available: ReadonlyArray<string> = ["en", "fr"],
): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: {
        default: "en",
        available: [...available],
        addressMode: available.length > 1 ? "prefixed" : "single",
      },
    },
    blog: { ...referenceSiteDefinition.blog, posts: [...posts] },
  };
}

function withFrench(definition: SiteDefinition): SiteDefinition {
  let translated = definition;
  for (const [field, value] of [
    ["title", "Journée portes ouvertes"],
    ["slug", "portes-ouvertes"],
    ["mainImage.alt", "La porte ouverte"],
  ] as const) {
    translated = setTranslation(translated, "fr", `${postId}.${field}`, value);
  }
  return translated;
}

describe("the render model of a post in one language (#302)", () => {
  it("is the default-language model when no language is named", () => {
    const definition = withFrench(site([post()]));
    const stored = definition.blog.posts[0]!;

    expect(createBlogPostRenderModel(definition, stored, "en")).toEqual(
      createBlogPostRenderModel(definition, stored),
    );
  });

  it("holds the French text, and names the fields that show default text", () => {
    const definition = withFrench(site([post()]));
    const model = createBlogPostRenderModel(
      definition,
      definition.blog.posts[0]!,
      "fr",
    );

    expect(model).toMatchObject({
      language: "fr",
      title: "Journée portes ouvertes",
      excerpt: "What to expect.",
      mainImage: { url: "/api/media/asset_open_day", alt: "La porte ouverte" },
    });
    if ("absent" in model) throw new Error("the French post is shown");
    expect(model.defaultTextPaths).toEqual(
      expect.arrayContaining([`${postId}.excerpt`, `${postId}.body`]),
    );
    expect(model.defaultTextPaths).not.toContain(`${postId}.title`);
    expect(model.defaultTextPaths).not.toContain(`${postId}.mainImage.alt`);
  });

  it("is absent in a language the post is not shown in", () => {
    const definition = withFrench(site([post({ languages: ["en"] })]));

    expect(
      createBlogPostRenderModel(definition, definition.blog.posts[0]!, "fr"),
    ).toMatchObject({ absent: true });
  });

  it("is absent in every language when the post is not public", () => {
    const definition = withFrench(
      site([post({ targetVisibility: "unpublished" })]),
    );

    expect(
      createBlogPostRenderModel(definition, definition.blog.posts[0]!, "fr"),
    ).toMatchObject({ absent: true });
  });
});

describe("the render models of a post in every site language (#302)", () => {
  it("lists one model per site language, in site order", () => {
    const definition = withFrench(site([post()]));
    const stored = definition.blog.posts[0]!;

    expect(createBlogPostRenderModels(definition, stored)).toEqual([
      { language: "en", model: createBlogPostRenderModel(definition, stored) },
      {
        language: "fr",
        model: createBlogPostRenderModel(definition, stored, "fr"),
      },
    ]);
  });

  it("lists the one default-language model on a one-language site", () => {
    const definition = site([post()], ["en"]);
    const stored = definition.blog.posts[0]!;

    expect(createBlogPostRenderModels(definition, stored)).toEqual([
      { language: "en", model: createBlogPostRenderModel(definition, stored) },
    ]);
  });
});

describe("the address of a post in a render model (#302)", () => {
  function routes(definition: SiteDefinition) {
    return createBlogPostRenderModels(definition, definition.blog.posts[0]!).map(
      ({ language, model }) => [language, model.route],
    );
  }

  it("is /blog/<slug> on a one-language site, as before", () => {
    expect(routes(site([post()], ["en"]))).toEqual([["en", "/blog/open-day"]]);
  });

  it("stays /blog/<slug> on a one-language site that has a blog word", () => {
    const definition = site([post()], ["en"]);
    const withWord: SiteDefinition = {
      ...definition,
      site: {
        ...definition.site,
        languages: { ...definition.site.languages, blogWords: { en: "news" } },
      },
    };

    expect(routes(withWord)).toEqual([["en", "/blog/open-day"]]);
    expect(
      createBlogPostRenderModel(withWord, withWord.blog.posts[0]!),
    ).toEqual(createBlogPostRenderModel(definition, definition.blog.posts[0]!));
  });

  it("is /<lang>/<blog word>/<slug in that language> on a prefixed site", () => {
    const definition = withFrench(site([post()]));
    const withWord: SiteDefinition = {
      ...definition,
      site: {
        ...definition.site,
        languages: { ...definition.site.languages, blogWords: { fr: "blogue" } },
      },
    };

    expect(routes(withWord)).toEqual([
      ["en", "/en/blog/open-day"],
      ["fr", "/fr/blogue/portes-ouvertes"],
    ]);
  });
});

describe("a post on a single site with more than one language (#302 review)", () => {
  // A single site serves every public post at /blog/<slug> and lists it at
  // /blog, whatever languages it is shown in. Its page must render as before.
  function singleSite(posts: ReadonlyArray<BlogPost>): SiteDefinition {
    const base = site(posts);
    return {
      ...base,
      site: {
        ...base.site,
        languages: { ...base.site.languages, addressMode: "single" },
      },
    };
  }

  it("renders a post shown only in French at /blog/<slug>, the same as a post with no language list", () => {
    const frenchOnly = post({ languages: ["fr"] });
    const { languages: _none, ...everyLanguage } = frenchOnly;
    const model = createBlogPostRenderModel(singleSite([frenchOnly]), frenchOnly);

    expect(model).not.toHaveProperty("absent");
    expect(model).toEqual(
      createBlogPostRenderModel(singleSite([everyLanguage]), everyLanguage),
    );
    expect(model.route).toBe("/blog/open-day");
  });
});
