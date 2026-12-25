import type { Metadata } from "next";

import {
  absoluteSiteUrl,
  blogIndexPath,
  blogPostPath,
  findPageById,
  fullBlogPostDate,
  homePage,
  homePageSlug,
  isShownInLanguage,
  languagePagePath,
  languageSeoView,
  languageView,
  listTranslatableSiteFields,
  pageFieldPath,
  postMainImageAltPath,
  parseSiteHref,
  resolveBlogIndexSeo,
  resolveBlogPostSeo,
  resolvePageSeo,
  resolveSiteHref,
  type BlogPost,
  type PageComponentRegistry,
  type PageHrefBuilder,
  type ResolvedSeo,
  type SeoShareImage,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
  isRecentPostsSection,
} from "@humber-foundry/site-definition";

import {
  productStringMarks,
  productStringsFor,
  type ProductStrings,
} from "./product-strings";
import { shareImages } from "./public-metadata";
import { findPublicPage } from "./public-page";
import { languagesDefaultFirst } from "./site-languages";

/**
 * The public pages of a `prefixed` site: `/<lang>/` and `/<lang>/<slug>`.
 * See ADR-0053 and ADR-0061.
 *
 * Every function here takes the stored Site Definition, with every language
 * in it. Each one makes the language view it needs (ADR-0052 section 5), so a
 * page is drawn from the text of its own language. Each one also takes the
 * installation's component registry, so the text of registered sections is
 * translated too (ADR-0061).
 */

/**
 * The name of a language, written in that language, with a capital first
 * letter: "English", "Français". The language switch and the mark on a link
 * to a page in another language show it. A tag that the runtime cannot name
 * is shown as the tag.
 */
export function languageName(language: string): string {
  let name = language;
  try {
    name = new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
  } catch {
    // An unusual tag: show it as written.
  }
  return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
}

// The package holds the address rule, so the build message uses it too (#546).
export { languagePagePath };

/** Where a link goes, and the language of the page it opens. */
export type LanguageLinkTarget = Readonly<{ href: string; language: string }>;

/**
 * Where the links of a language page go. The public site uses
 * `publicLanguageAddresses`. The revision preview gives its own, so a link
 * inside the preview stays inside it and never opens a public address
 * (ADR-0029, #301).
 */
export type LanguageAddresses = Readonly<{
  /** The address of the page with web address `slug` in `language`. */
  page(language: string, slug: string): string;
  /** The Blog link of a page in `language`. */
  blog(definition: SiteDefinition, language: string): LanguageLinkTarget;
  /**
   * The link to the post `postId` from a page in `language`, or `null` when
   * no address shows the post.
   */
  post(
    definition: SiteDefinition,
    language: string,
    postId: string,
  ): LanguageLinkTarget | null;
}>;

/**
 * The addresses of the public site: `/<lang>/<slug>` for a page, and the
 * blog of each language at its blog word (#302, ADR-0065). The Blog link
 * opens the blog index in the page language. A post link opens the post in
 * the page language. A post that is not shown in the page language opens in
 * the default language, or in the first site language that shows it.
 */
export const publicLanguageAddresses: LanguageAddresses = Object.freeze({
  page: languagePagePath,
  blog: (definition: SiteDefinition, language: string) => ({
    href: blogIndexPath(definition, language),
    language,
  }),
  post(definition: SiteDefinition, language: string, postId: string) {
    const languages = definition.site.languages;
    for (const candidate of [language, ...languagesDefaultFirst(languages)]) {
      const slug = postSlugInLanguage(definition, candidate, postId);
      if (slug === null) continue;
      return { href: blogPostPath(definition, candidate, slug), language: candidate };
    }
    return null;
  },
});

/** A link that may go to a page in another language (spec #291 decision 8). */
export type PublicLink = Readonly<{
  href: string;
  /** The language of the target page, when it is not the page language. */
  hreflang?: string;
  /** The name of that language, in that language. */
  languageName?: string;
}>;

