import { describe, expect, it } from "vitest";

import {
  DuplicateEditableSiteFieldPathError,
  applySiteDefinitionEdits,
  homePage,
  homePageSlug,
  isSiteDefinition,
  listEditableSiteFields,
  pageFieldPath,
  referenceSiteDefinition,
  RepeatedSectionIdError,
  requireUniqueSiteFieldPaths,
  reservedPageSlugs,
  serializeSiteDefinitionRichTextForPublication,
  setTranslation,
  siteFieldEditRefusal,
  updateEditableSiteField,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  createSerializedRichTextDocument,
  RICH_TEXT_VERSION,
  type SiteDefinition,
  type SitePage,
} from "./index";

/**
 * The reference site with one more page, built from the home page's own
 * sections and SEO block.
 *
 * Copying the home page's sections gives the new page sections with the same
 * ids as the home page's sections. That is a valid definition: a section id is
 * unique inside its page and nowhere else. It is also the case a page-scoped
 * field path has to survive.
 *
 * The copy is a deep copy, because a stored definition is read from JSON and
 * so never shares one object between two pages.
 */
function withSecondPage(page: Partial<SitePage> = {}): SiteDefinition {
  const definition = referenceSiteDefinition;
  const home = homePage(definition);
  return {
    ...definition,
    pages: [
      ...definition.pages,
      {
        id: "page_about",
        slug: "about",
        title: "About",
        seo: structuredClone(home.seo),
        // A section id is unique across the whole site (ADR-0072), so the
        // copied sections take ids of their own.
        sections: structuredClone(home.sections).map((section) => ({
          ...section,
          id: section.id.replace(/^section_/u, "about_"),
        })),
        ...page,
      },
    ],
  };
}

/** The paths of every editable field that belongs to one page. */
function pathsOfPage(
  definition: SiteDefinition,
  pageId: string,
): ReadonlyArray<string> {
  return listEditableSiteFields(definition)
    .filter((field) => field.pageId === pageId)
    .map(({ path }) => path);
}

describe("published rich-text file paths", () => {
  /**
   * The file paths the installed reference site already stores. An
   * installation that upgrades and publishes must write the same file names,
   * so a publish after the upgrade shows no change. These literals are the
   * record of that promise, so they must never be rewritten to match new
   * behaviour.
   */
  const storedHomeRichTextPaths = [
    {
      fieldPath: "section_contact.body",
      filePath: "content/rich-text/section_contact/body.md",
    },
  ];

  it("publishes the home page's rich text at the paths the installed site stores", () => {
    expect(
      serializeSiteDefinitionRichTextForPublication(
        referenceSiteDefinition,
      ).map(({ fieldPath, filePath }) => ({ fieldPath, filePath })),
    ).toStrictEqual(storedHomeRichTextPaths);
  });

  it("keeps the home page's paths when the site gains a second page", () => {
    const artifacts = serializeSiteDefinitionRichTextForPublication(
      withSecondPage(),
    );

    expect(
      artifacts
        .filter(({ fieldPath }) => !fieldPath.startsWith("page_about."))
        .map(({ fieldPath, filePath }) => ({ fieldPath, filePath })),
    ).toStrictEqual(storedHomeRichTextPaths);
  });

  it("publishes a second page's rich text under its page id", () => {
    expect(
      serializeSiteDefinitionRichTextForPublication(withSecondPage()).map(
        ({ filePath }) => filePath,
      ),
    ).toContain("content/rich-text/page_about/about_contact/body.md");
  });

  it("writes the same file for a second page after its slug changes", () => {
    const before = serializeSiteDefinitionRichTextForPublication(
      withSecondPage(),
    );
    const after = serializeSiteDefinitionRichTextForPublication(
      withSecondPage({ slug: "company" }),
    );

    expect(after.map(({ filePath }) => filePath)).toStrictEqual(
      before.map(({ filePath }) => filePath),
    );
  });
});

