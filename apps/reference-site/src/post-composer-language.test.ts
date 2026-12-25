import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSerializedRichTextDocument,
  referenceSiteDefinition,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  postLanguageView,
  postTextPath,
  postTextRefusals,
  sentPostTranslations,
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

describe("the texts the composer refuses on Save (#521)", () => {
  const blank = "Enter at least one visible character.";
  const tooManyKeywords = "Use at most 12 keywords, separated by commas.";
  const body = (children: unknown[]) =>
    createSerializedRichTextDocument(
      JSON.stringify({ version: "1.0.0", type: "document", children }),
    );
  const words = body([{ type: "paragraph", children: [{ type: "text", text: "Low water", marks: [] }] }]);
  const emptyParagraph = body([{ type: "paragraph", children: [] }]);
  const onlyPicture = body([{ type: "image", src: "/api/media/asset_tide", alt: "A boat" }]);
  const thirteen = Array.from({ length: 13 }, (_, index) => `k${index + 1}`).join(", ");

  it("accepts a title, a body with words and twelve keywords", () => {
    const twelve = Array.from({ length: 12 }, (_, index) => `k${index + 1}`).join(", ");
    expect(
      postTextRefusals([
        { language: "en", texts: { title: "Tide notes", body: words, seoKeywords: twelve } },
      ]),
    ).toEqual([]);
  });

  it("refuses a blank title, a blank body and a picture with no words", () => {
    expect(
      postTextRefusals([
        { language: "en", texts: { title: "   ", body: emptyParagraph } },
        { language: "fr", texts: { body: onlyPicture } },
      ]),
    ).toEqual([
      { language: "en", key: "title", reason: blank },
      { language: "en", key: "body", reason: blank },
      { language: "fr", key: "body", reason: blank },
    ]);
  });

  it("gives the languages in the order asked, and each language's texts in the form's order", () => {
    expect(
      postTextRefusals([
        { language: "fr", texts: { seoKeywords: thirteen, body: emptyParagraph } },
        { language: "en", texts: { seoKeywords: thirteen, title: "" } },
      ]),
    ).toEqual([
      { language: "fr", key: "body", reason: blank },
      { language: "fr", key: "seoKeywords", reason: tooManyKeywords },
      { language: "en", key: "title", reason: blank },
      { language: "en", key: "seoKeywords", reason: tooManyKeywords },
    ]);
  });

  it("refuses a badly formed web address with the post web address sentence, and a blank one as blank", () => {
    const slugSentence = "Use at most 120 lowercase letters, numbers, and single hyphens.";
    expect(
      postTextRefusals([
        { language: "en", texts: { slug: "Tide Notes" } },
        { language: "fr", texts: { slug: "notes--de-marees" } },
        { language: "de", texts: { slug: "" } },
        { language: "es", texts: { slug: "notas-de-mareas" } },
      ]),
    ).toEqual([
      { language: "en", key: "slug", reason: slugSentence },
      { language: "fr", key: "slug", reason: slugSentence },
      { language: "de", key: "slug", reason: blank },
    ]);
  });

  it("refuses a blank summary in the language it is given for", () => {
    expect(postTextRefusals([{ language: "fr", texts: { excerpt: "  " } }])).toEqual([
      { language: "fr", key: "excerpt", reason: blank },
    ]);
  });

  it("checks only the texts it is given", () => {
    expect(postTextRefusals([{ language: "fr", texts: {} }])).toEqual([]);
  });
});

describe("a blank title or body in another language (#521)", () => {
  const empty = createSerializedRichTextDocument(
    JSON.stringify({ version: "1.0.0", type: "document", children: [{ type: "paragraph", children: [] }] }),
  );
  const titlePath = postTextPath(postId, "title");
  const bodyPath = postTextPath(postId, "body");
  const slugPath = postTextPath(postId, "slug");
  // What the form holds after the Owner typed a French title and body, and
  // erased both. The French web address is written.
  const typed = {
    fr: {
      [titlePath]: { value: "  ", basis: "Tide notes" },
      [bodyPath]: { value: JSON.parse(empty) as never, basis: post.body },
      [slugPath]: { value: "notes-de-marees", basis: "tide-notes" },
    },
  };

  it("counts as no translation when the draft had none when the form opened", () => {
    expect(sentPostTranslations(typed, undefined, postId)).toEqual({
      fr: { [slugPath]: { value: "notes-de-marees", basis: "tide-notes" } },
    });
    // A French web address typed and erased counts as no translation too.
    const slugErased = { fr: { ...typed.fr, [slugPath]: { value: " ", basis: "tide-notes" } } };
    expect(sentPostTranslations(slugErased, undefined, postId)).toEqual({});
    // And a French summary.
    const summaryErased = {
      fr: {
        ...slugErased.fr,
        [postTextPath(postId, "excerpt")]: { value: "", basis: "What the tides taught us." },
      },
    };
    expect(sentPostTranslations(summaryErased, undefined, postId)).toEqual({});
  });

  it("leaves out a language with no text left", () => {
    expect(
      sentPostTranslations({ fr: { [titlePath]: { value: "", basis: "Tide notes" } } }, undefined, postId),
    ).toEqual({});
  });

  it("keeps a French body with only a picture, so the check refuses it, also with no translation", () => {
    const onlyPicture = {
      version: "1.0.0",
      type: "document",
      children: [{ type: "image", src: "/api/media/asset_tide", alt: "A boat" }],
    } as never;
    const withPicture = { fr: { [bodyPath]: { value: onlyPicture, basis: post.body } } };
    expect(sentPostTranslations(withPicture, undefined, postId)).toEqual(withPicture);
  });

  it("is kept, so the check refuses it, when the draft had a translation", () => {
    const opened = {
      fr: {
        [titlePath]: { value: "Notes de marées", basis: "Tide notes" },
        [bodyPath]: { value: post.body, basis: post.body },
      },
    };
    expect(sentPostTranslations(typed, opened, postId)).toEqual(typed);
  });
});
