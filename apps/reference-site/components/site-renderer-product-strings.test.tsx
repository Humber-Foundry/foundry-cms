import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  contactFormComponent,
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  installedPageComponentRegistry,
  newsletterSignupComponent,
} from "@/foundry/page-components";
import { shippedProductStrings } from "@/src/product-strings";
import { publicLanguageContext, publicLanguagePage } from "@/src/public-language";
import {
  siteNameFrench,
  twoLanguageSite,
  untranslatedTwoLanguageSite,
} from "@/src/test-support/two-language-site";

import { SiteRenderer } from "./site-renderer";

const en = shippedProductStrings.en;

/**
 * The two-language fixture with German added, with a post, and with a
 * contact form and a newsletter signup form on the home page. The product
 * ships no German strings, so a German page shows the English ones.
 */
function siteWithGerman(): SiteDefinition {
  const base = untranslatedTwoLanguageSite();
  return {
    ...base,
    site: {
      ...base.site,
      languages: { ...base.site.languages, available: ["en", "fr", "de"] },
    },
    pages: base.pages.map((page) =>
      page.slug === ""
        ? {
            ...page,
            sections: [
              ...page.sections,
              contactFormComponent.createDefault("section_form"),
              newsletterSignupComponent.createDefault("section_signup"),
            ],
          }
        : page,
    ),
    blog: {
      ...base.blog,
      posts: [
        {
          id: createBlogPostId("00000000-0000-4000-8000-000000000297"),
          revision: 1,
          collectionState: "active",
          targetVisibility: "public",
          slug: "hello",
          title: "Hello",
          excerpt: "A first post.",
          seo: { title: "", description: "", keywords: [], shareImage: null },
          mainImage: null,
          body: createRichTextDocumentFromPlainText("Body."),
        },
      ],
    },
  };
}

function renderPage(definition: SiteDefinition, language: string, slug: string): string {
  const found = publicLanguagePage(definition, language, slug, installedPageComponentRegistry);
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Checks that `text` is on the page, and that the element right around each
 * occurrence carries `lang="en"`.
 */
function expectMarkedEnglish(html: string, text: string) {
  const shown = html.match(new RegExp(`>${escapeRegExp(text)}<`, "gu")) ?? [];
  const marked =
    html.match(new RegExp(`<[^<>]* lang="en"[^<>]*>${escapeRegExp(text)}<`, "gu")) ?? [];
  expect(shown.length, text).toBeGreaterThan(0);
  expect(marked.length, text).toBe(shown.length);
}

/**
 * Checks that an element is named by the hidden element `id`, which holds
 * `text` and carries `lang="en"`. An `aria-label` cannot carry `lang`.
 */
function expectEnglishName(html: string, id: string, text: string) {
  expect(html).toContain(`aria-labelledby="${id}"`);
  expect(html).toContain(`<span id="${id}" hidden="" lang="en">${text}</span>`);
  expect(html).not.toContain(`aria-label="${text}"`);
}

describe("the product strings on a page whose language the product does not ship", () => {
  it("marks each English product string of the header with lang=\"en\"", () => {
    const html = renderPage(siteWithGerman(), "de", "");
    expectMarkedEnglish(html, en.siteShell.skipToContent);
    expectMarkedEnglish(html, en.siteShell.blogLink);
    expectEnglishName(html, "lh-primary-navigation-label", en.siteShell.primaryNavigation);
    expectEnglishName(html, "lh-language-switch-label", en.siteShell.languageSwitch);
  });

  it("marks the English headings of the post list", () => {
    const html = renderPage(siteWithGerman(), "de", "");
    expectMarkedEnglish(html, en.siteRenderer.latestPostsEyebrow);
    expectMarkedEnglish(html, en.siteRenderer.latestPostsTitle);
  });

  it("marks the English labels and notes of the contact form", () => {
    const html = renderPage(siteWithGerman(), "de", "");
    expectMarkedEnglish(html, en.contactForm.nameLabel);
    expectMarkedEnglish(html, en.contactForm.messageLabel);
    expectMarkedEnglish(html, en.contactForm.privacyNote);
    expectMarkedEnglish(html, en.contactForm.needsJavaScript);
  });

  it("marks the English labels and notes of the newsletter signup form", () => {
    const html = renderPage(siteWithGerman(), "de", "");
    // Both forms show the same email label.
    expectMarkedEnglish(html, en.newsletterSignup.emailLabel);
    expectMarkedEnglish(html, en.newsletterSignup.needsJavaScript);
  });

  it("names a proof section with its English label, marked", () => {
    const html = renderPage(siteWithGerman(), "de", "about");
    expectEnglishName(html, "section_about_intro_label", en.proofSection.label);
  });

  it("puts no product-string mark on a page whose language the product ships", () => {
    const html = renderPage(siteWithGerman(), "fr", "");
    const fr = shippedProductStrings.fr;
    expect(html).toContain(
      `<a class="lh-skip-link" href="#main-content">${fr.siteShell.skipToContent}</a>`,
    );
    expect(html).toContain(`<nav aria-label="${fr.siteShell.primaryNavigation}">`);
    expect(html).toContain(`<nav class="lh-language-switch" aria-label="${fr.siteShell.languageSwitch}">`);
    expect(html).toContain(`<h2 id="blog_index_title">${fr.siteRenderer.latestPostsTitle}</h2>`);
    expect(html).not.toContain("lh-primary-navigation-label");
    expect(html).not.toContain("lh-language-switch-label");
    expect(html).not.toMatch(/<(label|p)[^>]* lang="en"[^>]*>(Votre nom|Adresse courriel|Nous utilisons)/u);
  });
});

describe("the name of the wordmark link on a page in another language", () => {
  const siteName = untranslatedTwoLanguageSite().site.name;

  it("keeps the language mark of an untranslated site name", () => {
    const html = renderPage(untranslatedTwoLanguageSite(), "fr", "");
    expect(html).toContain(
      '<a class="lh-wordmark" href="/fr/" aria-labelledby="lh-home-link-label-1 lh-home-link-label-2">',
    );
    expect(html).toContain(
      `<span id="lh-home-link-label-1" hidden="" lang="en">${siteName}</span>`,
    );
    expect(html).toContain('<span id="lh-home-link-label-2" hidden="">– page d’accueil</span>');
    expect(html).not.toContain(`aria-label="${siteName} – page d’accueil"`);
  });

  it("keeps a plain aria-label when the site name is translated", () => {
    const html = renderPage(twoLanguageSite(), "fr", "");
    expect(html).toContain(
      `<a class="lh-wordmark" href="/fr/" aria-label="${siteNameFrench} – page d’accueil">`,
    );
  });

  it("marks both parts of the name on a page whose language the product does not ship", () => {
    const html = renderPage(siteWithGerman(), "de", "");
    expect(html).toContain(
      `<span id="lh-home-link-label-1" hidden="" lang="en">${siteName}</span>`,
    );
    expect(html).toContain('<span id="lh-home-link-label-2" hidden="" lang="en">home</span>');
  });
});