describe("page-scoped editable field paths", () => {
  it("adds no prefix to a home page field and the page id to any other", () => {
    const definition = withSecondPage();

    expect(pageFieldPath(homePage(definition), "section_hero.title")).toBe(
      "section_hero.title",
    );
    expect(pageFieldPath(definition.pages[1]!, "about_hero.title")).toBe(
      "page_about.about_hero.title",
    );
  });

  it("leaves every home page field path and its order unchanged when a page is added", () => {
    const single = listEditableSiteFields(referenceSiteDefinition).map(
      ({ path }) => path,
    );

    // Drop the new page's own fields and the list must be the one the site
    // had before, in the same order. The order is part of the promise: the
    // MCP content tools publish these paths as an ordered list.
    expect(
      listEditableSiteFields(withSecondPage())
        .map(({ path }) => path)
        .filter((path) => !path.startsWith("page_about.")),
    ).toStrictEqual(single);
  });

  it("gives a second page the same field set as the home page", () => {
    const definition = withSecondPage();
    const homeFieldPaths = pathsOfPage(definition, "page_home");

    // Every home page path has one match on the second page. The home page's
    // own SEO paths already start with its page id, so the second page's SEO
    // paths start with its own id in place of the home page's.
    expect(pathsOfPage(definition, "page_about")).toStrictEqual(
      homeFieldPaths.map((path) =>
        path.startsWith("page_home.")
          ? path.replace("page_home.", "page_about.")
          : `page_about.${path.replace(/^section_/u, "about_")}`,
      ),
    );
  });

  it("builds a second page's paths from its page id and not from its slug", () => {
    expect(
      pathsOfPage(withSecondPage({ slug: "company" }), "page_about"),
    ).toStrictEqual(pathsOfPage(withSecondPage(), "page_about"));
  });

  it("moves both pages' paths when another page takes the root slug", () => {
    // A page is the home page because it holds the root slug. Moving the root
    // slug therefore moves which page has unprefixed paths. This test records
    // that consequence. ADR-0017 accepts it, and ticket #159 owns the warning
    // an owner must see before a slug change on a published page.
    const base = withSecondPage();
    const swapped: SiteDefinition = {
      ...base,
      pages: [
        { ...base.pages[0]!, slug: "welcome" },
        { ...base.pages[1]!, slug: homePageSlug },
      ],
    };

    expect(pathsOfPage(swapped, "page_about")).toContain("about_hero.title");
    expect(pathsOfPage(swapped, "page_home")).toContain(
      "page_home.section_hero.title",
    );
  });

  it("names the page every page field belongs to", () => {
    const fields = listEditableSiteFields(withSecondPage());
    const pageIdOf = (path: string) =>
      fields.find((field) => field.path === path)?.pageId;

    expect(pageIdOf("section_hero.title")).toBe("page_home");
    expect(pageIdOf("page_home.seo.title")).toBe("page_home");
    expect(pageIdOf("section_hero.variant")).toBe("page_home");
    expect(pageIdOf("page_about.about_hero.title")).toBe("page_about");
    expect(pageIdOf("page_about.seo.title")).toBe("page_about");
    expect(pageIdOf("page_about.about_hero.variant")).toBe("page_about");

    // A field that belongs to the whole site, or to a blog post, names no page.
    expect(pageIdOf("site_foundry_reference.footer")).toBeUndefined();
    expect(pageIdOf("design.colour.accent")).toBeUndefined();
  });
});

