import type { SiteDefinition } from "./index";

/** The word of the blog addresses in a language that has no word of its own. */
export const defaultBlogWord = "blog";

/**
 * The word of the blog addresses in `language`: `/<language>/<word>/<slug>`
 * on a `prefixed` site (decision 5, ADR-0064). A `single` site always serves
 * `/blog`, so it does not read this.
 */
export function blogWord(definition: SiteDefinition, language: string): string {
  return definition.site.languages.blogWords?.[language] ?? defaultBlogWord;
}

function refuse(code: string): never {
  throw new TypeError(code);
}

/**
 * The checks on `site.languages.blogWords` that JSON Schema cannot make.
 *
 * - Each language is a site language.
 * - No word is a site language tag, compared without case, because a tag is
 *   the first path segment of a language address.
 * - No word is the web address of a page in its own language, because both
 *   would be `/<language>/<word>`. Two languages may share a word.
 *
 * `pageSlugsIn` gives the web addresses of the pages shown in a language.
 * Every site runs these checks, so a saved word stays valid when the owner
 * turns on language addresses later.
 */
export function assertBlogWordsValid(
  definition: SiteDefinition,
  pageSlugsIn: (language: string) => ReadonlySet<string>,
): void {
  const { available, blogWords } = definition.site.languages;
  if (blogWords === undefined) return;
  const tags = new Set(available.map((tag) => tag.toLowerCase()));
  for (const [language, word] of Object.entries(blogWords)) {
    if (!available.includes(language)) refuse("site_language_unknown");
    if (tags.has(word.toLowerCase())) refuse("site_blog_word_language");
    if (pageSlugsIn(language).has(word)) refuse("site_blog_word_page");
  }
}

/**
 * The address of the blog index in `language`. A `single` site has one blog,
 * at `/blog`. A `prefixed` site has one in each language, at
 * `/<language>/<word>`, with no trailing slash, the same as a page at
 * `/<language>/<slug>` (ADR-0061, ADR-0064).
 */
export function blogIndexPath(
  definition: SiteDefinition,
  language: string,
): `/${string}` {
  return definition.site.languages.addressMode === "prefixed"
    ? `/${language}/${blogWord(definition, language)}`
    : "/blog";
}

/**
 * The address of a post in `language`, with `slug`, its web address in that
 * language: `/blog/<slug>` on a `single` site, else
 * `/<language>/<word>/<slug>`.
 */
export function blogPostPath(
  definition: SiteDefinition,
  language: string,
  slug: string,
): `/${string}` {
  return `${blogIndexPath(definition, language)}/${slug}`;
}
