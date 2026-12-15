import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  contactFormComponent,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  editBlogPostDefinition,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type PageSection,
  type SiteDefinition,
  type SiteHref,
  type Translations,
} from "@humber-foundry/site-definition";

import {
  attentionStoryComponent,
  imageCopyStoryComponent,
  installedPageComponentRegistry,
  newsletterSignupComponent,
} from "@/foundry/page-components";
import { publicLanguageContext, publicLanguagePage } from "@/src/public-language";
import {
  aboutPageId,
  heroTitleFrench,
  siteNameFrench,
  twoLanguageSite,
} from "@/src/test-support/two-language-site";

import { SiteRenderer } from "./site-renderer";

/** One public page of a two-language site, as the language routes draw it. */
function renderPage(
  definition: SiteDefinition,
  language: string,
  slug: string,
): string {
  const found = publicLanguagePage(
    definition,
    language,
    slug,
    installedPageComponentRegistry,
  );
  if (found === null) throw new Error("page_not_found");
  return renderToStaticMarkup(
    <SiteRenderer
      definition={found.definition}
      page={found.page}
      language={language}
      publicLanguage={publicLanguageContext(
        definition,
        language,
        found.page.id,
        installedPageComponentRegistry,
      )}
    />,
  );
}

/** The markup of one element with the given id, up to its closing tag. */
function sectionMarkup(html: string, id: string, tag = "section"): string {
  const start = html.indexOf(`id="${id}"`);
  if (start === -1) throw new Error(`no_element:${id}`);
  const open = html.lastIndexOf(`<${tag}`, start);
  return html.slice(open, html.indexOf(`</${tag}>`, start) + tag.length + 3);
}

describe("a page in a language other than the default", () => {
  it("draws the translated text with no language mark", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    expect(html).toContain(`<h1 id="section_hero_title">${heroTitleFrench}</h1>`);
    expect(html).toContain(`>${siteNameFrench}</a>`);
  });

  it("marks a missing French text with the default language", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    const hero = sectionMarkup(html, "section_hero_title");
    const eyebrow = homeHero().eyebrow;
    expect(hero).toContain(`<p class="eyebrow"><span lang="en">${eyebrow}</span></p>`);
  });

  it("marks missing translations in nested items, button labels and rich text", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    const hero = homeHero();
    expect(html).toContain(`<span lang="en">${hero.primaryAction.label}</span>`);
    expect(html).toContain('<div class="rich-text" lang="en">');
    const services = homeSection("services");
    const [item] = services.type === "services" ? services.items : [];
    expect(html).toContain(`<h3><span lang="en">${item!.title}</span></h3>`);
  });

  it("marks missing navigation labels", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    const [nav] = referenceSiteDefinition.site.navigation;
    expect(html).toContain(`><span lang="en">${nav!.label}</span></a>`);
  });

  it("marks no text on a page in the default language", () => {
    const html = renderPage(twoLanguageSite(), "en", "");
    expect(html).not.toContain('<span lang="en">');
    expect(html).not.toContain('class="rich-text" lang=');
  });

  it("links a page shown in French to its French address", () => {
    const html = renderPage(
      {
        ...twoLanguageSite(),
        site: {
          ...twoLanguageSite().site,
          navigation: [
            { id: "nav_about", label: "About", href: `page:${aboutPageId}` as SiteHref },
          ],
        },
      },
      "fr",
      "",
    );
    expect(html).toContain('<a href="/fr/a-propos"><span lang="en">About</span></a>');
  });

  it("sends a link to a page not shown in French to the English page, marked", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    expect(html).toMatch(
      /<a class="button button-light" href="\/en\/team" hrefLang="en">.*? \(<span lang="en">English<\/span>\)<\/a>/u,
    );
  });

  it("sends the Blog link to the French blog on a French page (#302)", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    expect(html).toContain('<a href="/fr/blog">Blogue</a>');
    expect(renderPage(twoLanguageSite(), "en", "")).toContain('<a href="/en/blog">Blog</a>');
  });

  it("has a language switch that opens the same page in English", () => {
    const html = renderPage(twoLanguageSite(), "fr", "a-propos");
    expect(html).toContain('<nav class="lh-language-switch" aria-label="Langue">');
    expect(html).toContain('<a href="/en/about" hrefLang="en" lang="en">English</a>');
    expect(html).toContain(
      '<a href="/fr/a-propos" hrefLang="fr" lang="fr" aria-current="page">Français</a>',
    );
  });
});

