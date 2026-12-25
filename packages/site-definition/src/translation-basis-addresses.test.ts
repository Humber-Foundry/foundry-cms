import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  referenceSiteDefinition,
  setTranslationEntry,
  siteFieldEditRefusal,
  translationSaveChanges,
  updateEditableSiteField,
  upgradeSiteDefinition,
  withoutRefusedTranslationBases,
  type BlogPost,
  type BlogPostId,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type SitePage,
  type Translation,
} from "./index";

/**
 * #557: a basis of a page or blog post web address meets the field's own
 * rules only. A basis is never served as an address, so the rules that
 * compare an address with the rest of the site do not apply to it. The
 * save, the field check and the load give the same answer.
 */

const isDefinition = (value: unknown): value is SiteDefinition =>
  isSiteDefinitionWithPageComponents(value, undefined);

type Languages = SiteDefinition["site"]["languages"];
const englishAndFrench: Languages = {
  default: "en",
  available: ["en", "fr"],
  addressMode: "single",
};

/** A copy of the home page with its own id, address and section ids. */
function pageLike(id: string, slug: string): SitePage {
  const home = homePage(referenceSiteDefinition);
  return {
    ...structuredClone(home),
    id,
    slug,
    title: id,
    // A section id is unique across the whole site (ADR-0072).
    sections: structuredClone(home.sections).map((section) => ({
      ...section,
      id: `${id}_${section.id}`,
    })),
  } as SitePage;
}

const postA = createBlogPostId("00000000-0000-4000-8000-000000000557");
const postB = createBlogPostId("00000000-0000-4000-8000-000000000558");

function post(id: BlogPostId, slug: string): BlogPost {
  return {
    id,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: `Post ${slug}`,
    excerpt: "What to expect.",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("Doors open at ten."),
  } as BlogPost;
}

type AddressHolder = Readonly<{ slug: string; french?: Translation }>;

/**
 * The reference site with two pages (`page_a`, `page_b`) and two posts
 * (`postA`, `postB`), each with an optional stored French address.
 */
function site(
  pages: Readonly<{ a: AddressHolder; b: AddressHolder }>,
  posts: Readonly<{ a: AddressHolder; b: AddressHolder }> = { a: { slug: "post-a" }, b: { slug: "post-b" } },
  languages: Languages = englishAndFrench,
): SiteDefinition {
  let definition: SiteDefinition = {
    ...referenceSiteDefinition,
    site: { ...referenceSiteDefinition.site, languages },
    pages: [
      ...referenceSiteDefinition.pages,
      pageLike("page_a", pages.a.slug),
      pageLike("page_b", pages.b.slug),
    ],
    blog: {
      ...referenceSiteDefinition.blog,
      posts: [post(postA, posts.a.slug), post(postB, posts.b.slug)],
    },
  };
  for (const [path, holder] of [
    ["page_a.slug", pages.a],
    ["page_b.slug", pages.b],
    [`${postA}.slug`, posts.a],
    [`${postB}.slug`, posts.b],
  ] as const) {
    if (holder.french !== undefined) {
      definition = setTranslationEntry(definition, "fr", path, holder.french);
    }
  }
  expect(isDefinition(definition)).toBe(true);
  return definition;
}

const pageAddressPath = "page_a.slug";
const postAddressPath = `${postA}.slug`;

/**
 * The page or post version of one site: page or post A, then B. The other
 * kind keeps addresses that do not clash.
 */
function siteFor(
  path: string,
  a: AddressHolder,
  b: AddressHolder,
  languages: Languages = englishAndFrench,
): SiteDefinition {
  return path === pageAddressPath
    ? site({ a, b }, undefined, languages)
    : site({ a: { slug: "page-a" }, b: { slug: "page-b" } }, { a, b }, languages);
}

const saveOk = (definition: SiteDefinition, edits: ReadonlyArray<SiteDefinitionEdit>) =>
  applySiteDefinitionEdits(definition, edits, isDefinition).ok;

/**
 * The ticket's sequence: the Owner changes A's French address, then A's
 * English address, and saves. The save sends A's French translation with
 * the English it was checked against, `alpha`. B's French address is
 * `alpha` already.
 */
function savedSequence(path: string) {
  const persisted = siteFor(
    path,
    { slug: "alpha", french: { value: "a-propos", basis: "alpha" } },
    { slug: "beta", french: { value: "alpha", basis: "beta" } },
  );
  const french = updateEditableSiteField(persisted, {
    path,
    value: "nouveau",
    language: "fr",
  });
  expect(french).not.toBeNull();
  const working = updateEditableSiteField(french!, { path, value: "gamma" });
  expect(working).not.toBeNull();
  const edits: SiteDefinitionEdit[] = [
    { path, value: "gamma" },
    ...translationSaveChanges(persisted, working!, undefined).edits,
  ];
  // The save carries the basis, so the old code checks it on the copy.
  expect(edits).toContainEqual({
    path,
    format: "plainText",
    value: "nouveau",
    language: "fr",
    basis: "alpha",
  });
  return applySiteDefinitionEdits(persisted, edits, isDefinition);
}