/** One language in the language switch. */
export type LanguageSwitchLink = Readonly<{
  language: string;
  href: string;
  name: string;
  /** True for the language of the page being drawn. */
  current: boolean;
}>;

/**
 * What a public page in one language needs to draw its links and to mark
 * its default-language text. `SiteRenderer` passes it to the header and to
 * every section.
 */
export type PublicLanguageContext = Readonly<{
  language: string;
  homeHref: string;
  pageHref: PageHrefBuilder;
  /**
   * The Blog link. On the public site it is the blog index in the page
   * language (#302). The preview keeps its own blog link (ADR-0064).
   */
  blog: PublicLink;
  /**
   * The link to one post. On the public site it is the post's address in the
   * page language, `/<lang>/<blog word>/<slug in that language>` (#302). A
   * post that is not shown in the page language links to its address in the
   * default language, or in the first site language that shows it, and says
   * which language, as a page does (decision 8). The preview keeps its own
   * post route, in the default language (ADR-0064).
   */
  postLink(postId: string): PublicLink;
  /**
   * The default-language text of the page, or `null` in the default
   * language, where no text is marked (spec #291 section 5.2):
   * - `language` — the default language;
   * - `paths` — the field paths that show default-language text;
   * - `defaultLanguageSections` — the registered sections whose every text
   *   shows default-language text, by `pageFieldPath(page, sectionId)`. A section
   *   whose component does not mark its own text is wrapped in the default
   *   language only when it is here (ADR-0061).
   */
  defaultText: Readonly<{
    language: string;
    paths: ReadonlySet<string>;
    defaultLanguageSections: ReadonlySet<string>;
  }> | null;
  /**
   * The address of a page that is not shown in this language: its page in
   * the default language, or in the first site language that shows it.
   * `null` when no language shows it.
   */
  pageInOtherLanguage(pageId: string): PublicLink | null;
  switchLinks: ReadonlyArray<LanguageSwitchLink>;
  /**
   * True when the stored page has a Recent posts section, also one hidden
   * in this language. The language view leaves a hidden section out, so the
   * home page reads this to draw no second post list (#272).
   */
  pageHasRecentPosts: boolean;
}>;

/** The slug of a post in one language, or `null` when it is not shown there. */
function postSlugInLanguage(
  definition: SiteDefinition,
  language: string,
  postId: string,
): string | null {
  const post = languageView(definition, language).definition.blog.posts.find(
    ({ id }) => id === postId,
  );
  return post?.slug ?? null;
}

/** The slug of a page in one language, or `null` when it is not shown there. */
function slugInLanguage(
  definition: SiteDefinition,
  language: string,
  pageId: string,
): string | null {
  // A web address is never registered text, so the view needs no registry.
  const page = findPageById(languageView(definition, language).definition, pageId);
  return page?.slug ?? null;
}

/**
 * The page at `/<language>/<slug>`, drawn from the language view of
 * `language`, or `null` when no page shown in that language has that web
 * address. The empty slug names the home page.
 */
export function publicLanguagePage(
  definition: SiteDefinition,
  language: string,
  slug: string,
  pageComponents?: PageComponentRegistry,
): Readonly<{ definition: SiteDefinition; page: SitePage }> | null {
  const view = languageView(definition, language, pageComponents).definition;
  if (slug === homePageSlug) {
    const home = view.pages.find((page) => page.slug === homePageSlug);
    return home === undefined ? null : { definition: view, page: home };
  }
  const page = findPublicPage(definition, slug, language, pageComponents);
  return page === null ? null : { definition: view, page };
}

/**
 * What a language page route draws: the page at `/<language>/<slug>` with
 * the language and its public language context, or `null` when no page shown
 * in that language has that web address. The empty slug names the home page.
 */