describe("the text of a registered section in a language other than the default", () => {
  const storyId = "section_story";
  const storyPath = (prop: string) => `${aboutPageId}.${storyId}.props.${prop}`;
  const story = imageCopyStoryComponent.createDefault(storyId);
  const attentionId = "section_attention";
  const attentionPath = (prop: string) => `${aboutPageId}.${attentionId}.props.${prop}`;
  const attention = attentionStoryComponent.createDefault(attentionId);

  /** The two-language site with one registered section on the about page. */
  function withSection(section: PageSection, french: Record<string, string>): SiteDefinition {
    const site = twoLanguageSite();
    const translations: Translations = {
      fr: {
        ...site.pages.find(({ id }) => id === aboutPageId)!.translations?.fr,
        ...Object.fromEntries(
          Object.entries(french).map(([path, value]) => [path, { value, basis: "" }]),
        ),
      },
    };
    return {
      ...site,
      pages: site.pages.map((page) =>
        page.id === aboutPageId
          ? { ...page, sections: [...page.sections, section], translations }
          : page,
      ),
    };
  }

  it("wraps a section that does not mark its own text, when none of its text has French", () => {
    const html = renderPage(withSection(story, {}), "fr", "a-propos");
    expect(html).toContain(
      `<div class="lh-default-language-text" lang="en"><section class="story-section"`,
    );
  });

  it("draws a fully translated section with no wrapper and no English mark", () => {
    const html = renderPage(
      withSection(story, {
        [storyPath("eyebrow")]: "Une pratique partagée",
        [storyPath("title")]: "Faire place à une meilleure question",
        [storyPath("body")]: "Commencer par la curiosité.",
        [storyPath("imageAlt")]: "Des personnes autour d’une table",
      }),
      "fr",
      "a-propos",
    );
    const section = sectionMarkup(html, storyId);
    expect(section).toContain("Faire place à une meilleure question");
    expect(html).not.toContain("lh-default-language-text");
    expect(section).not.toContain('lang="en"');
  });

  it("leaves a partly translated section that does not mark its own text in the page language", () => {
    const html = renderPage(
      withSection(story, { [storyPath("title")]: "Faire place à une meilleure question" }),
      "fr",
      "a-propos",
    );
    const section = sectionMarkup(html, storyId);
    expect(section).toContain("Faire place à une meilleure question");
    expect(html).not.toContain("lh-default-language-text");
    expect(section).not.toContain('lang="en"');
  });

  it("marks only the untranslated fields of a section that marks its own text", () => {
    const html = renderPage(
      withSection(attention, { [attentionPath("title")]: "Comment ça marche" }),
      "fr",
      "a-propos",
    );
    const section = sectionMarkup(html, attentionId);
    expect(html).not.toContain("lh-default-language-text");
    expect(section).toContain(`<h2 id="${attentionId}_title">Comment ça marche</h2>`);
    const props = attention.type === "registered" ? attention.props : {};
    expect(section).toContain(`<p><span lang="en">${String(props.introduction)}</span></p>`);
  });

  it("marks the owner text of a contact form, and never its French product labels", () => {
    const form = contactFormComponent.createDefault("section_form");
    const html = renderPage(withSection(form, {}), "fr", "a-propos");
    const props = form.type === "registered" ? form.props : {};
    expect(html).not.toContain("lh-default-language-text");
    expect(html).toContain(
      `<h2 class="contact-form-title" id="section_form_title" lang="en">${String(props.title)}</h2>`,
    );
    expect(html).toContain(`<p class="contact-form-body" lang="en">${String(props.body)}</p>`);
    expect(html).toContain(`<span lang="en">${String(props.actionLabel)}</span>`);
    expect(html).toContain('>Votre nom</label>');
  });

  it("marks the owner text of a newsletter signup form, and never its French product labels", () => {
    const form = newsletterSignupComponent.createDefault("section_signup");
    const html = renderPage(withSection(form, {}), "fr", "a-propos");
    const props = form.type === "registered" ? form.props : {};
    expect(html).not.toContain("lh-default-language-text");
    expect(html).toContain(
      `<h2 class="newsletter-signup-title" id="section_signup_title" lang="en">${String(props.title)}</h2>`,
    );
    expect(html).toContain(`lang="en">${String(props.consentNote)}</p>`);
    expect(html).toContain('>Adresse courriel</label>');
  });

  it("draws no wrapper around a section that marks its own text, even with no French", () => {
    const html = renderPage(withSection(attention, {}), "fr", "a-propos");
    expect(html).not.toContain("lh-default-language-text");
    expect(sectionMarkup(html, attentionId)).toContain('<span lang="en">');
  });
});

