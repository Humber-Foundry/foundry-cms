import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SiteDefinition, SiteHref } from "@humber-foundry/site-definition";

import {
  publicLanguageBlogIndex,
  publicLanguageBlogPost,
} from "@/src/public-language";
import { siteWithBlog } from "@/src/test-support/two-language-blog";
import { aboutPageId } from "@/src/test-support/two-language-site";

import { BlogIndex, LanguageBlogIndex } from "./blog-index";
import { BlogPostRenderer } from "./blog-post-renderer";

/**
 * Issue #302: the blog of a `prefixed` site in each language. The French
 * text is written into the test definition, not through an editor.
 */
function renderIndex(definition: SiteDefinition, language: string): string {
  const found = publicLanguageBlogIndex(definition, language);
  if (found === null) throw new Error("blog_index_not_found");
  return renderToStaticMarkup(
    <LanguageBlogIndex
      definition={found.definition}
      language={language}
      publicLanguage={found.publicLanguage}
    />,
  );
}

function renderPost(definition: SiteDefinition, language: string, slug: string): string {
  const found = publicLanguageBlogPost(definition, language, slug);
  if (found === null) throw new Error("post_not_found");
  return renderToStaticMarkup(
    <BlogPostRenderer
      definition={definition}
      post={found.post}
      language={language}
      publicLanguage={found.publicLanguage}
    />,
  );
}

describe("the blog index in a language (#302)", () => {
  it("lists only the posts shown in French, linked to their French addresses", () => {
    const html = renderIndex(siteWithBlog(), "fr");
    expect(html).toContain('href="/fr/blogue/portes-ouvertes"');
    expect(html).toContain('href="/fr/blogue/untranslated"');
    expect(html).not.toContain("english-only");
    expect(html).toContain("<h1>Blogue</h1>");
  });

  it("lists every post shown in English at its English address", () => {
    const html = renderIndex(siteWithBlog(), "en");
    expect(html).toContain('href="/en/blog/open-day"');
    expect(html).toContain('href="/en/blog/english-only"');
    expect(html).toContain("<h1>Blog</h1>");
  });

  it("shows the empty blog in French, with a link to the French home page", () => {
    const site: SiteDefinition = {
      ...siteWithBlog(),
      blog: { ...siteWithBlog().blog, posts: [] },
    };
    const html = renderIndex(site, "fr");
    expect(html).toContain("Rien n’est encore publié ici.");
    expect(html).toContain('href="/fr/"');
  });

  it("has a language switch to the blog of each language", () => {
    const html = renderIndex(siteWithBlog(), "fr");
    expect(html).toContain('<a href="/en/blog" hrefLang="en" lang="en">English</a>');
    expect(html).toContain(
      '<a href="/fr/blogue" hrefLang="fr" lang="fr" aria-current="page">Français</a>',
    );
  });

  it("is not found in a language the site does not have", () => {
    expect(publicLanguageBlogIndex(siteWithBlog(), "de")).toBeNull();
  });
});