export function publicLanguageRoutePage(
  definition: SiteDefinition,
  language: string,
  slug: string,
  pageComponents?: PageComponentRegistry,
  addresses: LanguageAddresses = publicLanguageAddresses,
): Readonly<{
  definition: SiteDefinition;
  page: SitePage;
  language: string;
  publicLanguage: PublicLanguageContext;
}> | null {
  const found = publicLanguagePage(definition, language, slug, pageComponents);
  if (found === null) return null;
  return {
    ...found,
    language,
    publicLanguage: publicLanguageContext(
      definition,
      language,
      found.page.id,
      pageComponents,
      addresses,
    ),
  };
}

/** The links of the page `pageId` in `language`. */
export function publicLanguageContext(
  definition: SiteDefinition,
  language: string,
  pageId: string,
  pageComponents?: PageComponentRegistry,
  addresses: LanguageAddresses = publicLanguageAddresses,
): PublicLanguageContext {
  const languages = definition.site.languages;
  const view = languageView(definition, language, pageComponents);
  const inLanguage = (target: string): Omit<PublicLink, "href"> =>
    target === language
      ? {}
      : { hreflang: target, languageName: languageName(target) };
  const linkTo = (target: LanguageLinkTarget): PublicLink => ({
    href: target.href,
    ...inLanguage(target.language),
  });
  return {
    language,
    homeHref: addresses.page(language, homePageSlug),
    pageHref: (page) => addresses.page(language, page.slug),
    blog: linkTo(addresses.blog(definition, language)),
    postLink(postId) {
      const post = definition.blog.posts.find(({ id }) => id === postId);
      if (post === undefined) throw new Error(`post_not_found:${postId}`);
      const target = addresses.post(definition, language, postId);
      if (target === null) throw new Error(`post_not_shown:${postId}`);
      return linkTo(target);
    },
    defaultText:
      language === languages.default
        ? null
        : {
            language: languages.default,
            paths: view.defaultTextPaths,
            defaultLanguageSections: untranslatedRegisteredSections(
              view.definition,
              view.defaultTextPaths,
              pageComponents,
            ),
          },
    pageHasRecentPosts: (findPageById(definition, pageId)?.sections ?? []).some(isRecentPostsSection),
    pageInOtherLanguage(targetId) {
      const target = findPageById(definition, targetId);
      if (target === undefined) return null;
      for (const candidate of languagesDefaultFirst(languages)) {
        if (!isShownInLanguage(target, candidate)) continue;
        const slug = slugInLanguage(definition, candidate, targetId);
        if (slug === null) continue;
        return { href: addresses.page(candidate, slug), ...inLanguage(candidate) };
      }
      return null;
    },
    switchLinks: languages.available.map((candidate) => {
      const slug = slugInLanguage(definition, candidate, pageId);
      return {
        language: candidate,
        href: addresses.page(candidate, slug ?? homePageSlug),
        name: languageName(candidate),
        current: candidate === language,
      };
    }),
  };
}

/**
 * The links of a blog page in `language`: the blog index when `postId` is
 * `null`, else the post. They are the links of the home page in that
 * language, with a language switch that opens the same blog page in each
 * language. A post that is not shown in a language switches to that
 * language's blog index (#302, as ADR-0061 section 3 does for a page).
 */
function publicBlogLanguageContext(
  definition: SiteDefinition,
  language: string,
  postId: string | null,
): PublicLanguageContext {
  const links = publicLanguageContext(definition, language, homePage(definition).id);
  return {
    ...links,
    switchLinks: definition.site.languages.available.map((candidate) => {
      const slug = postId === null ? null : postSlugInLanguage(definition, candidate, postId);
      return {
        language: candidate,
        href:
          slug === null
            ? blogIndexPath(definition, candidate)
            : blogPostPath(definition, candidate, slug),
        name: languageName(candidate),
        current: candidate === language,
      };
    }),
  };
}

/**
 * What the blog index route of `language` draws at `/<language>/<blog word>`:
 * the language view and the page's links, or `null` when the site does not
 * have that language (#302).
 */