describe.each([
  ["a page", pageAddressPath],
  ["a blog post", postAddressPath],
])("the basis of %s web address (#557)", (_kind, path) => {
  it("is saved when it equals another French address", () => {
    const result = savedSequence(path);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findTranslation(result.definition, "fr", path)).toEqual({
      value: "nouveau",
      basis: "alpha",
    });
  });

  it("gets the same answer from the field check and the save", () => {
    const draft = siteFor(
      path,
      { slug: "gamma", french: { value: "a-propos", basis: "alpha" } },
      { slug: "beta", french: { value: "alpha", basis: "beta" } },
    );
    const edit: SiteDefinitionEdit = {
      path,
      value: "nouveau",
      language: "fr",
      basis: "alpha",
    };

    expect(siteFieldEditRefusal(draft, edit)).toBeNull();
    expect(saveOk(draft, [edit])).toBe(true);
  });

  it("is kept on load when it equals another French address, and is not out of date", () => {
    // B's French address has no basis, so the copy with every basis written
    // holds `alpha` twice in French.
    const stored = siteFor(
      path,
      { slug: "alpha", french: { value: "nouveau", basis: "alpha" } },
      { slug: "beta", french: { value: "alpha" } },
    );

    expect(withoutRefusedTranslationBases(stored)).toBe(stored);
    const upgraded = upgradeSiteDefinition(JSON.parse(JSON.stringify(stored)));
    expect(findTranslation(upgraded, "fr", path)).toEqual({
      value: "nouveau",
      basis: "alpha",
    });
    expect(editorLanguageView(upgraded, "fr").outOfDate.has(path)).toBe(false);
  });

  it("is still refused by the draft check when it is the French address itself", () => {
    const draft = siteFor(
      path,
      { slug: "gamma", french: { value: "a-propos", basis: "gamma" } },
      { slug: "beta", french: { value: "alpha", basis: "beta" } },
    );
    const edit: SiteDefinitionEdit = { path, value: "alpha", language: "fr" };

    expect(siteFieldEditRefusal(draft, edit)).not.toBeNull();
    expect(saveOk(draft, [edit])).toBe(false);
  });
});

describe("a page address basis that a language uses (#557)", () => {
  it("is saved when it is the blog's word in the translation's language", () => {
    const persisted = site(
      {
        a: { slug: "journal", french: { value: "a-propos", basis: "journal" } },
        b: { slug: "beta" },
      },
      undefined,
      {
        default: "en",
        available: ["en", "fr"],
        addressMode: "prefixed",
        blogWords: { fr: "journal" },
      },
    );
    const french = updateEditableSiteField(persisted, {
      path: pageAddressPath,
      value: "nouvelles",
      language: "fr",
    });
    expect(french).not.toBeNull();
    const working = updateEditableSiteField(french!, {
      path: pageAddressPath,
      value: "gamma",
    });
    expect(working).not.toBeNull();
    const edits: SiteDefinitionEdit[] = [
      { path: pageAddressPath, value: "gamma" },
      ...translationSaveChanges(persisted, working!, undefined).edits,
    ];
    expect(edits).toContainEqual(
      expect.objectContaining({ language: "fr", basis: "journal" }),
    );

    expect(saveOk(persisted, edits)).toBe(true);
  });

  it("is saved when it is a language tag", () => {
    // The page was at /de before the site had German. Its French address was
    // checked against that English then. A recovered edit keeps that basis.
    const draft = site(
      {
        a: { slug: "deutsch", french: { value: "allemand", basis: "de" } },
        b: { slug: "beta" },
      },
      undefined,
      { default: "en", available: ["en", "fr", "de"], addressMode: "prefixed" },
    );
    const edit: SiteDefinitionEdit = {
      path: pageAddressPath,
      value: "allemande",
      language: "fr",
      basis: "de",
    };

    expect(saveOk(draft, [edit])).toBe(true);
    expect(siteFieldEditRefusal(draft, edit)).toBeNull();
  });
});

/** The three paths that check a basis: save, field check and load. */
function basisAnswers(path: string, basis: string) {
  const draft = siteFor(
    path,
    { slug: "gamma", french: { value: "a-propos", basis: "gamma" } },
    { slug: "beta" },
  );
  const edit: SiteDefinitionEdit = { path, value: "nouveau", language: "fr", basis };
  const stored = setTranslationEntry(draft, "fr", path, { value: "nouveau", basis });
  return {
    saved: saveOk(draft, [edit]),
    fieldRefusal: siteFieldEditRefusal(draft, edit),
    loaded: findTranslation(withoutRefusedTranslationBases(stored), "fr", path),
  };
}

describe("a web address basis that breaks the field's own rules (#557)", () => {
  for (const [kind, path] of [
    ["page", pageAddressPath],
    ["post", postAddressPath],
  ] as const) {
    for (const basis of ["Bad Slug", "a-".repeat(60) + "a", "-alpha"]) {
      it(`is refused and taken out for a ${kind}: ${JSON.stringify(basis.slice(0, 20))}`, () => {
        const answers = basisAnswers(path, basis);

        expect(answers.saved).toBe(false);
        expect(answers.fieldRefusal).not.toBeNull();
        expect(answers.loaded).toEqual({ value: "nouveau" });
      });
    }
  }

  it("is refused and taken out for a page when it is a reserved word", () => {
    const answers = basisAnswers(pageAddressPath, "api");

    expect(answers.saved).toBe(false);
    expect(answers.fieldRefusal).not.toBeNull();
    expect(answers.loaded).toEqual({ value: "nouveau" });
  });

  it("is refused and taken out for a post when it has spaces outside it", () => {
    const answers = basisAnswers(postAddressPath, " old-post ");

    expect(answers.saved).toBe(false);
    expect(answers.fieldRefusal).not.toBeNull();
    expect(answers.loaded).toEqual({ value: "nouveau" });
  });

  it("keeps a page basis with spaces outside it, as before: the page address is trimmed", () => {
    const answers = basisAnswers(pageAddressPath, " old-page ");

    expect(answers.saved).toBe(true);
    expect(answers.fieldRefusal).toBeNull();
    expect(answers.loaded).toEqual({ value: "nouveau", basis: " old-page " });
  });
});
