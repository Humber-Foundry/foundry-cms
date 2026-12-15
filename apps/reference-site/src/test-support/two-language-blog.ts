import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { twoLanguageSite } from "./two-language-site";

/**
 * The two-language site with a blog, for issue #302. The French text is
 * written into the definition here, not through an editor.
 */
export const translatedId = createBlogPostId("00000000-0000-4000-8000-000000000201");
export const englishOnlyId = createBlogPostId("00000000-0000-4000-8000-000000000202");
export const untranslatedId = createBlogPostId("00000000-0000-4000-8000-000000000203");

function post(id: BlogPost["id"], slug: string, extra: Partial<BlogPost> = {}): BlogPost {
  return {
    id,
    revision: 1,
    collectionState: "active",
    targetVisibility: "public",
    slug,
    title: `Post ${slug}`,
    excerpt: `Summary of ${slug}.`,
    seo: { title: "", description: "", keywords: [], shareImage: null },
    mainImage: { url: "/foundry-workshop.svg", alt: "A workbench" },
    body: createRichTextDocumentFromPlainText(`Body of ${slug}.`),
    ...extra,
  };
}

/**
 * Three public posts: `translated` has French text and a French web address,
 * `english-only` is shown in English only, and `untranslated` is shown in
 * French with no French text. The French blog word is `blogue`.
 */
export function siteWithBlog(): SiteDefinition {
  const base = twoLanguageSite();
  let site: SiteDefinition = {
    ...base,
    site: {
      ...base.site,
      languages: { ...base.site.languages, blogWords: { fr: "blogue" } },
    },
    blog: {
      ...base.blog,
      posts: [
        post(translatedId, "open-day"),
        post(englishOnlyId, "english-only", { languages: ["en"] }),
        post(untranslatedId, "untranslated"),
      ],
    },
  };
  for (const [field, value] of [
    ["slug", "portes-ouvertes"],
    ["title", "Journée portes ouvertes"],
    ["excerpt", "Ce qui vous attend."],
    ["mainImage.alt", "Un établi"],
  ] as const) {
    site = setTranslation(site, "fr", `${translatedId}.${field}`, value);
  }
  site = setTranslation(
    site,
    "fr",
    `${translatedId}.body`,
    createRichTextDocumentFromPlainText("Les portes ouvrent à dix heures."),
  );
  return site;
}
