import type { SiteDefinition, SiteLanguages, Translations } from "./index";
import { blogWord, defaultBlogWord } from "./blog-words";
import { pageSectionLabel } from "./editable-fields";
import { languageView } from "./languages";
import type { PageComponentRegistry } from "./page-component-registry";
import {
  homePageSlug,
  pageSlugMaxLength,
  pageSlugPattern,
  reservedPageSlugs,
} from "./pages";
import { pageDisplayTitle } from "./seo";

/**
 * The owner's changes to the language settings of a site (#376, spec #291
 * sections 2.5 and 3): add a site language, remove one, choose the default
 * language, choose the address mode, or choose the blog address word of a
 * language (#302, ADR-0065).
 *
 * Each change gives a new draft definition, or a refusal the owner reads in
 * Settings. Like every other draft change, it reaches the live site only when
 * the owner publishes the draft (ADR-0004).
 */

export type LanguageSettingsChange = Readonly<
  | { kind: "add_language"; language: string }
  | { kind: "remove_language"; language: string }
  | { kind: "set_default_language"; language: string }
  | { kind: "set_address_mode"; addressMode: SiteLanguages["addressMode"] }
  | { kind: "set_blog_word"; language: string; word: string }
>;

export type LanguageSettingsErrorCode =
  | "language_already_added"
  | "language_not_added"
  | "language_slug_taken"
  | "language_is_default"
  | "language_has_translations"
  | "language_only_language"
  | "default_language_locked"
  | "address_mode_unchanged"
  | "blog_word_invalid"
  | "language_settings_invalid";

/** A language change the draft refused, with the sentence the owner reads. */
export class LanguageSettingsError extends Error {
  readonly code: LanguageSettingsErrorCode;

