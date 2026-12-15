import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  postLanguageView,
  postTextPath,
  withComposerPost,
  writePostText,
} from "./post-composer-language";

const postId = createBlogPostId("00000000-0000-4000-8000-00000000f398");

const post: BlogPost = {
  id: postId,
  revision: 1,
  collectionState: "active",
  targetVisibility: "unpublished",
  slug: "tide-notes",
  title: "Tide notes",
  excerpt: "What the tides taught us.",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  mainImage: { url: "/api/media/asset_tide", alt: "The harbour wall" },
  body: createRichTextDocumentFromPlainText("What the tides taught us."),
  languages: ["en"],
};

const site: SiteDefinition = {
  ...referenceSiteDefinition,
  site: {
    ...referenceSiteDefinition.site,
    languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
  },
  blog: { ...referenceSiteDefinition.blog, posts: [post] },
};

describe("the post composer's language view (#398)", () => {
  it("shows the English text of a post hidden in French, marked as missing", () => {
    // The composer leaves `languages` out of its draft, so the owner can
    // write the French text of a post that French does not show yet.
    const { languages: _languages, ...withoutLanguages } = post;
    const working = withComposerPost(site, postId, withoutLanguages);
    const view = postLanguageView(working, postId, "fr");

    expect(view.texts.title).toBe("Tide notes");
    expect(view.texts.mainImageAlt).toBe("The harbour wall");
    expect(view.missing.has("title")).toBe(true);
    expect(view.missing.has("slug")).toBe(false);
  });

  it("shows a written translation as it is typed, with a space at the end", () => {
    const { languages: _languages, ...withoutLanguages } = post;
    let working = withComposerPost(site, postId, withoutLanguages);
    const translations = writePostText(working, postId, "fr", "mainImageAlt", "Le mur ");
    working = withComposerPost(site, postId, { ...withoutLanguages, translations });

    expect(postLanguageView(working, postId, "fr").texts.mainImageAlt).toBe("Le mur ");
    expect(translations?.fr?.[postTextPath(postId, "mainImageAlt")]).toEqual({
      value: "Le mur ",
      basis: "The harbour wall",
    });
  });

  it("writes the body as a rich-text translation", () => {
    const { languages: _languages, ...withoutLanguages } = post;
    const working = withComposerPost(site, postId, withoutLanguages);
    const french = createRichTextDocumentFromPlainText("Ce que les marées nous ont appris.");
    const translations = writePostText(working, postId, "fr", "body", french);
    const next = withComposerPost(site, postId, { ...withoutLanguages, translations });

    expect(postLanguageView(next, postId, "fr").texts.body).toContain(
      "Ce que les marées nous ont appris.",
    );
  });
});
