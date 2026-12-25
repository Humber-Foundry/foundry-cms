import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  foundationPageComponentRegistry,
  homePage,
  referenceSiteDefinition,
  type BlogPost,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "@/foundry/page-components";
import { productStringsFor } from "@/src/product-strings";
import {
  publicLanguageContext,
  publicLanguagePage,
  publicLanguageRoutePage,
  type LanguageAddresses,
} from "@/src/public-language";
import {
  englishOnlyId,
  siteWithBlog,
  translatedId,
  untranslatedId,
} from "@/src/test-support/two-language-blog";

import { photoLoadingFor, sectionRenderer, SiteRenderer, SiteSection } from "./site-renderer";

const sectionId = "section_recent_posts";
const canvasNote = "No published posts yet. Visitors do not see this section.";

/**
 * A Recent posts section with this number of posts. The first check names
 * the fault on a release that has no such section.
 */
function recentPostsSection(count = "3", props: Record<string, string> = {}): PageSection {
  expect(
    installedPageComponentRegistry.allowedComponents,
    "the Recent posts section is registered",
  ).toContain("recentPosts");
  const section = installedPageComponentRegistry.createDefault("recentPosts", sectionId);
  if (section.type !== "registered") throw new Error("not_a_registered_section");
  return { ...section, props: { ...section.props, count, ...props } };
}

/** A public post, dated `publishedOn`, with no photo unless one is given. */
function post(
  uuid: string,
  slug: string,
  publishedOn: string | undefined,
  extra: Partial<BlogPost> = {},
): BlogPost {
  return {
    id: createBlogPostId(uuid),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: `Post ${slug}`,
    excerpt: `Summary of ${slug}.`,
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: null,
    body: createRichTextDocumentFromPlainText("Body."),
    ...(publishedOn === undefined ? {} : { publishedOn }),
    ...extra,
  };
}

const older = post("00000000-0000-4000-8000-000000000301", "older", "2026-03-02");
const middle = post("00000000-0000-4000-8000-000000000302", "middle", "2026-05");
const newest = post("00000000-0000-4000-8000-000000000303", "newest", "2026-09-14");
const draft = post("00000000-0000-4000-8000-000000000304", "draft", "2026-11-01", {
  targetVisibility: "unpublished",
});

/** The reference site with these posts and `sections` on the home page. */
function siteWith(
  posts: ReadonlyArray<BlogPost>,
  sections: ReadonlyArray<PageSection>,
  base: SiteDefinition = referenceSiteDefinition,
): SiteDefinition {
  const home = homePage(base);
  return {
    ...base,
    blog: { ...base.blog, posts: [...posts] },
    pages: base.pages.map((page) =>
      page.id === home.id ? { ...page, sections: [...sections] } : page,
    ),
  };
}

function publicHome(definition: SiteDefinition): string {
  return renderToStaticMarkup(
    <SiteRenderer definition={definition} page={homePage(definition)} />,
  );
}

function canvasSection(definition: SiteDefinition, section: PageSection): string {
  return renderToStaticMarkup(
    <SiteSection section={section} definition={definition} editingSurface />,
  );
}

/** The text of each post title of the section, in page order. */
function shownTitles(html: string): string[] {
  const start = html.indexOf(`id="${sectionId}"`);
  expect(start, "the Recent posts section is on the page").toBeGreaterThan(-1);
  const section = html.slice(start, html.indexOf("</section>", start));
  return [...section.matchAll(/<h3>([\s\S]*?)<\/h3>/gu)].map((match) =>
    match[1]!.replace(/<[^>]+>/gu, ""),
  );
}

