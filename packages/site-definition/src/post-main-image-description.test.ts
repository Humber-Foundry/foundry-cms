import { describe, expect, it } from "vitest";

import {
  applyLanguageViewChange,
  applySiteDefinitionEdits,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editBlogPostDefinition,
  editorLanguageView,
  isBaseSiteDefinition,
  isSiteDefinition,
  languageView,
  listEditableSiteFields,
  listTranslatableSiteFields,
  pruneTranslations,
  referenceSiteDefinition,
  setTranslation,
  translationWork,
  type BlogPost,
  type SiteDefinition,
} from "./index";

/**
 * Issue #374: a post's main image description (`<postId>.mainImage.alt`) is
 * an editable field, and it is translatable, the same way as the share image
 * description. Spec #291 section 6: image descriptions are translations.
 */
const postId = createBlogPostId("00000000-0000-4000-8000-000000000374");
const path = `${postId}.mainImage.alt`;

function post(mainImage: BlogPost["mainImage"]): BlogPost {
  return {
    id: postId,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug: "open-day",
    title: "Open day",
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage,
    body: createRichTextDocumentFromPlainText("Doors open at ten."),
  };
}

function site(
  mainImage: BlogPost["mainImage"] = {
    url: "/api/media/asset_open_day",
    alt: "The open door",
  },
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
    blog: { ...referenceSiteDefinition.blog, posts: [post(mainImage)] },
  };
}

const storedPost = (definition: SiteDefinition) =>
  definition.blog.posts.find(({ id }) => id === postId)!;