export function publicLanguageBlogIndex(
  definition: SiteDefinition,
  language: string,
): Readonly<{ definition: SiteDefinition; publicLanguage: PublicLanguageContext }> | null {
  if (!definition.site.languages.available.includes(language)) return null;
  return {
    definition: languageView(definition, language).definition,
    publicLanguage: publicBlogLanguageContext(definition, language, null),
  };
}

/**
 * What the post route of `language` draws at
 * `/<language>/<blog word>/<slug>`: the stored post whose web address in
 * that language is `slug`, and the page's links. `null` when no public post
 * shown in that language has that web address (#302).
 */
export function publicLanguageBlogPost(
  definition: SiteDefinition,
  language: string,
  slug: string,
): Readonly<{ post: BlogPost; publicLanguage: PublicLanguageContext }> | null {
  if (!definition.site.languages.available.includes(language)) return null;
  const shown = languageView(definition, language).definition.blog.posts.find(
    (candidate) => candidate.slug === slug && candidate.targetVisibility === "public",
  );
  const post = definition.blog.posts.find(({ id }) => id === shown?.id);
  if (post === undefined) return null;
  return {
    post,
    publicLanguage: publicBlogLanguageContext(definition, language, post.id),
  };
}

/**
 * The registered sections whose every text field shows default-language
 * text, by `pageFieldPath(page, sectionId)`. A blank field shows no text, so
 * it does not count. A section with no text at all is not here, because it
 * has nothing to mark.
 */
function untranslatedRegisteredSections(
  view: SiteDefinition,
  defaultTextPaths: ReadonlySet<string>,
  pageComponents: PageComponentRegistry | undefined,
): ReadonlySet<string> {
  const found = new Set<string>();
  if (pageComponents === undefined) return found;
  const fields = listTranslatableSiteFields(view, pageComponents);
  for (const page of view.pages) {
    for (const section of page.sections) {
      if (section.type !== "registered") continue;
      const key = pageFieldPath(page, section.id);
      const own = fields.filter(({ path }) => path.startsWith(`${key}.props.`));
      const shown = own.filter((field) =>
        typeof field.value === "string"
          ? field.value.trim() !== ""
          : field.value.children.length > 0,
      );
      if (shown.length > 0 && shown.every(({ path }) => defaultTextPaths.has(path))) {
        found.add(key);
      }
    }
  }
  return found;
}

/**
 * The language to mark one text with: the default language when the field
 * at `fieldPath` shows default-language text on this page, else `undefined`
 * (the text is in the page language).
 */
export function defaultTextLanguage(
  publicLanguage: PublicLanguageContext | undefined,
  fieldPath: string,
): string | undefined {
  const defaultText = publicLanguage?.defaultText;
  return defaultText?.paths.has(fieldPath) ? defaultText.language : undefined;
}

/**
 * The language of each text of a post card that is not in the page
 * language: the default language, for a missing translation (ADR-0061).
 * Empty on a page in the default language.
 *
 * `thumbnail` is the image the card shows (`blogPostThumbnail`): the share
 * image, or the main image when the post has no share image. Both
 * descriptions are translatable (#374), so each is marked only when it has
 * no translation.
 */
export function postCardTextLanguages(
  publicLanguage: PublicLanguageContext,
  post: BlogPost,
  thumbnail: SeoShareImage | null,
): Readonly<{ title?: string; excerpt?: string; imageAlt?: string }> {
  const { defaultText } = publicLanguage;
  if (defaultText === null) return {};
  const imageAlt =
    thumbnail === null
      ? undefined
      : defaultTextLanguage(
          publicLanguage,
          thumbnail === post.seo.shareImage
            ? `${post.id}.seo.shareImage.alt`
            : postMainImageAltPath(post.id),
        );
  return {
    title: defaultTextLanguage(publicLanguage, `${post.id}.title`),
    excerpt: defaultTextLanguage(publicLanguage, `${post.id}.excerpt`),
    imageAlt,
  };
}

