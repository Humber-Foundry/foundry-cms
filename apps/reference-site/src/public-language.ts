import {
  findPageById,
  homePageSlug,
  isShownInLanguage,
  languageView,
  listTranslatableSiteFields,
  pageFieldPath,
  parseSiteHref,
  resolveSiteHref,
  type BlogPost,
  type PageComponentRegistry,
  type PageHrefBuilder,
  type SeoShareImage,
  type SiteDefinition,
  type SiteHref,
  type SitePage,
} from "@humber-foundry/site-definition";

import {
  productStringMarks,
  type ProductStrings,
} from "./product-strings";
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

/** The address of one page in one language: `/<lang>/` or `/<lang>/<slug>`. */
export function languagePagePath(language: string, slug: string): string {
  return slug === homePageSlug ? `/${language}/` : `/${language}/${slug}`;
}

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
  /** The Blog link. The blog has no language addresses yet (#302). */
  blog: PublicLink;
  /**
   * The link to one post: its default-language address, `/blog/<slug>`, with
   * the slug that is stored, not a translated one. The blog has no language
   * addresses yet (#302), so only that address is served.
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
}>;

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
    ),
  };
}

/** The links of the page `pageId` in `language`. */
export function publicLanguageContext(
  definition: SiteDefinition,
  language: string,
  pageId: string,
  pageComponents?: PageComponentRegistry,
): PublicLanguageContext {
  const languages = definition.site.languages;
  const view = languageView(definition, language, pageComponents);
  const inLanguage = (target: string): Omit<PublicLink, "href"> =>
    target === language
      ? {}
      : { hreflang: target, languageName: languageName(target) };
  return {
    language,
    homeHref: languagePagePath(language, homePageSlug),
    pageHref: (page) => languagePagePath(language, page.slug),
    blog: { href: "/blog", ...inLanguage(languages.default) },
    postLink(postId) {
      const post = definition.blog.posts.find(({ id }) => id === postId);
      if (post === undefined) throw new Error(`post_not_found:${postId}`);
      return { href: `/blog/${post.slug}`, ...inLanguage(languages.default) };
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
    pageInOtherLanguage(targetId) {
      const target = findPageById(definition, targetId);
      if (target === undefined) return null;
      for (const candidate of languagesDefaultFirst(languages)) {
        if (!isShownInLanguage(target, candidate)) continue;
        const slug = slugInLanguage(definition, candidate, targetId);
        if (slug === null) continue;
        return { href: languagePagePath(candidate, slug), ...inLanguage(candidate) };
      }
      return null;
    },
    switchLinks: languages.available.map((candidate) => {
      const slug = slugInLanguage(definition, candidate, pageId);
      return {
        language: candidate,
        href: languagePagePath(candidate, slug ?? homePageSlug),
        name: languageName(candidate),
        current: candidate === language,
      };
    }),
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
 * `thumbnail` is the image the card shows (`blogPostThumbnail`). A share
 * image description is translatable. A main image description is not, so on
 * a page in another language it is always default-language text.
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
      : thumbnail === post.seo.shareImage
        ? defaultTextLanguage(publicLanguage, `${post.id}.seo.shareImage.alt`)
        : defaultText.language;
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
      href: languagePagePath(language, homePageSlug),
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