describe("a page of a single-language site", () => {
  it("draws no language switch and no language mark", () => {
    const html = renderToStaticMarkup(
      <SiteRenderer
        definition={referenceSiteDefinition}
        page={referenceSiteDefinition.pages[0]!}
      />,
    );
    expect(html).not.toContain("lh-language-switch");
    expect(html).not.toContain(" lang=");
    expect(html).not.toContain("hrefLang");
  });
});

function homeSection(type: PageSection["type"]): PageSection {
  return referenceSiteDefinition.pages[0]!.sections.find(
    (section) => section.type === type,
  )!;
}

function homeHero() {
  const hero = homeSection("hero");
  if (hero.type !== "hero") throw new Error("no_hero");
  return hero;
}

/** A public post with the given id, web address and images. */
function publicPost(
  uuid: string,
  slug: string,
  images: Pick<BlogPost, "mainImage"> & Readonly<{ shareImage: BlogPost["seo"]["shareImage"] }>,
): BlogPost {
  return {
    id: createBlogPostId(uuid),
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: `Post ${slug}`,
    excerpt: `Summary of ${slug}.`,
    seo: { title: "", description: "", keywords: [], shareImage: images.shareImage },
    mainImage: images.mainImage,
    body: createRichTextDocumentFromPlainText("Body."),
  };
}

/**
 * The two-language site with three public posts: `english-only` has no
 * French text and a share image; `translated` has a French title, summary
 * and share image description; `main-image` has only a main image, whose
 * description has no French text.
 */
function siteWithPosts(): SiteDefinition {
  const englishOnly = publicPost("00000000-0000-4000-8000-000000000101", "english-only", {
    shareImage: { url: "/foundry-workshop.svg", alt: "A workbench" },
    mainImage: null,
  });
  const translated = publicPost("00000000-0000-4000-8000-000000000102", "translated", {
    shareImage: { url: "/foundry-gathering.svg", alt: "A meeting" },
    mainImage: null,
  });
  const mainImageOnly = publicPost("00000000-0000-4000-8000-000000000103", "main-image", {
    shareImage: null,
    mainImage: { url: "/foundry-workshop.svg", alt: "A bench" },
  });
  const base = twoLanguageSite();
  let site: SiteDefinition = {
    ...base,
    blog: { ...base.blog, posts: [englishOnly, translated, mainImageOnly] },
  };
  site = setTranslation(site, "fr", `${translated.id}.title`, "Article traduit");
  site = setTranslation(site, "fr", `${translated.id}.excerpt`, "Résumé traduit.");
  site = setTranslation(site, "fr", `${translated.id}.seo.shareImage.alt`, "Une réunion");
  return site;
}

/** The markup of the post card whose link ends in `/blog/<slug>`. */
function postCard(html: string, slug: string): string {
  const link = html.indexOf(`/blog/${slug}"`);
  if (link === -1) throw new Error(`no_post_card:${slug}`);
  const start = html.lastIndexOf("<li", link);
  return html.slice(start, html.indexOf("</li>", link) + 5);
}