describe("a post page in a language (#302)", () => {
  it("shows the French text with no language mark", () => {
    const html = renderPost(siteWithBlog(), "fr", "portes-ouvertes");
    expect(html).toContain("<h1>Journée portes ouvertes</h1>");
    expect(html).toContain('<p class="blog-post-excerpt">Ce qui vous attend.</p>');
    expect(html).toContain("Les portes ouvrent à dix heures.");
  });

  it("shows the French main image description as the photo's alt, with no language mark (#374)", () => {
    const html = renderPost(siteWithBlog(), "fr", "portes-ouvertes");
    expect(html).toMatch(/<img[^>]*alt="Un établi"/);
    expect(html).not.toMatch(/<img[^>]*lang=/);
  });

  it("shows the default main image description, marked with the default language, when French has none (#374)", () => {
    const html = renderPost(siteWithBlog(), "fr", "untranslated");
    expect(html).toMatch(
      /<img[^>]*alt="A workbench"[^>]*lang="en"|<img[^>]*lang="en"[^>]*alt="A workbench"/,
    );
  });

  it("marks each other missing translation with the default language", () => {
    const html = renderPost(siteWithBlog(), "fr", "untranslated");
    expect(html).toContain('<h1><span lang="en">Post untranslated</span></h1>');
    expect(html).toContain('<p class="blog-post-excerpt" lang="en">Summary of untranslated.</p>');
    expect(html).toMatch(/<div class="rich-text" lang="en">/);
  });

  it("has a language switch to the same post in each language", () => {
    const html = renderPost(siteWithBlog(), "fr", "portes-ouvertes");
    expect(html).toContain('<a href="/en/blog/open-day" hrefLang="en" lang="en">English</a>');
    expect(html).toContain(
      '<a href="/fr/blogue/portes-ouvertes" hrefLang="fr" lang="fr" aria-current="page">Français</a>',
    );
  });

  it("is not found in a language the post is not shown in", () => {
    expect(publicLanguageBlogPost(siteWithBlog(), "fr", "english-only")).toBeNull();
  });

  it("is not found at its default web address in a language that translates it", () => {
    expect(publicLanguageBlogPost(siteWithBlog(), "fr", "open-day")).toBeNull();
  });

  it("is not found when it is not public", () => {
    const site = siteWithBlog();
    const unpublished: SiteDefinition = {
      ...site,
      blog: {
        ...site.blog,
        posts: site.blog.posts.map((candidate) => ({
          ...candidate,
          targetVisibility: "unpublished" as const,
        })),
      },
    };
    expect(publicLanguageBlogPost(unpublished, "en", "open-day")).toBeNull();
  });
});

describe("the blog pages and the language of the site shell (#302 review)", () => {
  /** The blog site, with About shown only in French and linked from the navigation. */
  function siteWithFrenchOnlyAbout(): SiteDefinition {
    const site = siteWithBlog();
    return {
      ...site,
      site: {
        ...site.site,
        navigation: [
          ...site.site.navigation,
          { id: "nav_about", label: "About", href: `page:${aboutPageId}` as SiteHref },
        ],
      },
      pages: site.pages.map((page) =>
        page.id === aboutPageId ? { ...page, languages: ["fr"] } : page,
      ),
    };
  }

  it("has no link to an English page that is not shown in English, on an English post", () => {
    const html = renderPost(siteWithFrenchOnlyAbout(), "en", "open-day");
    expect(html).not.toContain('href="/en/about"');
  });

  it("has no link to an English page that is not shown in English, on the English blog", () => {
    const html = renderIndex(siteWithFrenchOnlyAbout(), "en");
    expect(html).not.toContain('href="/en/about"');
  });

  it("marks the default-language footer on a French post and on the French blog", () => {
    const footer = `<footer class="lh-blog-footer"><p lang="en">${escaped(siteWithBlog().site.footer)}</p>`;
    expect(renderPost(siteWithBlog(), "fr", "portes-ouvertes")).toContain(footer);
    expect(renderIndex(siteWithBlog(), "fr")).toContain(footer);
    expect(renderPost(siteWithBlog(), "en", "open-day")).toContain(
      `<footer class="lh-blog-footer"><p>${escaped(siteWithBlog().site.footer)}</p>`,
    );
  });
});

describe("a post on a single site with more than one language (#302 review)", () => {
  function singleSite(): SiteDefinition {
    const site = siteWithBlog();
    return {
      ...site,
      site: { ...site.site, languages: { ...site.site.languages, addressMode: "single" } },
      blog: {
        ...site.blog,
        posts: site.blog.posts.map((candidate) =>
          candidate.slug === "open-day" ? { ...candidate, languages: ["fr"] } : candidate,
        ),
      },
    };
  }

  it("lists a post shown only in French at /blog, and draws its page at /blog/<slug>", () => {
    const site = singleSite();
    const post = site.blog.posts.find(({ slug }) => slug === "open-day")!;
    const index = renderToStaticMarkup(<BlogIndex definition={site} />);
    const page = renderToStaticMarkup(<BlogPostRenderer definition={site} post={post} />);

    expect(index).toContain('href="/blog/open-day"');
    expect(page).toContain("<h1>Post open-day</h1>");
  });
});

function escaped(text: string): string {
  return renderToStaticMarkup(<>{text}</>);
}
