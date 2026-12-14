import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  editorPageFieldPaths,
  homePage,
  listTranslatableSiteFields,
  pageTranslationTexts,
  referenceSiteDefinition,
  setTranslation,
  translationCounts,
  updateEditableSiteField,
  type SiteDefinition,
} from "./index";

/**
 * Issue #300: the page list shows, for each page and language, the texts to
 * write and the texts to check. The page editor, the page list and MCP read
 * one count. A page counts its own texts and the texts of the whole site,
 * because the header and the footer show on every page. A post's texts are
 * not on a page, so they count on the post alone.
 */
const postId = createBlogPostId("11111111-1111-4111-8111-111111111111");

function withPost(): SiteDefinition {
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    blog: {
      ...referenceSiteDefinition.blog,
      posts: [
        {
          id: postId,
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
          slug: "first-post",
          title: "First post",
          excerpt: "A first published post.",
          seo: {
            title: "First post",
            description: "A first published post.",
            keywords: [],
            shareImage: null,
          },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("A first post."),
        },
      ],
    },
  };
}

/** Every text translated, except the ones at `untranslated`. */
function translatedExcept(untranslated: ReadonlyArray<string>): SiteDefinition {
  let definition = withPost();
  for (const field of listTranslatableSiteFields(definition)) {
    if (untranslated.includes(field.path) || field.value === "") continue;
    definition = setTranslation(definition, "fr", field.path, field.value);
  }
  return definition;
}

describe("the translation count of a page", () => {
  const homeId = homePage(referenceSiteDefinition).id;

  it("lists the page's own texts and the whole site's texts, and no post text", () => {
    const paths = editorPageFieldPaths(withPost(), homeId);

    expect(paths).toContain("section_hero.title");
    expect(paths).toContain(`${referenceSiteDefinition.site.id}.name`);
    expect(paths.some((path) => path.startsWith(`${postId}.`))).toBe(false);
  });

  it("counts a missing post title on the post, not on any page", () => {
    const counts = translationCounts(translatedExcept([`${postId}.title`]), "fr");

    for (const page of referenceSiteDefinition.pages) {
      expect(counts.page(page.id)).toEqual({ missing: 0, outOfDate: 0 });
    }
    expect(counts.post(postId)).toEqual({ missing: 1, outOfDate: 0 });
  });

  it("counts a missing site name on every page", () => {
    const counts = translationCounts(
      translatedExcept([`${referenceSiteDefinition.site.id}.name`]),
      "fr",
    );

    for (const page of referenceSiteDefinition.pages) {
      expect(counts.page(page.id)).toEqual({ missing: 1, outOfDate: 0 });
    }
  });

  it("counts texts to write and texts to check apart", () => {
    const written = translatedExcept(["section_hero.title"]);
    const changed = updateEditableSiteField(written, {
      path: "section_hero.summary",
      value: "New English text",
    });
    if (changed === null) throw new Error("no hero summary");

    expect(translationCounts(changed, "fr").page(homeId)).toEqual({
      missing: 1,
      outOfDate: 1,
    });
  });

  it("counts nothing in the default language", () => {
    expect(translationCounts(withPost(), "en").page(homeId)).toEqual({
      missing: 0,
      outOfDate: 0,
    });
  });

  it("gives the editor's lists and the count from the same texts, in field-list order", () => {
    const written = translatedExcept(["section_hero.title", `${postId}.title`]);
    const changed = updateEditableSiteField(written, {
      path: "section_hero.summary",
      value: "New English text",
    });
    if (changed === null) throw new Error("no hero summary");
    const texts = pageTranslationTexts(
      changed,
      editorLanguageView(changed, "fr"),
      homeId,
    );

    expect(texts).toEqual({
      missing: ["section_hero.title"],
      outOfDate: ["section_hero.summary"],
    });
    expect(translationCounts(changed, "fr").page(homeId)).toEqual({
      missing: texts.missing.length,
      outOfDate: texts.outOfDate.length,
    });
  });
});