describe("the duplicate field path guard", () => {
  it("gives two pages that share a section id two paths, and the site definition check refuses them", () => {
    // The page id keeps the two pages' field paths apart (ADR-0017), so the
    // field path guard has nothing to refuse. A section id is still unique
    // across the whole site, and the site definition check refuses the
    // repeat (ADR-0072).
    const sharing = withSecondPage({
      sections: structuredClone(homePage(referenceSiteDefinition).sections),
    });
    expect(() => listEditableSiteFields(sharing)).not.toThrow();
    expect(isSiteDefinition(sharing)).toBe(false);
  });

  it("refuses a repeated section id inside a second page", () => {
    const home = homePage(referenceSiteDefinition);
    const definition = withSecondPage({
      sections: [home.sections[0]!, home.sections[0]!],
    });

    expect(() => listEditableSiteFields(definition)).toThrow(
      DuplicateEditableSiteFieldPathError,
    );
    try {
      listEditableSiteFields(definition);
    } catch (error) {
      expect((error as DuplicateEditableSiteFieldPathError).path).toBe(
        "page_about.section_hero.variant",
      );
    }
  });

  it("leaves a draft in the pre-1.7.0 home shape to the site definition check (#459)", () => {
    // Before 1.7.0 a site had one `home` object and no `pages` list. The
    // guard cannot read the section ids of this shape. A shape fault is the
    // site definition check's to report, so the guard must not throw.
    const { pages: _pages, ...rest } = structuredClone(referenceSiteDefinition);
    const { slug: _slug, title: _title, ...home } = homePage(
      referenceSiteDefinition,
    );
    const olderShape = { ...rest, home } as unknown as SiteDefinition;

    expect(() => requireUniqueSiteFieldPaths(olderShape)).not.toThrow();
    expect(isSiteDefinition(olderShape)).toBe(false);
  });

  it("still names a section id that two pages share (ADR-0072)", () => {
    const definition = withSecondPage({
      sections: structuredClone(homePage(referenceSiteDefinition).sections),
    });

    const error = (() => {
      try {
        requireUniqueSiteFieldPaths(definition);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();

    expect(error).toBeInstanceOf(RepeatedSectionIdError);
    expect((error as RepeatedSectionIdError).sectionId).toBe(
      homePage(referenceSiteDefinition).sections[0]!.id,
    );
  });
});

describe("editing a field on a page below the home page", () => {
  it("writes the edit to that page and leaves the home page as it was", () => {
    const definition = withSecondPage();

    const result = applySiteDefinitionEdits(definition, [
      { path: "page_about.about_hero.title", value: "About this workshop" },
      { path: "page_about.seo.description", value: "Who we are." },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isSiteDefinition(result.definition)).toBe(true);
    const [home, about] = result.definition.pages;
    expect(about!.sections[0]).toMatchObject({ title: "About this workshop" });
    expect(about!.seo.description).toBe("Who we are.");
    expect(home!.sections[0]).toStrictEqual(
      homePage(referenceSiteDefinition).sections[0],
    );
    expect(home!.seo).toStrictEqual(homePage(referenceSiteDefinition).seo);
  });

  it("refuses a path that names a page the site does not have", () => {
    const result = applySiteDefinitionEdits(withSecondPage(), [
      { path: "page_missing.section_hero.title", value: "Nowhere" },
    ]);

    expect(result.ok).toBe(false);
  });
});

/**
 * Why one field edit is refused, as the editor's field list reads it (#485).
 * The sentence comes from the package, so the editor holds no rule of its
 * own. `siteFieldEditRefusal` refuses exactly the edits that
 * `updateEditableSiteField` refuses.
 */
describe("the reason a field edit is refused (#485)", () => {
  const blank = "Enter at least one visible character.";
  const slugShape = "Use lowercase letters, numbers and single hyphens, like about-us.";
  const shareImageFirst = "Add the share image address first.";
  const generic = "This text cannot be stored in this field.";

  /** The reference site with a second page and a third page at /team. */
  function threePages(): SiteDefinition {
    const site = withSecondPage();
    return {
      ...site,
      pages: [
        ...site.pages,
        { ...structuredClone(site.pages[1]!), id: "page_team", slug: "team", title: "Team", sections: [] },
      ],
    };
  }

  /** The same site in English and French, with French text for the second page's name. */
  function inFrench(): SiteDefinition {
    const site = threePages();
    return setTranslation(
      {
        ...site,
        site: {
          ...site.site,
          languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
        },
      },
      "fr",
      "page_about.title",
      "À propos",
    );
  }

  const siteId = referenceSiteDefinition.site.id;
  const twelve = Array.from({ length: 12 }, (_, index) => `keyword ${index + 1}`);
  type Row = Readonly<{ name: string; path: string; value: string; reason: string | null }>;

  const englishRows: ReadonlyArray<Row> = [
    { name: "an English page name", path: "page_about.title", value: "About us", reason: null },
    // A required text may not be blank in the default language either, so
    // the draft never takes a text that every save refuses (#487).
    { name: "a blank English page name", path: "page_about.title", value: "", reason: blank },
    { name: "an English page name of only spaces", path: "page_about.title", value: "  ", reason: blank },
    { name: "a blank English navigation label", path: "nav_work.label", value: "", reason: blank },
    { name: "a blank English site name", path: `${siteId}.name`, value: "", reason: blank },
    { name: "a blank English site description", path: `${siteId}.description`, value: "", reason: blank },
    { name: "a blank English footer", path: `${siteId}.footer`, value: "", reason: blank },
    // An optional text may still be blank (#487).
    { name: "a blank English SEO title", path: "page_about.seo.title", value: "", reason: null },
    { name: "a page name with a space at its end (a tidy)", path: "page_about.title", value: "About ", reason: null },
    {
      name: "a blank web address",
      path: "page_about.slug",
      value: "",
      reason: "Only the home page can sit at the top of the site. Give this page a web address.",
    },
    { name: "a web address with a hyphen at its end", path: "page_about.slug", value: "about-", reason: slugShape },
    { name: "a web address with a capital letter", path: "page_about.slug", value: "About", reason: slugShape },
    { name: "a web address of 121 characters", path: "page_about.slug", value: "a".repeat(121), reason: "Use at most 120 characters." },
    {
      name: "a reserved web address",
      path: "page_about.slug",
      value: reservedPageSlugs[0]!,
      reason: `The site already uses /${reservedPageSlugs[0]!} for something else. Choose another web address.`,
    },
    { name: "a web address another page uses", path: "page_about.slug", value: "team", reason: "Another page already sits at /team." },
    {
      name: "a web address on the home page",
      path: "page_home.slug",
      value: "x",
      reason: "The home page always sits at the top of the site, so its web address cannot change.",
    },
    { name: "a web address with a space before it (a tidy)", path: "page_about.slug", value: " about-us", reason: null },
    {
      name: "a 13th keyword",
      path: "page_about.seo.keywords",
      value: [...twelve, "keyword 13"].join(", "),
      reason: "Use at most 12 keywords, separated by commas.",
    },
    { name: "12 keywords", path: "page_about.seo.keywords", value: twelve.join(", "), reason: null },
    // Only separators that tidy to empty are a tidy, not a refusal.
    { name: "keywords of only a comma", path: "page_about.seo.keywords", value: ",", reason: null },
    { name: "keywords of only commas and spaces", path: "page_about.seo.keywords", value: ", ,", reason: null },
    { name: "keywords of a comma and a letter", path: "page_about.seo.keywords", value: ",x", reason: null },
    { name: "a site address of only a slash", path: `${siteId}.canonicalOrigin`, value: "/", reason: null },
    { name: "a site address with a slash at its end", path: `${siteId}.canonicalOrigin`, value: "https://example.com/", reason: null },
    // A share image description with no share image address is stored as no
    // share image: an empty text. A typed letter or number is then refused.
    { name: "a share image description with no address", path: "page_about.seo.shareImage.alt", value: "Boat", reason: shareImageFirst },
    { name: "an accented letter as a share image description with no address", path: "page_about.seo.shareImage.alt", value: "é", reason: shareImageFirst },
    { name: "a digit as a share image description with no address", path: "page_about.seo.shareImage.alt", value: "7", reason: shareImageFirst },
    { name: "a comma as a share image description with no address", path: "page_about.seo.shareImage.alt", value: ",", reason: null },
    { name: "a field that does not exist", path: "page_about.nothing", value: "x", reason: generic },
  ];

  const frenchRows: ReadonlyArray<Row> = [
    { name: "a French page name", path: "page_about.title", value: "Qui sommes-nous", reason: null },
    { name: "a blank French page name", path: "page_about.title", value: "", reason: blank },
    { name: "a French page name of only spaces", path: "page_about.title", value: "  ", reason: blank },
    { name: "a blank French footer", path: `${siteId}.footer`, value: "", reason: blank },
    { name: "a French web address", path: "page_about.slug", value: "a-propos", reason: null },
    { name: "a French web address with a hyphen at its end", path: "page_about.slug", value: "a-propos-", reason: slugShape },
    {
      name: "a 13th French keyword",
      path: "page_about.seo.keywords",
      value: [...twelve, "mot 13"].join(", "),
      reason: "Use at most 12 keywords, separated by commas.",
    },
    { name: "French keywords of only a comma", path: "page_about.seo.keywords", value: ",", reason: null },
    { name: "a French share image description with no address", path: "page_about.seo.shareImage.alt", value: "Bateau", reason: shareImageFirst },
    { name: "a French accented letter as a share image description with no address", path: "page_about.seo.shareImage.alt", value: "é", reason: shareImageFirst },
  ];

  describe.each([
    { language: "English", rows: englishRows, site: threePages, edit: (row: Row) => ({ path: row.path, value: row.value }) },
    {
      language: "French",
      rows: frenchRows,
      site: inFrench,
      edit: (row: Row) => ({ path: row.path, value: row.value, language: "fr" }),
    },
  ])("in $language", ({ rows, site, edit }) => {
    it.each(rows)("gives the reason for $name", (row) => {
      expect(siteFieldEditRefusal(site(), edit(row))).toBe(row.reason);
    });

    it.each(rows)("refuses $name exactly when updateEditableSiteField does", (row) => {
      expect(updateEditableSiteField(site(), edit(row)) === null).toBe(row.reason !== null);
    });
  });

  it("accepts a share image description once the share image has an address", () => {
    const withAddress = updateEditableSiteField(threePages(), {
      path: "page_about.seo.shareImage.url",
      value: "https://example.com/boat.jpg",
    });
    expect(withAddress).not.toBeNull();
    expect(
      siteFieldEditRefusal(withAddress!, { path: "page_about.seo.shareImage.alt", value: "Boat" }),
    ).toBeNull();
  });
});

/**
 * Issue #516: a required rich text with no visible text is refused at the
 * field, in every language, with the sentence the save gives. Before #516
 * the field took it, and the page could not draw the section. A rich text
 * with no visible text is empty, holds only empty paragraphs or spaces, or
 * holds only a picture.
 */
describe("a required rich text with no visible text (#516)", () => {
  const blank = "Enter at least one visible character.";
  const postId = createBlogPostId("51651651-6516-4516-8516-516516516516");
  const home = homePage(referenceSiteDefinition);
  const callToAction = home.sections.find(({ type }) => type === "callToAction");
  if (callToAction === undefined) {
    throw new Error("The reference home page needs a call to action section.");
  }
  const callToActionBody = pageFieldPath(home, `${callToAction.id}.body`);
  const postBody = `${postId}.body`;

  /** The reference site in English and French, with one post. */
  function site(): SiteDefinition {
    return {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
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
            excerpt: "A first post.",
            seo: { title: "First post", description: "A first post.", keywords: [], shareImage: null },
            mainImage: null,
            body: createRichTextDocumentFromPlainText("A first post."),
          },
        ],
      },
    } as SiteDefinition;
  }

  // A serialized rich text, checked by the package, as the editor sends it.
  const document = (children: unknown[]) =>
    createSerializedRichTextDocument(
      JSON.stringify({ version: RICH_TEXT_VERSION, type: "document", children }),
    );
  const paragraph = (text: string) => ({
    type: "paragraph",
    children: text === "" ? [] : [{ type: "text", text, marks: [] }],
  });
  const picture = { type: "image", src: "/api/media/asset_516", alt: "A boat" };
  const texts = [
    { name: "an empty rich text", value: document([]), reason: blank },
    { name: "a rich text of one empty paragraph", value: document([paragraph("")]), reason: blank },
    { name: "a rich text of two empty paragraphs", value: document([paragraph(""), paragraph("")]), reason: blank },
    { name: "a rich text of only spaces", value: document([paragraph("   ")]), reason: blank },
    { name: "a rich text with a picture and no words", value: document([picture]), reason: blank },
    { name: "a rich text with words", value: document([paragraph("New words")]), reason: null },
    { name: "a rich text with a picture and words", value: document([picture, paragraph("New words")]), reason: null },
  ];
  const rows = [
    { field: "the call to action body", path: callToActionBody },
    { field: "the post body", path: postBody },
  ].flatMap(({ field, path }) =>
    [undefined, "fr"].flatMap((language) =>
      texts.map((text) => ({
        ...text,
        name: `${text.name} in ${field}, ${language === undefined ? "in English" : "in French"}`,
        edit: {
          path,
          format: "richText" as const,
          value: text.value,
          ...(language === undefined ? {} : { language }),
        },
      })),
    ),
  );

  it.each(rows)("gives the reason for $name", ({ edit, reason }) => {
    expect(siteFieldEditRefusal(site(), edit)).toBe(reason);
  });

  it.each(rows)("refuses $name exactly when updateEditableSiteField does", ({ edit, reason }) => {
    expect(updateEditableSiteField(site(), edit) === null).toBe(reason !== null);
  });
});