describe("the post cards on a home page in a language other than the default", () => {
  it("marks each missing translation of a post with the default language", () => {
    const card = postCard(renderPage(siteWithPosts(), "fr", ""), "english-only");
    expect(card).toContain('alt="A workbench"');
    expect(card).toMatch(/<img[^>]*lang="en"/);
    expect(card).toContain('<span lang="en">Post english-only</span>');
    expect(card).toContain('<p lang="en">Summary of english-only.</p>');
  });

  it("puts no language mark on a translated post text", () => {
    const card = postCard(renderPage(siteWithPosts(), "fr", ""), "translated");
    expect(card).toContain("Article traduit");
    expect(card).toContain("<p>Résumé traduit.</p>");
    expect(card).toContain('alt="Une réunion"');
    expect(card).not.toMatch(/<img[^>]*lang=/);
    expect(card).not.toContain('<span lang="en">Article traduit');
  });

  it("marks a main image description with the default language when French has no translation of it", () => {
    // The post has no share image, so its card shows the main image.
    const card = postCard(renderPage(siteWithPosts(), "fr", ""), "main-image");
    expect(card).toMatch(/<img[^>]*alt="A bench"[^>]*lang="en"|<img[^>]*lang="en"[^>]*alt="A bench"/);
  });

  it("shows the French main image description with no language mark (#374)", () => {
    const site = siteWithPosts();
    const mainImagePost = site.blog.posts.find(({ slug }) => slug === "main-image")!;
    const translated = setTranslation(
      site,
      "fr",
      `${mainImagePost.id}.mainImage.alt`,
      "Un établi",
    );
    const card = postCard(renderPage(translated, "fr", ""), "main-image");
    expect(card).toContain('alt="Un établi"');
    expect(card).not.toContain("A bench");
    expect(card).not.toMatch(/<img[^>]*lang=/);
  });

  it("shows the default main image description, marked, after a new picture replaces a removed one (#374)", () => {
    const site = siteWithPosts();
    const mainImagePost = site.blog.posts.find(({ slug }) => slug === "main-image")!;
    const withFrench = setTranslation(
      site,
      "fr",
      `${mainImagePost.id}.mainImage.alt`,
      "Un établi",
    );
    // The picture is taken out with the French description left in place, as
    // stored content can hold it. Then the composer's save adds a new picture.
    const pictureGone: SiteDefinition = {
      ...withFrench,
      blog: {
        ...withFrench.blog,
        posts: withFrench.blog.posts.map((candidate) =>
          candidate.id === mainImagePost.id ? { ...candidate, mainImage: null } : candidate,
        ),
      },
    };
    const { id: _id, revision: _revision, collectionState: _state, targetVisibility: _visibility, ...content } =
      pictureGone.blog.posts.find(({ id }) => id === mainImagePost.id)!;
    const newPicture = editBlogPostDefinition(
      pictureGone,
      pictureGone.site.id,
      mainImagePost.id,
      { ...content, mainImage: { url: "/foundry-gathering.svg", alt: "A meeting room" } },
    );
    const card = postCard(renderPage(newPicture, "fr", ""), "main-image");
    expect(card).not.toContain("Un établi");
    expect(card).toMatch(
      /<img[^>]*alt="A meeting room"[^>]*lang="en"|<img[^>]*lang="en"[^>]*alt="A meeting room"/,
    );
  });

  it("sends a post link to the post in the page language (#302)", () => {
    const card = postCard(renderPage(siteWithPosts(), "fr", ""), "translated");
    expect(card).toContain('<a href="/fr/blog/translated">Article traduit</a>');
  });

  it("uses the post's French web address and the French blog word in its link (#302)", () => {
    const site = siteWithPosts();
    const translated = site.blog.posts.find(({ slug }) => slug === "translated")!;
    const withSlug = setTranslation(site, "fr", `${translated.id}.slug`, "article-traduit");
    const withWord: SiteDefinition = {
      ...withSlug,
      site: {
        ...withSlug.site,
        languages: { ...withSlug.site.languages, blogWords: { fr: "blogue" } },
      },
    };
    const html = renderPage(withWord, "fr", "");
    expect(html).toContain('<a href="/fr/blogue/article-traduit">Article traduit</a>');
  });

  it("lists only the posts shown in the page language (#302)", () => {
    const site = siteWithPosts();
    const englishOnly: SiteDefinition = {
      ...site,
      blog: {
        ...site.blog,
        posts: site.blog.posts.map((post) =>
          post.slug === "english-only" ? { ...post, languages: ["en"] } : post,
        ),
      },
    };
    expect(renderPage(englishOnly, "fr", "")).not.toContain("english-only");
    expect(renderPage(englishOnly, "en", "")).toContain('href="/en/blog/english-only"');
  });

  it("draws the post cards of the default language with no mark", () => {
    const html = renderPage(siteWithPosts(), "en", "");
    const card = postCard(html, "english-only");
    expect(card).not.toContain("lang=");
    expect(card).toContain('<a href="/en/blog/english-only">Post english-only</a>');
  });
});