describe("the Recent posts section on the public site (#272)", () => {
  it("draws nothing at all when no post is public", () => {
    const html = publicHome(siteWith([draft], [recentPostsSection()]));
    expect(html, "the section").not.toContain(`id="${sectionId}"`);
    expect(html, "the heading").not.toContain("Latest posts");
    expect(html, "the link").not.toContain("All posts");
  });

  it("shows every public post when there are fewer than the number asked for", () => {
    const html = publicHome(siteWith([older, middle], [recentPostsSection("3")]));
    expect(shownTitles(html)).toEqual(["Post middle", "Post older"]);
  });

  it("shows only the number of posts asked for, newest first", () => {
    const html = publicHome(siteWith([older, newest, middle], [recentPostsSection("2")]));
    expect(shownTitles(html)).toEqual(["Post newest", "Post middle"]);
  });

  it("leaves out a post that is not public, before it counts", () => {
    const html = publicHome(siteWith([older, draft, middle], [recentPostsSection("2")]));
    expect(shownTitles(html)).toEqual(["Post middle", "Post older"]);
  });

  it("shows the date of each post that has one", () => {
    const undated = post("00000000-0000-4000-8000-000000000305", "undated", undefined);
    const html = publicHome(siteWith([newest, undated], [recentPostsSection("2")]));
    expect(shownTitles(html)).toEqual(["Post newest", "Post undated"]);
    expect(html, "the date of the newest post").toContain(">September 14, 2026<");
    expect(html.match(/class="blog-post-date"/gu), "one date for one dated post").toHaveLength(1);
  });

  it("shows the heading and links the link text to the blog list", () => {
    const html = publicHome(
      siteWith([older], [recentPostsSection("3", { heading: "From the journal", linkLabel: "Read them all" })]),
    );
    expect(html).toContain(`<h2 id="${sectionId}_title">From the journal</h2>`);
    expect(html).toContain('<a href="/blog">Read them all</a>');
    expect(html, "the post link").toContain('href="/blog/older"');
  });

  it("shows the summary of each post, as the blog list does (guard)", () => {
    const html = publicHome(siteWith([older, middle], [recentPostsSection("2")]));
    const start = html.indexOf(`id="${sectionId}"`);
    const section = html.slice(start, html.indexOf("</section>", start));
    expect(section, "the summary of the newer post").toContain("Summary of middle.");
    expect(section, "the summary of the older post").toContain("Summary of older.");
  });
});

describe("the Recent posts section on the canvas (#272)", () => {
  it("shows the note, the heading and the link text when no post is public", () => {
    const section = recentPostsSection();
    const html = canvasSection(siteWith([draft], [section]), section);
    expect(html).toContain(canvasNote);
    expect(html).toContain("Latest posts");
    expect(html).toContain("All posts");
  });

  it("shows the posts of the draft, with no note", () => {
    const section = recentPostsSection("2");
    const html = canvasSection(siteWith([older, newest], [section]), section);
    expect(shownTitles(html)).toEqual(["Post newest", "Post older"]);
    expect(html).not.toContain(canvasNote);
  });

  // The canvas passes `inlineText` to every section. A renderer that calls
  // it gets in-place editing. This section is edited in the panel only.
  it("offers no in-place editing: it never asks for an in-place text (guard)", () => {
    const section = recentPostsSection("2");
    const asked: string[] = [];
    const html = renderToStaticMarkup(
      <SiteSection
        section={section}
        definition={siteWith([older, newest], [section])}
        editingSurface
        inlineText={(path, value) => {
          asked.push(path);
          return <span data-inline-edit={path}>{value}</span>;
        }}
      />,
    );
    expect(asked, "the paths asked for in-place editing").toEqual([]);
    expect(html, "an in-place text").not.toContain("data-inline-edit");
    expect(html, "the heading").toContain("Latest posts");
  });
});

describe("the Recent posts section draws with the default renderer (#272)", () => {
  it("draws a section the installation does not install with the product's renderer", () => {
    expect(
      installedPageComponentRegistry.components.recentPosts,
      "the reference installation takes the foundation registration",
    ).toBe(foundationPageComponentRegistry.components.recentPosts);
    expect(shownTitles(publicHome(siteWith([older], [recentPostsSection()])))).toEqual([
      "Post older",
    ]);
  });

  it("draws with the installation's own renderer when the installation installs one", () => {
    const registration = foundationPageComponentRegistry.components.recentPosts;
    expect(registration, "the Recent posts registration").toBeDefined();
    const own = () => <p>Our own list</p>;
    expect(sectionRenderer({ ...registration!, renderer: own }).renderer).toBe(own);
    expect(sectionRenderer(registration!).renderer, "the default renderer").not.toBe(own);
  });
});

describe("the home page with a Recent posts section has one post list (#272)", () => {
  it("draws no automatic list when the home page has the section", () => {
    const html = publicHome(siteWith([older], [recentPostsSection()]));
    expect(shownTitles(html)).toEqual(["Post older"]);
    expect(html, "the automatic list").not.toContain('id="blog_index_title"');
  });

  it("draws the automatic list when the home page has no section (guard)", () => {
    const html = publicHome(siteWith([older], []));
    expect(html).toContain('id="blog_index_title"');
    expect(html).toContain("Post older");
  });

  it("draws no automatic list on the French home page when the section is hidden in French", () => {
    const hidden = { ...recentPostsSection(), hiddenIn: ["fr"] } as PageSection;
    const site = siteWith(siteWithBlog().blog.posts, [hidden], siteWithBlog());
    const found = publicLanguagePage(site, "fr", "", installedPageComponentRegistry)!;
    const html = renderToStaticMarkup(
      <SiteRenderer
        definition={found.definition}
        page={found.page}
        language="fr"
        publicLanguage={publicLanguageContext(site, "fr", found.page.id, installedPageComponentRegistry)}
      />,
    );
    expect(html, "the hidden section").not.toContain(`id="${sectionId}"`);
    expect(html, "the automatic list").not.toContain('id="blog_index_title"');
  });
});