  constructor(code: LanguageSettingsErrorCode, message: string) {
    super(message);
    this.name = "LanguageSettingsError";
    this.code = code;
  }
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

/**
 * The English name of a language, such as "French" for `fr`. The dashboard
 * is English only in v1 (decision 10).
 */
export function languageName(tag: string): string {
  return languageNames.of(tag) ?? tag;
}

/** Words joined the way English lists them: "a, b and c". */
function joinWords(
  words: ReadonlyArray<string>,
  last: "and" | "or" = "and",
): string {
  return new Intl.ListFormat("en", {
    type: last === "and" ? "conjunction" : "disjunction",
  }).format(words);
}

/**
 * Whether two sets of language settings are the same: the same site
 * languages, in any order, the same default language, the same address
 * mode and the same blog address words. Only the Owner may change them, so
 * restore and publish use this to find a change to them (#376, #302).
 */
export function sameLanguageSettings(
  left: SiteLanguages,
  right: SiteLanguages,
): boolean {
  const leftWords = Object.entries(left.blogWords ?? {});
  const rightWords = right.blogWords ?? {};
  return (
    left.default === right.default &&
    left.addressMode === right.addressMode &&
    left.available.length === right.available.length &&
    left.available.every((language) => right.available.includes(language)) &&
    leftWords.length === Object.keys(rightWords).length &&
    leftWords.every(([language, word]) => rightWords[language] === word)
  );
}

/**
 * The language settings with the blog word of `language` set to `word`, or
 * taken out when `word` is `null`. A map left with no word is taken out,
 * because absent is the only way to say "none" (ADR-0065).
 */
function withBlogWord(
  languages: SiteLanguages,
  language: string,
  word: string | null,
): SiteLanguages {
  const { [language]: _old, ...others } = languages.blogWords ?? {};
  const blogWords = word === null ? others : { ...others, [language]: word };
  const { blogWords: _dropped, ...rest } = languages;
  return Object.keys(blogWords).length === 0 ? rest : { ...rest, blogWords };
}

/** How many translated texts there are, in words: "1 translated text". */
export function translatedTextCount(count: number): string {
  return count === 1 ? "1 translated text" : `${count} translated texts`;
}

/** The translation maps of the site, each page and each post. */
function translationOwners(
  definition: SiteDefinition,
): ReadonlyArray<Translations | undefined> {
  return [
    definition.site.translations,
    ...definition.pages.map(({ translations }) => translations),
    ...definition.blog.posts.map(({ translations }) => translations),
  ];
}

/**
 * How many translations the site holds: in one language, or in every
 * language when no language is given.
 */
export function siteTranslationCount(
  definition: SiteDefinition,
  language?: string,
): number {
  let count = 0;
  for (const translations of translationOwners(definition)) {
    for (const [entryLanguage, entries] of Object.entries(translations ?? {})) {
      if (language !== undefined && entryLanguage !== language) continue;
      count += Object.keys(entries).length;
    }
  }
  return count;
}

/**
 * A language list without `language`. A list that then names every site
 * language is dropped, because absent means every language and is the only
 * way to say it (ADR-0056 section 5).
 */
function withoutLanguage<Owner extends { languages?: ReadonlyArray<string> }>(
  owner: Owner,
  language: string,
  available: ReadonlyArray<string>,
): Owner {
  if (owner.languages === undefined) return owner;
  const languages = owner.languages.filter((entry) => entry !== language);
  if (available.every((entry) => languages.includes(entry))) {
    const { languages: _dropped, ...rest } = owner;
    return rest as Owner;
  }
  return { ...owner, languages };
}

function requireAdded(languages: SiteLanguages, language: string): void {
  if (!languages.available.includes(language)) {
    throw new LanguageSettingsError(
      "language_not_added",
      `The site is not in ${languageName(language)}.`,
    );
  }
}

/**
 * Refuse when a page has a language tag as its web address, in any language.
 * With language addresses a tag is a reserved first path segment, so no page
 * may use one (ADR-0056 section 4). `then` names what the owner can do
 * afterwards.
 */
function requireNoPageAt(
  definition: SiteDefinition,
  languages: ReadonlyArray<string>,
  then: string,
): void {
  const tags = new Set(languages.map((language) => language.toLowerCase()));
  const { default: defaultLanguage } = definition.site.languages;
  for (const page of definition.pages) {
    // The stored slug is the web address in the default language. A
    // different web address in another language is a translation of
    // `<pageId>.slug` (spec #291 section 2.4).
    const addresses: Array<readonly [string, string]> = [
      [defaultLanguage, page.slug],
      ...Object.entries(page.translations ?? {}).flatMap(
        ([language, entries]) => {
          const value = entries[`${page.id}.slug`]?.value;
          return typeof value === "string" ? [[language, value] as const] : [];
        },
      ),
    ];
    for (const [language, slug] of addresses) {
      if (!tags.has(slug.toLowerCase())) continue;
      const where =
        language === defaultLanguage ? "" : ` in ${languageName(language)}`;
      throw new LanguageSettingsError(
        "language_slug_taken",
        `The page “${pageDisplayTitle(page)}” has the web address /${slug}${where}. Give it another web address, then ${then}.`,
      );
    }
  }
}

/**
 * The owner without an empty translation map in `language`. A map that holds
 * a translation is never taken out. A `translations` object left with no map
 * is taken out too, because absent is the only way to say "none" (ADR-0056
 * section 5).
 */
function withoutEmptyMap<Owner extends { translations?: Translations }>(
  owner: Owner,
  language: string,
): Owner {
  const map = owner.translations?.[language];
  if (map === undefined || Object.keys(map).length > 0) return owner;
  const { [language]: _empty, ...rest } = owner.translations!;
  if (Object.keys(rest).length > 0) return { ...owner, translations: rest };
  const { translations: _dropped, ...withoutTranslations } = owner;
  return withoutTranslations as Owner;
}

/**
 * The definition without an empty translation map in `language`, on the
 * site, each page and each post. A language that is removed, or that becomes
 * the default language, may not hold a map, so an empty one is taken out
 * before the definition is checked.
 */
function withoutEmptyMaps(
  definition: SiteDefinition,
  language: string,
): SiteDefinition {
  return {
    ...definition,
    site: withoutEmptyMap(definition.site, language),
    pages: definition.pages.map((page) => withoutEmptyMap(page, language)),
    blog: {
      ...definition.blog,
      posts: definition.blog.posts.map((post) =>
        withoutEmptyMap(post, language),
      ),
    },
  };
}

/**
 * Each language list of the site with `from` written as `to`. The site has no
 * translations when this runs, so a translation map left under `from` is
 * empty, and it is taken out.
 */
function renameLanguage(
  definition: SiteDefinition,
  from: string,
  to: string,
): SiteDefinition {
  const rename = (list: ReadonlyArray<string>) =>
    list.map((entry) => (entry === from ? to : entry));
  const cleaned = withoutEmptyMaps(definition, from);
  return {
    ...cleaned,
    pages: cleaned.pages.map((page) => ({
      ...page,
      ...(page.languages === undefined
        ? {}
        : { languages: rename(page.languages) }),
      sections: page.sections.map((section) =>
        section.hiddenIn === undefined
          ? section
          : { ...section, hiddenIn: rename(section.hiddenIn) },
      ),
    })),
    blog: {
      ...cleaned.blog,
      posts: cleaned.blog.posts.map((post) =>
        post.languages === undefined
          ? post
          : { ...post, languages: rename(post.languages) },
      ),
    },
  };
}

function addLanguage(
  definition: SiteDefinition,
  language: string,
): SiteDefinition {
  const { languages } = definition.site;
  if (languages.available.includes(language)) {
    throw new LanguageSettingsError(
      "language_already_added",
      `The site is already in ${languageName(language)}.`,
    );
  }
  requireNoPageAt(definition, [language], `add ${languageName(language)}`);
  const available = [...languages.available, language];
  return {
    ...definition,
    site: { ...definition.site, languages: { ...languages, available } },
    // A page that lists its languages is not shown in the new one, except
    // the home page: every language needs a home page.
    pages: definition.pages.map((page) =>
      page.slug === homePageSlug && page.languages !== undefined
        ? { ...page, languages: [...page.languages, language] }
        : page,
    ),
  };
}

function removeLanguage(
  definition: SiteDefinition,
  language: string,
  pageComponents: PageComponentRegistry | undefined,
): SiteDefinition {
  const { languages } = definition.site;
  requireAdded(languages, language);
  const name = languageName(language);
  if (language === languages.default) {
    throw new LanguageSettingsError(
      "language_is_default",
      `${name} is the default language, so it cannot be removed.`,
    );
  }
  // Removing a language must not lose its translations silently (#376). The
  // spec does not say what to do with them, so the removal is refused.
  const count = siteTranslationCount(definition, language);
  if (count > 0) {
    throw new LanguageSettingsError(
      "language_has_translations",
      `${name} has ${translatedTextCount(count)}, so it was not removed. Removing ${name} would delete them. Take out each ${name} text first, then remove ${name}.`,
    );
  }
  const onlyHere = (owner: { languages?: ReadonlyArray<string> }) =>
    owner.languages !== undefined &&
    owner.languages.length === 1 &&
    owner.languages[0] === language;
  const page = definition.pages.find(onlyHere);
  if (page !== undefined) {
    throw new LanguageSettingsError(
      "language_only_language",
      `The page “${pageDisplayTitle(page)}” is shown only in ${name}. Show it in another language first, then remove ${name}.`,
    );
  }
  const post = definition.blog.posts.find(onlyHere);
  if (post !== undefined) {
    throw new LanguageSettingsError(
      "language_only_language",
      `The post “${post.title}” is shown only in ${name}. Show it in another language first, then remove ${name}.`,
    );
  }
  const available = languages.available.filter((entry) => entry !== language);
  // A section shown in this language and hidden in every other one is shown
  // only here. It is refused like a page shown only here, because showing it
  // in the other languages could publish text no one wrote for them
  // (decision 13). A section hidden in every language, this one too, stays
  // hidden. This check is here, and not in the validator, because the
  // validator also runs when stored content is read.
  // Each section is named as the editor names it, beside its page.
  const onlyHereSections = definition.pages.flatMap((entry) => {
    const names = entry.sections
      .filter(
        (section) =>
          section.hiddenIn !== undefined &&
          !section.hiddenIn.includes(language) &&
          available.every((other) => section.hiddenIn!.includes(other)),
      )
      .map((section) => `“${pageSectionLabel(section, pageComponents)}”`);
    return names.length === 0
      ? []
      : [{ page: `“${pageDisplayTitle(entry)}”`, names }];
  });
  if (onlyHereSections.length > 0) {
    const total = onlyHereSections.reduce(
      (sum, { names }) => sum + names.length,
      0,
    );
    const pronoun = total === 1 ? "it" : "them";
    const shown =
      onlyHereSections.length === 1
        ? `On ${onlyHereSections[0]!.page}, ${joinWords(onlyHereSections[0]!.names)} ${total === 1 ? "is" : "are"} shown only in ${name}.`
        : `These sections are shown only in ${name}: ${joinWords(
            onlyHereSections.map(
              ({ page, names }) => `${joinWords(names)} on ${page}`,
            ),
          )}.`;
    throw new LanguageSettingsError(
      "language_only_language",
      `${shown} Show ${pronoun} in ${joinWords(available.map(languageName), "or")} or delete ${pronoun} first, then remove ${name}.`,
    );
  }
  const cleaned = withoutEmptyMaps(definition, language);
  return {
    ...cleaned,
    site: {
      ...cleaned.site,
      languages: { ...withBlogWord(languages, language, null), available },
    },
    pages: cleaned.pages.map((entry) => ({
      ...withoutLanguage(entry, language, available),
      sections: entry.sections.map((section) => {
        if (section.hiddenIn === undefined) return section;
        const hiddenIn = section.hiddenIn.filter((entry) => entry !== language);
        if (hiddenIn.length > 0) return { ...section, hiddenIn };
        const { hiddenIn: _dropped, ...shown } = section;
        return shown as typeof section;
      }),
    })),
    blog: {
      ...cleaned.blog,
      posts: cleaned.blog.posts.map((entry) =>
        withoutLanguage(entry, language, available),
      ),
    },
  };
}

/**
 * Why the default language cannot change while the site holds
 * `translationCount` translations (decision 15). Settings shows the same
 * sentence beside the locked control.
 */
export function defaultLanguageLockedMessage(translationCount: number): string {
  return `The default language cannot change, because the site has ${translatedTextCount(translationCount)}. The default language holds the text every translation was written from.`;
}

function setDefaultLanguage(
  definition: SiteDefinition,
  language: string,
): SiteDefinition {
  const { languages } = definition.site;
  // A one-language site can change its one language before it adds another
  // (spec #291 section 2.5). Its text then counts as text in that language.
  const replacesOnlyLanguage =
    languages.available.length === 1 && !languages.available.includes(language);
  if (!replacesOnlyLanguage) requireAdded(languages, language);
  // The default language holds the text every translation was written from,
  // so it cannot change once there is one (decision 15).
  const count = siteTranslationCount(definition);
  if (count > 0) {
    throw new LanguageSettingsError(
      "default_language_locked",
      defaultLanguageLockedMessage(count),
    );
  }
  if (replacesOnlyLanguage) {
    if (languages.addressMode === "prefixed") {
      requireNoPageAt(definition, [language], `use ${languageName(language)}`);
    }
    const renamed = renameLanguage(definition, languages.default, language);
    const word = languages.blogWords?.[languages.default] ?? null;
    return {
      ...renamed,
      site: {
        ...renamed.site,
        languages: {
          ...withBlogWord(withBlogWord(languages, languages.default, null), language, word),
          default: language,
          available: [language],
        },
      },
    };
  }
  // The default language holds its text in the fields, so it may not hold a
  // translation map. The site has no translations here, so any map is empty.
  const cleaned = withoutEmptyMaps(definition, language);
  return {
    ...cleaned,
    site: {
      ...cleaned.site,
      languages: { ...languages, default: language },
    },
  };
}

function setAddressMode(
  definition: SiteDefinition,
  addressMode: SiteLanguages["addressMode"],
): SiteDefinition {
  const { languages } = definition.site;
  if (languages.addressMode === addressMode) {
    throw new LanguageSettingsError(
      "address_mode_unchanged",
      addressMode === "prefixed"
        ? "The site already uses language addresses."
        : "The site already uses addresses without a language.",
    );
  }
  if (addressMode === "prefixed") {
    requireNoPageAt(
      definition,
      languages.available,
      "turn on language addresses",
    );
  }
  return {
    ...definition,
    site: {
      ...definition.site,
      languages: { ...languages, addressMode },
    },
  };
}

function refuseBlogWord(message: string): never {
  throw new LanguageSettingsError("blog_word_invalid", message);
}

/**
 * The blog address word of `language`: its blog is at `/<language>/<word>`
 * on a `prefixed` site. The word `blog` is stored as no word, because every
 * language without a word uses it. The word is checked on every site, so it
 * stays valid when the owner turns on language addresses (ADR-0065).
 */
function setBlogWord(
  definition: SiteDefinition,
  language: string,
  word: string,
): SiteDefinition {
  const { languages } = definition.site;
  requireAdded(languages, language);
  if (word === "") refuseBlogWord("Write a blog address word, such as “news”.");
  if (word.length > pageSlugMaxLength || !new RegExp(pageSlugPattern, "u").test(word)) {
    refuseBlogWord(
      `“${word}” cannot be a blog address word. Use lowercase letters, numbers and single hyphens, such as “news”.`,
    );
  }
  if (word !== defaultBlogWord && (reservedPageSlugs as ReadonlyArray<string>).includes(word)) {
    refuseBlogWord(
      `Foundry uses the address /${word}, so “${word}” cannot be a blog address word. Choose another word.`,
    );
  }
  if (languages.available.some((tag) => tag.toLowerCase() === word)) {
    refuseBlogWord(
      `“${word}” is a language of the site, so it cannot be a blog address word. Choose another word.`,
    );
  }
  const page = languageView(definition, language).definition.pages.find(
    (candidate) => candidate.slug === word,
  );
  if (page !== undefined) {
    const where =
      language === languages.default ? "" : ` in ${languageName(language)}`;
    refuseBlogWord(
      `The page “${pageDisplayTitle(page)}” has the web address /${word}${where}. Choose another word, or give the page another web address.`,
    );
  }
  return {
    ...definition,
    site: {
      ...definition.site,
      languages: withBlogWord(
        languages,
        language,
        word === defaultBlogWord ? null : word,
      ),
    },
  };
}

/** One public address that stops working, and where its page moves. */
export type AddressModeChange = Readonly<{
  from: `/${string}`;
  /** The new address of the same page, or `null` when it has none. */
  to: `/${string}` | null;
}>;

/**
 * The page addresses of this site that stop working when its address mode
 * becomes `addressMode`, in page order, each with its new address.
 *
 * Turning language addresses on lists the home page at `/`, because `/`
 * then shows the language chooser. Turning them off does not list `/`,
 * because `/` then shows the home page again. The blog and each public post
 * come after the pages: a `prefixed` site has a blog in each language, at
 * `/<lang>/<blog word>`, and no `/blog` (#302, ADR-0065).
 * Redirects are out of scope for v1 (spec #291 section 8), so a visitor at an
 * old address gets "page not found".
 */
export function addressModeChanges(
  definition: SiteDefinition,
  addressMode: SiteLanguages["addressMode"],
): ReadonlyArray<AddressModeChange> {
  const { languages } = definition.site;
  if (languages.addressMode === addressMode) return [];
  const slugsIn = (language: string) =>
    new Map(
      languageView(definition, language).definition.pages.map((page) => [
        page.id,
        page.slug,
      ]),
    );
  const prefixedPath = (language: string, slug: string): `/${string}` =>
    slug === homePageSlug ? `/${language}/` : `/${language}/${slug}`;
  const singlePath = (slug: string): `/${string}` =>
    slug === homePageSlug ? "/" : `/${slug}`;
  const postSlugsIn = (language: string) =>
    languageView(definition, language).definition.blog.posts
      .filter((post) => post.targetVisibility === "public")
      .map((post) => post.slug);
  const prefixedBlog = (language: string): `/${string}` =>
    `/${language}/${blogWord(definition, language)}`;
  const defaultSlugs = slugsIn(languages.default);
  if (addressMode === "prefixed") {
    return [
      ...[...defaultSlugs.values()].map((slug) => ({
        from: singlePath(slug),
        to: prefixedPath(languages.default, slug),
      })),
      { from: "/blog", to: prefixedBlog(languages.default) },
      ...postSlugsIn(languages.default).map((slug): AddressModeChange => ({
        from: `/blog/${slug}`,
        to: `${prefixedBlog(languages.default)}/${slug}`,
      })),
    ];
  }
  const blogChanges = languages.available.flatMap((language) => {
    const isDefault = language === languages.default;
    return [
      { from: prefixedBlog(language), to: isDefault ? "/blog" : null } as AddressModeChange,
      ...postSlugsIn(language).map((slug): AddressModeChange => ({
        from: `${prefixedBlog(language)}/${slug}`,
        to: isDefault ? `/blog/${slug}` : null,
      })),
    ];
  });
  return [
    ...languages.available.flatMap((language) =>
      [...slugsIn(language).values()].map((slug) => ({
        from: prefixedPath(language, slug),
        to: language === languages.default ? singlePath(slug) : null,
      })),
    ),
    ...blogChanges,
  ];
}

/**
 * The draft definition after one change to its language settings.
 *
 * Throws `LanguageSettingsError` with the sentence the owner reads when the
 * change is refused, or when the result is not a valid definition.
 */
/**
 * `pageComponents` is the installation's section registry. It gives the
 * names of its own sections in a refusal.
 */
export function changeSiteLanguages(
  definition: SiteDefinition,
  change: LanguageSettingsChange,
  isDefinition: (value: unknown) => value is SiteDefinition,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const changed =
    change.kind === "add_language"
      ? addLanguage(definition, change.language)
      : change.kind === "remove_language"
        ? removeLanguage(definition, change.language, pageComponents)
        : change.kind === "set_default_language"
          ? setDefaultLanguage(definition, change.language)
          : change.kind === "set_address_mode"
            ? setAddressMode(definition, change.addressMode)
            : setBlogWord(definition, change.language, change.word);
  if (!isDefinition(changed)) {
    throw new LanguageSettingsError(
      "language_settings_invalid",
      `The site cannot use these languages. Check the web addresses of its pages and posts, then try again.`,
    );
  }
  return changed;
}