describe("a post's main image description as an editable field", () => {
  it("is in the field list, with a label, in the Blog group of its post", () => {
    const field = listEditableSiteFields(site()).find(
      (candidate) => candidate.path === path,
    );
    expect(field).toMatchObject({
      path,
      label: "Post main image description",
      group: "Blog",
      value: "The open door",
      format: "plainText",
      optional: true,
      multiline: false,
    });
    expect(field?.hint).toBe("Describe the picture for people who cannot see it.");
  });

  it("has no field for the main image address, which is shared", () => {
    expect(
      listEditableSiteFields(site()).some(
        (candidate) => candidate.path === `${postId}.mainImage.url`,
      ),
    ).toBe(false);
  });

  it("is no field when the post has no main image", () => {
    expect(
      listEditableSiteFields(site(null)).some(
        (candidate) => candidate.path === path,
      ),
    ).toBe(false);
  });

  it("saves a default-language edit to the post's main image, and counts as a post edit", () => {
    const result = applySiteDefinitionEdits(site(), [
      { path, value: "  The open front door  " },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(storedPost(result.definition).mainImage).toEqual({
      url: "/api/media/asset_open_day",
      alt: "The open front door",
    });
    expect(storedPost(result.definition).revision).toBe(2);
  });

  it("refuses a description for a post with no main image, in any language, with a plain sentence", () => {
    const sentence =
      "This post has no main image, so it has no main image description. Add the main image first.";
    expect(
      applySiteDefinitionEdits(site(null), [
        { path, value: "A description with no picture" },
      ]),
    ).toEqual({ ok: false, errors: { [path]: sentence } });
    expect(
      applySiteDefinitionEdits(site(null), [
        { path, value: "Une description sans image", language: "fr" },
      ]),
    ).toEqual({ ok: false, errors: { [path]: sentence } });
  });
});

describe("a post's main image description as a translatable field", () => {
  it("is translatable text, owned by its post", () => {
    expect(
      listTranslatableSiteFields(site()).find(
        (candidate) => candidate.path === path,
      ),
    ).toEqual({
      path,
      format: "plainText",
      owner: { kind: "post", postId },
      value: "The open door",
      role: "text",
    });
  });

  it("is missing in French until it is written, and is French work", () => {
    expect(editorLanguageView(site(), "fr").missingPaths.has(path)).toBe(true);
    expect(
      translationWork(site(), "fr").find((item) => item.path === path),
    ).toEqual({
      path,
      format: "plainText",
      owner: { kind: "post", postId },
      defaultValue: "The open door",
      status: "missing",
    });
  });

  it("is not missing when the default language has no description", () => {
    const blank = site({ url: "/api/media/asset_open_day", alt: "" });
    expect(editorLanguageView(blank, "fr").missingPaths.has(path)).toBe(false);
  });

  it("stores a French translation on the post, which the validator accepts", () => {
    const translated = setTranslation(site(), "fr", path, "La porte ouverte");
    expect(storedPost(translated).translations?.fr?.[path]).toEqual({
      value: "La porte ouverte",
      basis: "The open door",
    });
    expect(isBaseSiteDefinition(translated)).toBe(true);
    expect(storedPost(translated).mainImage?.alt).toBe("The open door");
  });

  it("writes a French translation through a save that names the language", () => {
    const result = applySiteDefinitionEdits(site(), [
      { path, value: "La porte ouverte", language: "fr" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(storedPost(result.definition).mainImage?.alt).toBe("The open door");
    expect(storedPost(result.definition).translations?.fr?.[path]?.value).toBe(
      "La porte ouverte",
    );
  });

  it("puts the French description into the French language view, and keeps the address", () => {
    const translated = setTranslation(site(), "fr", path, "La porte ouverte");
    const view = languageView(translated, "fr");
    expect(storedPost(view.definition).mainImage).toEqual({
      url: "/api/media/asset_open_day",
      alt: "La porte ouverte",
    });
    expect(view.defaultTextPaths.has(path)).toBe(false);
    expect(storedPost(languageView(translated, "en").definition).mainImage?.alt).toBe(
      "The open door",
    );
  });

  it("reports the default-language description as default text when French has none", () => {
    const view = languageView(site(), "fr");
    expect(storedPost(view.definition).mainImage?.alt).toBe("The open door");
    expect(view.defaultTextPaths.has(path)).toBe(true);
  });

});

describe("a French main image description whose picture is gone", () => {
  /** French text for the main image, stored, and then the picture taken out. */
  function storedWithoutPicture(): SiteDefinition {
    const withTranslation = setTranslation(site(), "fr", path, "La porte ouverte");
    return {
      ...withTranslation,
      blog: {
        ...withTranslation.blog,
        posts: withTranslation.blog.posts.map((candidate) => ({
          ...candidate,
          mainImage: null,
        })),
      },
    };
  }

  it("still loads, so a read of stored content never fails on it", () => {
    expect(isSiteDefinition(storedWithoutPicture())).toBe(true);
    const view = languageView(storedWithoutPicture(), "fr");
    expect(storedPost(view.definition).mainImage).toBeNull();
    expect(translationWork(storedWithoutPicture(), "fr").some((item) => item.path === path)).toBe(false);
  });

  it("is refused when it is not text", () => {
    const stored = storedWithoutPicture();
    const broken = structuredClone(stored) as unknown as {
      blog: { posts: Array<{ translations: Record<string, Record<string, unknown>> }> };
    };
    broken.blog.posts[0]!.translations.fr![path] = {
      value: createRichTextDocumentFromPlainText("La porte"),
      basis: "The open door",
    };
    expect(isSiteDefinition(broken)).toBe(false);
  });

  it("does not let the post's other translations through", () => {
    const stored = storedWithoutPicture();
    const mutable = (definition: SiteDefinition) =>
      structuredClone(definition) as unknown as {
        blog: {
          posts: Array<{ translations: Record<string, Record<string, unknown>> }>;
        };
      };
    // A path the post does not have.
    const foreignPath = mutable(stored);
    foreignPath.blog.posts[0]!.translations.fr![`${postId}.nothing`] = {
      value: "x",
      basis: "x",
    };
    expect(isSiteDefinition(foreignPath)).toBe(false);
    // A language the site does not have, holding only the description.
    const otherLanguage = mutable(stored);
    otherLanguage.blog.posts[0]!.translations.de = {
      [path]: { value: "Die offene Tür", basis: "The open door" },
    };
    expect(isSiteDefinition(otherLanguage)).toBe(false);
    // The default language, holding only the description.
    const defaultLanguage = mutable(stored);
    defaultLanguage.blog.posts[0]!.translations.en = {
      [path]: { value: "The door", basis: "The open door" },
    };
    expect(isSiteDefinition(defaultLanguage)).toBe(false);
  });

  it("is taken out by the next save of the post", () => {
    const stored = storedWithoutPicture();
    const saved = editBlogPostDefinition(stored, stored.site.id, postId, {
      ...storedPost(stored),
      title: "Open day, moved",
    });
    expect(storedPost(saved).translations?.fr?.[path]).toBeUndefined();
    expect(storedPost(saved).title).toBe("Open day, moved");
  });

  it("does not come back when a new main image is added (#374)", () => {
    const stored = storedWithoutPicture();
    const saved = editBlogPostDefinition(stored, stored.site.id, postId, {
      ...storedPost(stored),
      mainImage: { url: "/api/media/asset_new_picture", alt: "A new picture" },
    });
    expect(storedPost(saved).translations?.fr?.[path]).toBeUndefined();
    expect(editorLanguageView(saved, "fr").missingPaths.has(path)).toBe(true);
    expect(languageView(saved, "fr").defaultTextPaths.has(path)).toBe(true);
  });

  it("stays when only the main image address changes, as the default-language description does", () => {
    const withTranslation = setTranslation(site(), "fr", path, "La porte ouverte");
    const saved = editBlogPostDefinition(withTranslation, withTranslation.site.id, postId, {
      ...storedPost(withTranslation),
      mainImage: { url: "/api/media/asset_other_door", alt: "The open door" },
    });
    expect(storedPost(saved).mainImage).toEqual({
      url: "/api/media/asset_other_door",
      alt: "The open door",
    });
    expect(storedPost(saved).translations?.fr?.[path]).toEqual({
      value: "La porte ouverte",
      basis: "The open door",
    });
    // The default-language description changed too: the French is out of date.
    const descriptionChanged = editBlogPostDefinition(saved, saved.site.id, postId, {
      ...storedPost(saved),
      mainImage: { url: "/api/media/asset_other_door", alt: "Another door" },
    });
    expect(
      translationWork(descriptionChanged, "fr").find((item) => item.path === path),
    ).toMatchObject({ status: "outOfDate", basis: "The open door", value: "La porte ouverte" });
  });

  it("goes with its picture when the default-language post takes the main image out", () => {
    const withTranslation = setTranslation(site(), "fr", path, "La porte ouverte");
    const titleTranslated = setTranslation(
      withTranslation,
      "fr",
      `${postId}.title`,
      "Journée portes ouvertes",
    );
    const saved = editBlogPostDefinition(titleTranslated, titleTranslated.site.id, postId, {
      ...storedPost(titleTranslated),
      mainImage: null,
    });
    expect(storedPost(saved).translations?.fr).toEqual({
      [`${postId}.title`]: {
        value: "Journée portes ouvertes",
        basis: "Open day",
      },
    });
  });
});

describe("another post's stored French main image description", () => {
  // Post B lost its picture and still holds its French description, which
  // loads (#374). Only a write to post B may take it out. A write to anything
  // else must leave post B exactly as it is, or B's content hash would change
  // with no new revision of B.
  const otherId = createBlogPostId("00000000-0000-4000-8000-000000000377");
  const otherPath = `${otherId}.mainImage.alt`;

  function siteWithOtherOrphan(): SiteDefinition {
    const base = site();
    const other: BlogPost = {
      ...post(null),
      id: otherId,
      slug: "other-post",
      title: "Other post",
      translations: {
        fr: {
          [otherPath]: { value: "La vieille porte", basis: "The old door" },
          [`${otherId}.title`]: { value: "Autre article", basis: "Other post" },
        },
      },
    };
    return { ...base, blog: { ...base.blog, posts: [...base.blog.posts, other] } };
  }
  const otherPost = (definition: SiteDefinition) =>
    definition.blog.posts.find(({ id }) => id === otherId)!;

  it("loads", () => {
    expect(isSiteDefinition(siteWithOtherOrphan())).toBe(true);
  });

  it("is kept by a default-language edit of another post", () => {
    const stored = siteWithOtherOrphan();
    const saved = editBlogPostDefinition(stored, stored.site.id, postId, {
      ...storedPost(stored),
      title: "Open day, moved",
    });
    expect(otherPost(saved)).toEqual(otherPost(stored));
  });

  it("is kept by a French language view save of another post", () => {
    const stored = siteWithOtherOrphan();
    const view = editorLanguageView(stored, "fr").definition;
    const after: SiteDefinition = {
      ...view,
      blog: {
        ...view.blog,
        posts: view.blog.posts.map((candidate) =>
          candidate.id === postId ? { ...candidate, title: "Journée portes ouvertes" } : candidate,
        ),
      },
    };
    const saved = applyLanguageViewChange(stored, "fr", view, after);
    expect(storedPost(saved).translations?.fr?.[`${postId}.title`]?.value).toBe(
      "Journée portes ouvertes",
    );
    expect(otherPost(saved)).toEqual(otherPost(stored));
  });

  it("is kept by a French language view save of a page", () => {
    const stored = siteWithOtherOrphan();
    const view = editorLanguageView(stored, "fr").definition;
    const page = view.pages[0]!;
    const after: SiteDefinition = {
      ...view,
      pages: view.pages.map((candidate) =>
        candidate.id === page.id
          ? { ...candidate, seo: { ...candidate.seo, title: "Accueil" } }
          : candidate,
      ),
    };
    const saved = applyLanguageViewChange(stored, "fr", view, after);
    const savedPage = saved.pages.find(({ id }) => id === page.id)!;
    expect(savedPage.translations?.fr?.[`${page.id}.seo.title`]?.value).toBe("Accueil");
    expect(otherPost(saved)).toEqual(otherPost(stored));
  });

  it("is kept by a whole-definition prune, which still takes out every other translation with no field", () => {
    const stored = siteWithOtherOrphan();
    const withOtherOrphan: SiteDefinition = {
      ...stored,
      blog: {
        ...stored.blog,
        posts: stored.blog.posts.map((candidate) =>
          candidate.id !== otherId
            ? candidate
            : {
                ...candidate,
                translations: {
                  fr: {
                    ...candidate.translations!.fr,
                    [`${otherId}.nothing`]: { value: "x", basis: "x" },
                  },
                },
              },
        ),
      },
    };
    const pruned = pruneTranslations(withOtherOrphan);
    expect(otherPost(pruned)).toEqual(otherPost(stored));
  });
});