describe("the Recent posts section in another language (#272)", () => {
  /** The French home page of the two-language blog site, with the section. */
  function frenchHome(count: string, addresses?: LanguageAddresses): string {
    const site = siteWith(siteWithBlog().blog.posts, [recentPostsSection(count)], siteWithBlog());
    const found = publicLanguagePage(site, "fr", "", installedPageComponentRegistry)!;
    const publicLanguage = addresses === undefined
      ? publicLanguageContext(site, "fr", found.page.id, installedPageComponentRegistry)
      : publicLanguageRoutePage(site, "fr", "", installedPageComponentRegistry, addresses)!.publicLanguage;
    return renderToStaticMarkup(
      <SiteRenderer
        definition={found.definition}
        page={found.page}
        language="fr"
        publicLanguage={publicLanguage}
      />,
    );
  }

  it("leaves out a post that is not shown in French, before it counts", () => {
    const shown = shownTitles(frenchHome("2"));
    expect(shown).toEqual(["Journée portes ouvertes", "Post untranslated"]);
    expect(siteWithBlog().blog.posts.map(({ id }) => id)).toEqual([
      translatedId,
      englishOnlyId,
      untranslatedId,
    ]);
  });

  it("gives French text and only the posts shown in French in a revision preview", () => {
    const previewPath = "/__foundry/preview/workspace_272/4";
    const addresses: LanguageAddresses = {
      page: (language, slug) => `${previewPath}/${language}${slug === "" ? "" : `/${slug}`}`,
      blog: (site) => ({ href: `${previewPath}/${site.site.languages.default}#blog_index_title`, language: site.site.languages.default }),
      post: (site, _language, postId) => {
        const found = site.blog.posts.find(({ id }) => id === postId);
        return found === undefined
          ? null
          : { href: `${previewPath}/blog/${found.slug}`, language: site.site.languages.default };
      },
    };
    const html = frenchHome("3", addresses);
    // The preview keeps its own post route, in the default language, so each
    // post link names that language (ADR-0064).
    expect(shownTitles(html)).toEqual([
      "Journée portes ouvertes (English)",
      "Post untranslated (English)",
    ]);
    expect(html, "the English-only post").not.toContain("Post english-only");
    expect(html, "the preview post link").toContain(`href="${previewPath}/blog/open-day"`);
  });
});

describe("the photos of a Recent posts section load in page order (#272)", () => {
  it("loads the first photo of the section at once when it is the first photo on the page", () => {
    const photographed = post("00000000-0000-4000-8000-000000000306", "photographed", "2026-10-01", {
      mainImage: { url: "/foundry-workshop.svg", alt: "A workbench" },
    });
    const section = recentPostsSection();
    const definition = siteWith([photographed], [section]);
    expect(photoLoadingFor([section], definition).sections, "the section's photo loading").toEqual(["eager"]);
    const textOnly = { id: "section_proof_first", type: "proof", variant: "panel", quote: "Q", attribution: "A", metrics: [] } as PageSection;
    expect(
      photoLoadingFor([textOnly, section], definition).sections,
      "a section with no photo first",
    ).toEqual(["eager", "eager"]);
  });
});

describe("the first words of a new Recent posts section (#272)", () => {
  it("are the product's own words for the heading in English and in French", () => {
    expect(
      foundationPageComponentRegistry.allowedComponents,
      "the Recent posts section is registered",
    ).toContain("recentPosts");
    const heading = (tag: string) => {
      const section = foundationPageComponentRegistry.createDefault("recentPosts", sectionId, {
        definition: {
          ...referenceSiteDefinition,
          site: {
            ...referenceSiteDefinition.site,
            languages: { ...referenceSiteDefinition.site.languages, default: tag, available: [tag] },
          },
        },
        page: homePage(referenceSiteDefinition),
      });
      return section.type === "registered" ? section.props.heading : undefined;
    };
    for (const tag of ["en", "fr"]) {
      expect(heading(tag), tag).toBe(productStringsFor(tag).siteRenderer.latestPostsTitle);
    }
  });
});