/**
 * The address a stored link resolves to on a public page.
 *
 * With no `publicLanguage` (a `single` site, a preview), it is
 * `resolveSiteHref` alone. On a language page, a link to a page that is not
 * shown in the page language goes to that page in the default language, or
 * in the first language that shows it, and says which language (spec #291 decision 8).
 * The Blog link goes to the default-language blog in the same way.
 */
export function resolvePublicLink(
  definition: SiteDefinition,
  href: SiteHref,
  context: Parameters<typeof resolveSiteHref>[2],
  publicLanguage: PublicLanguageContext | undefined,
): PublicLink {
  const resolved = { href: resolveSiteHref(definition, href, context) };
  if (publicLanguage === undefined) return resolved;
  const parsed = parseSiteHref(href);
  if (parsed.kind === "blog") return publicLanguage.blog;
  if (parsed.kind !== "page" || findPageById(definition, parsed.pageId) !== undefined) {
    return resolved;
  }
  const other = publicLanguage.pageInOtherLanguage(parsed.pageId);
  if (other === null) return resolved;
  return parsed.anchor === null
    ? other
    : { ...other, href: `${other.href}#${parsed.anchor}` };
}

/** One language on the chooser at `/`. See ADR-0061. */
export type LanguageChoice = Readonly<{
  language: string;
  href: string;
  name: string;
  /** The language the name is written in: the language, or the default one. */
  nameLanguage: string;
  /** `null` when the description is empty in this language. */
  description: string | null;
  descriptionLanguage: string;
}>;

/**
 * The chooser at `/` of a `prefixed` site (spec #291 decision 3): for each site
 * language, the site name and the site description in that language, linked
 * to the language's home page. A missing translation shows the
 * default-language text, and says so with its own language.
 */
export function languageChooser(
  definition: SiteDefinition,
  addresses: LanguageAddresses = publicLanguageAddresses,
): ReadonlyArray<LanguageChoice> {
  // The site name and description are never registered text, so the views
  // need no registry.
  const languages = definition.site.languages;
  const siteId = definition.site.id;
  return languages.available.map((language) => {
    const view = languageView(definition, language);
    const textLanguage = (path: string) =>
      view.defaultTextPaths.has(path) ? languages.default : language;
    const description = view.definition.site.description.trim();
    return {
      language,
      href: addresses.page(language, homePageSlug),
      name: view.definition.site.name,
      nameLanguage: textLanguage(`${siteId}.name`),
      description: description === "" ? null : view.definition.site.description,
      descriptionLanguage: textLanguage(`${siteId}.description`),
    };
  });
}

/**
 * The product strings of `group` that need a language mark on this page
 * (`productStringMarks`). Only a page with a language in its address marks
 * its product strings. With no `publicLanguage` the result is empty, so a
 * one-language page does not change (ADR-0061).
 */
export function pageProductStringMarks<Group extends keyof ProductStrings>(
  publicLanguage: PublicLanguageContext | undefined,
  group: Group,
): Partial<Record<keyof ProductStrings[Group], string>> {
  return publicLanguage === undefined
    ? {}
    : productStringMarks(publicLanguage.language, group);
}

/**
 * The Open Graph locale of a language: its BCP 47 tag with "_" in place of
 * "-", so `fr-CA` is `fr_CA` and `fr` stays `fr` (ADR-0062).
 */
export function openGraphLocale(language: string): string {
  return language.replaceAll("-", "_");
}

/**
 * The address of the page `pageId` in each language that shows it, in site
 * order, then `x-default`: the language chooser at `/` (spec #291 section
 * 5.4). The `hreflang` links of a page and its sitemap entries list these.
 */
export function languageAlternatePaths(
  definition: SiteDefinition,
  pageId: string,
): Readonly<Record<string, `/${string}`>> {
  const paths: Record<string, `/${string}`> = {};
  for (const language of definition.site.languages.available) {
    const slug = slugInLanguage(definition, language, pageId);
    if (slug !== null) paths[language] = languagePagePath(language, slug);
  }
  paths["x-default"] = "/";
  return paths;
}

/**
 * The canonical address and the `hreflang` links, or nothing when the site
 * has no site address (`canonical` is then `null`, see ADR-0008).
 */
function languageAddresses(
  definition: SiteDefinition,
  canonical: string | null,
  alternates: Readonly<Record<string, `/${string}`>>,
): Pick<Metadata, "metadataBase" | "alternates"> {
  if (canonical === null) return {};
  const origin = definition.site.canonicalOrigin;
  return {
    // Next resolves any relative metadata address against this base. Every
    // address here is already absolute (see `publicMetadata`).
    metadataBase: new URL(new URL(canonical).origin),
    alternates: {
      canonical,
      languages: Object.fromEntries(
        Object.entries(alternates).map(([language, alternate]) => [
          language,
          // The origin is set, because `canonical` is not `null`.
          absoluteSiteUrl(origin, alternate),
        ]),
      ),
    },
  };
}

/**
 * The head of the page `pageId` at its address in `language`. See ADR-0062.
 *
 * - The SEO fallback runs inside the language (decision 16). Text that has
 *   no translation counts as blank, so no meta tag shows default-language
 *   text. A tag with no text in the language is left out.
 * - A page always has a title. On the home page it is the SEO title, then
 *   the site name, then the home page name. On another page it is the SEO
 *   title, then the page name with the site name, then the site name. Each
 *   one counts only when it is in the language. With no text in the
 *   language at all, the title is the name of the language, in that
 *   language. `og:title` and `twitter:title` are the same text.
 * - The description is `null` when it is left out, so the English
 *   description of the root layout does not show.
 * - The canonical address is the page's own address in `language`. The
 *   `hreflang` links list every language that shows the page, plus
 *   `x-default`. Both need the site address (ADR-0008).
 * - `og:locale` names `language`, and `og:locale:alternate` the other
 *   languages of the page.
 */
export function languagePageMetadata(
  definition: SiteDefinition,
  language: string,
  pageId: string,
  pageComponents?: PageComponentRegistry,
): Metadata {
  const view = languageSeoView(definition, language, pageComponents);
  const page = findPageById(view, pageId);
  if (page === undefined) throw new Error(`page_not_found:${pageId}`);
  const seo = resolvePageSeo(view, page, languagePagePath(language, page.slug));
  // On the home page, `resolvePageSeo` tries only the site name, so the home
  // page name in the language comes next.
  const homeName = page.slug === homePageSlug ? page.title.trim() : "";
  return languageHead(definition, view, language, {
    seo: { ...seo, title: seo.title || homeName },
    alternates: languageAlternatePaths(definition, pageId),
    kind: "website",
  });
}

/**
 * The address of the blog index in each language, in site order, then
 * `x-default`: the language chooser at `/` (#302).
 */
function blogIndexAlternatePaths(
  definition: SiteDefinition,
): Readonly<Record<string, `/${string}`>> {
  const paths: Record<string, `/${string}`> = {};
  for (const language of definition.site.languages.available) {
    paths[language] = blogIndexPath(definition, language);
  }
  paths["x-default"] = "/";
  return paths;
}

/**
 * The address of the post `postId` in each language that shows it, in site
 * order, then `x-default`: the language chooser at `/` (#302).
 */
function blogPostAlternatePaths(
  definition: SiteDefinition,
  postId: string,
): Readonly<Record<string, `/${string}`>> {
  const paths: Record<string, `/${string}`> = {};
  for (const language of definition.site.languages.available) {
    const slug = postSlugInLanguage(definition, language, postId);
    if (slug !== null) paths[language] = blogPostPath(definition, language, slug);
  }
  paths["x-default"] = "/";
  return paths;
}

/**
 * The head of the blog index at `/<language>/<blog word>`. It follows the
 * rules of `languagePageMetadata`. Its heading is the blog index title in
 * `language` from the product strings (#302, ADR-0065).
 */
export function languageBlogIndexMetadata(
  definition: SiteDefinition,
  language: string,
): Metadata {
  const view = languageSeoView(definition, language);
  return languageHead(definition, view, language, {
    seo: resolveBlogIndexSeo(
      view,
      blogIndexPath(definition, language),
      productStringsFor(language).blogIndex.title,
    ),
    alternates: blogIndexAlternatePaths(definition),
    kind: "website",
  });
}

/**
 * The head of the post `postId` at `/<language>/<blog word>/<slug>`. It
 * follows the rules of `languagePageMetadata`. The share image falls back to
 * the main image, with its description in `language` (#302, ADR-0065).
 */
export function languageBlogPostMetadata(
  definition: SiteDefinition,
  language: string,
  postId: string,
): Metadata {
  const view = languageSeoView(definition, language);
  const post = view.blog.posts.find(({ id }) => id === postId);
  if (post === undefined) throw new Error(`post_not_found:${postId}`);
  return languageHead(definition, view, language, {
    seo: resolveBlogPostSeo(view, post, blogPostPath(definition, language, post.slug)),
    alternates: blogPostAlternatePaths(definition, postId),
    kind: "article",
    // `article:published_time` needs a full date (ADR-0077).
    publishedTime: fullBlogPostDate(post.publishedOn),
  });
}

/**
 * The head of one page at its address in `language`, from its resolved SEO
 * in the SEO view `view` (ADR-0062). With no title in the language, the
 * title is the name of the language, in that language.
 */
function languageHead(
  definition: SiteDefinition,
  view: SiteDefinition,
  language: string,
  {
    seo,
    alternates,
    kind,
    publishedTime,
  }: Readonly<{
    seo: ResolvedSeo;
    alternates: Readonly<Record<string, `/${string}`>>;
    kind: "website" | "article";
    /** `article:published_time`, for a post with a full date (ADR-0077). */
    publishedTime?: string;
  }>,
): Metadata {
  const otherLocales = definition.site.languages.available
    .filter((other) => other !== language && alternates[other] !== undefined)
    .map(openGraphLocale);
  const images = shareImages(seo);
  const description = seo.description === "" ? {} : { description: seo.description };
  const siteName = view.site.name.trim();
  // Next.js copies the title into og:title and twitter:title when they are
  // unset, so they are set to the same text here.
  const title = seo.title || languageName(language);
  return {
    title,
    description: seo.description === "" ? null : seo.description,
    ...(seo.keywords.length === 0 ? {} : { keywords: [...seo.keywords] }),
    ...languageAddresses(definition, seo.canonicalUrl, alternates),
    openGraph: {
      type: kind,
      ...(publishedTime === undefined ? {} : { publishedTime }),
      ...(siteName === "" ? {} : { siteName }),
      title,
      ...description,
      ...(seo.canonicalUrl === null ? {} : { url: seo.canonicalUrl }),
      ...(images === undefined ? {} : { images }),
      locale: openGraphLocale(language),
      ...(otherLocales.length === 0 ? {} : { alternateLocale: otherLocales }),
    },
    twitter: {
      card: images === undefined ? "summary" : "summary_large_image",
      title,
      ...description,
      ...(images === undefined ? {} : { images }),
    },
  };
}

/**
 * The head of the language chooser at `/`. The chooser is in the default
 * language, so it keeps the default-language site name and description.
 * It is the `x-default` page: it is canonical to `/` and lists the home
 * page of each language (ADR-0062).
 */
export function languageChooserMetadata(definition: SiteDefinition): Metadata {
  return {
    title: definition.site.name,
    description: definition.site.description,
    ...languageAddresses(
      definition,
      absoluteSiteUrl(definition.site.canonicalOrigin, "/"),
      languageAlternatePaths(definition, homePage(definition).id),
    ),
  };
}
