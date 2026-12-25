import { assertBlogWordsValid } from "./blog-words";
import type {
  BlogPost,
  PageSection,
  SiteDefinition,
  SiteLanguages,
  SitePage,
  Translation,
  TranslationText,
  Translations,
} from "./index";
import {
  blogPostFieldPaths,
  listEditableSiteFields,
  listTranslatableSiteFields,
  postMainImageAltPath,
  serializeSiteDefinitionRichTextForPublication,
  withTranslatableFieldValues,
  type PublishedRichTextArtifact,
  type SiteDefinitionEdit,
  type TranslatableFieldOwner,
  type TranslatableSiteField,
} from "./editable-fields";
import type { PageComponentRegistry } from "./page-component-registry";
import { homePageSlug, pageFieldPath, reservedPageSlugs } from "./pages";
import {
  serializeRichTextDocument,
  validateRichTextDocument,
  type RichTextDocument,
} from "./rich-text";
import { siteHrefPageId } from "./site-href";

/**
 * Site languages, translations and the language view. See ADR-0052 and
 * ADR-0056.
 *
 * The default language keeps its text in the ordinary fields. Every other site
 * language keeps its text in a `translations` map on the thing that owns the
 * text: the site, a page or a post. The language view puts one language's
 * text into the fields and takes out what is hidden in that language, so the
 * rest of the product reads an ordinary one-language Site Definition.
 */

/** The language settings of a definition. */
export function siteLanguages(definition: SiteDefinition): SiteLanguages {
  return definition.site.languages;
}

/** Whether a page or a post is shown in a language. Absent means every one. */
export function isShownInLanguage(
  owner: Readonly<{ languages?: ReadonlyArray<string> }>,
  language: string,
): boolean {
  return owner.languages === undefined || owner.languages.includes(language);
}

/** Whether a section is shown in a language. */
export function isSectionShownInLanguage(
  section: PageSection,
  language: string,
): boolean {
  return !(section.hiddenIn ?? []).includes(language);
}

/**
 * The same JSON text for the same value, whatever order its keys were
 * written in. Two values are the same text when this gives the same string.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson(
            (value as Record<string, unknown>)[key],
          )}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Whether a translation was written against other default-language text.
 *
 * `basis` is a copy of the default-language value when the translation was
 * written or last confirmed (decision 14). The translation is out of date when
 * the current default-language value is no longer the same. A translation
 * with no `basis` was not checked against any default-language text, so it
 * is always out of date (#391).
 */
export function isTranslationOutOfDate(
  translation: Translation,
  currentDefaultValue: TranslationText,
): boolean {
  return (
    translation.basis === undefined ||
    canonicalJson(translation.basis) !== canonicalJson(currentDefaultValue)
  );
}

function ownerTranslations(
  definition: SiteDefinition,
  owner: TranslatableFieldOwner,
): Translations | undefined {
  switch (owner.kind) {
    case "site":
      return definition.site.translations;
    case "page":
      return definition.pages.find(({ id }) => id === owner.pageId)
        ?.translations;
    case "post":
      return definition.blog.posts.find(({ id }) => id === owner.postId)
        ?.translations;
  }
}

/**
 * The translation of one field in one language, or `undefined`. Give
 * `pageComponents` to find the translation of registered section text.
 */
export function findTranslation(
  definition: SiteDefinition,
  language: string,
  path: string,
  pageComponents?: PageComponentRegistry,
): Translation | undefined {
  const field = listTranslatableSiteFields(definition, pageComponents).find(
    (candidate) => candidate.path === path,
  );
  if (field === undefined) return undefined;
  return ownerTranslations(definition, field.owner)?.[language]?.[path];
}

export class TranslationRefusedError extends Error {
  readonly code:
    | "translation_language_invalid"
    | "translation_field_invalid"
    | "translation_value_invalid";

  constructor(code: TranslationRefusedError["code"]) {
    super(code);
    this.name = "TranslationRefusedError";
    this.code = code;
  }
}

/**
 * The definition with one translation written or replaced.
 *
 * The translation is stored on the owner of the field. Its `basis` is a copy
 * of the field's current default-language value, so writing a translation also
 * confirms it (spec #291 section 4.3). Writing the same text again only
 * confirms it. Give `pageComponents` to translate the text of a registered
 * section (ADR-0059).
 */
/**
 * Whether a site can hold a translation in `language`: the site has that
 * language, and it is not the default language.
 */
export function isTranslationLanguage(
  languages: SiteLanguages,
  language: string,
): boolean {
  return language !== languages.default && languages.available.includes(language);
}

export function setTranslation(
  definition: SiteDefinition,
  language: string,
  path: string,
  value: TranslationText,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  if (!isTranslationLanguage(definition.site.languages, language)) {
    throw new TranslationRefusedError("translation_language_invalid");
  }
  const field = listTranslatableSiteFields(definition, pageComponents).find(
    (candidate) => candidate.path === path,
  );
  if (field === undefined) {
    throw new TranslationRefusedError("translation_field_invalid");
  }
  if ((typeof value === "string") !== (field.format === "plainText")) {
    throw new TranslationRefusedError("translation_value_invalid");
  }
  return withTranslationEntry(definition, field, language, {
    value,
    basis: field.value,
  });
}

/**
 * The definition with one translation written or replaced, with the `basis`
 * given: the default-language text the translator checked. `setTranslation`
 * gives the current default-language text. A save that carries the basis
 * the owner checked gives that one, so a later change of the default text
 * still marks the translation for checking (#300). `basis` never changes the
 * default-language text.
 */
export function setTranslationEntry(
  definition: SiteDefinition,
  language: string,
  path: string,
  { value, basis }: Translation,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  if (!isTranslationLanguage(definition.site.languages, language)) {
    throw new TranslationRefusedError("translation_language_invalid");
  }
  const field = listTranslatableSiteFields(definition, pageComponents).find(
    (candidate) => candidate.path === path,
  );
  if (field === undefined) {
    throw new TranslationRefusedError("translation_field_invalid");
  }
  const plain = field.format === "plainText";
  if (
    (typeof value === "string") !== plain ||
    (basis !== undefined && (typeof basis === "string") !== plain)
  ) {
    throw new TranslationRefusedError("translation_value_invalid");
  }
  return withTranslationEntry(definition, field, language, { value, basis });
}

/** `definition` with `entry` stored on the owner of `field`. */
function withTranslationEntry(
  definition: SiteDefinition,
  field: TranslatableSiteField,
  language: string,
  { value, basis }: Translation,
): SiteDefinition {
  const path = field.path;
  // A translation with no basis stores no `basis` key (#391).
  const entry: Translation =
    basis === undefined
      ? { value: structuredClone(value) }
      : { value: structuredClone(value), basis: structuredClone(basis) };
  const withEntry = <Owner extends Readonly<{ translations?: Translations }>>(
    owner: Owner,
  ): Owner => ({
    ...owner,
    translations: {
      ...owner.translations,
      [language]: { ...owner.translations?.[language], [path]: entry },
    },
  });
  const { owner } = field;
  switch (owner.kind) {
    case "site":
      return { ...definition, site: withEntry(definition.site) };
    case "page":
      return {
        ...definition,
        pages: definition.pages.map((page) =>
          page.id === owner.pageId ? withEntry(page) : page,
        ),
      };
    case "post":
      return {
        ...definition,
        blog: {
          ...definition.blog,
          posts: definition.blog.posts.map((post) =>
            post.id === owner.postId ? withEntry(post) : post,
          ),
        },
      };
  }
}

export type LanguageView = Readonly<{
  /** A plain one-language Site Definition, ready to render. */
  definition: SiteDefinition;
  /**
   * The field paths that show default-language text in this language,
   * because they have no translation. The public site marks them with the
   * default language's `lang` (decision 6). Empty for the default language.
   *
   * A web address with no translation is not here: the page keeps its default
   * address (decision 4). An SEO title or description with no translation is
   * not here either: it is blank, so the SEO fallback runs inside the language
   * (decision 16). A blank default value is not here, because it shows no
   * text.
   */
  defaultTextPaths: ReadonlySet<string>;
}>;

function withoutLanguageFields<Owner extends Record<string, unknown>>(
  owner: Owner,
  keys: ReadonlyArray<string>,
): Owner {
  const copy = { ...owner };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * Every translation of every field in one language, as stored, without
 * checking that each path is a field. `isBaseSiteDefinition` does that check.
 */
function translationsInLanguage(
  definition: SiteDefinition,
  language: string,
): Map<string, Translation> {
  const found = new Map<string, Translation>();
  const owners: ReadonlyArray<Readonly<{ translations?: Translations }>> = [
    definition.site,
    ...definition.pages,
    ...definition.blog.posts,
  ];
  for (const owner of owners) {
    for (const [path, translation] of Object.entries(
      owner.translations?.[language] ?? {},
    )) {
      found.set(path, translation);
    }
  }
  return found;
}

/**
 * The definition with one language's translations written into the fields.
 * Nothing is taken out. The validator uses this to check each language's
 * text, web addresses and slugs with the ordinary rules.
 */
export function translatedDefinition(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const values = new Map<string, TranslationText>();
  for (const [path, translation] of translationsInLanguage(definition, language)) {
    values.set(path, translation.value);
  }
  return withTranslatableFieldValues(definition, values, pageComponents);
}

/**
 * The Site Definition as one language sees it. Read-time only, never stored.
 *
 * - Each translatable field holds its translation in `language`, else the
 *   default-language text. A missing SEO title or description is blank
 *   (decision 16).
 * - A page or a post not shown in `language` is taken out, and so is a section
 *   hidden in it. A navigation item whose page is taken out is taken out too
 *   (spec #291 section 2.4).
 * - Each page's slug is its slug in `language`.
 * - The translations and the per-language lists are taken out, so the result
 *   is an ordinary one-language definition. `site.languages` stays, so a
 *   reader still knows the site's languages.
 *
 * A link inside a section to a page not shown in `language` is kept. The
 * public renderer sends it to the default-language page (decision 8, #296).
 *
 * With the installation's component registry, the text props of registered
 * sections are translated and reported the same way (ADR-0061). Without it,
 * they keep their stored text and are not reported.
 */
export function languageView(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): LanguageView {
  const { languages } = definition.site;
  if (!languages.available.includes(language)) {
    throw new TypeError("site_language_unknown");
  }
  const shownPages = definition.pages.filter((page) =>
    isShownInLanguage(page, language),
  );
  const shownPageIds = new Set(shownPages.map(({ id }) => id));
  const filtered: SiteDefinition = {
    ...definition,
    site: {
      ...definition.site,
      navigation: definition.site.navigation.filter((item) => {
        const pageId = siteHrefPageId(item.href);
        return pageId === null || shownPageIds.has(pageId);
      }),
    },
    pages: shownPages.map((page) => ({
      ...page,
      sections: page.sections.filter((section) =>
        isSectionShownInLanguage(section, language),
      ),
    })),
    blog: {
      ...definition.blog,
      posts: definition.blog.posts.filter((post) =>
        isShownInLanguage(post, language),
      ),
    },
  };
  const defaultTextPaths = new Set<string>();
  let translated = filtered;
  if (language !== languages.default) {
    const stored = translationsInLanguage(filtered, language);
    const values = new Map<string, TranslationText>();
    for (const field of listTranslatableSiteFields(filtered, pageComponents)) {
      const translation = stored.get(field.path);
      if (translation !== undefined) {
        values.set(field.path, translation.value);
      } else if (field.role === "seo") {
        values.set(field.path, "");
      } else if (field.role === "text" && hasText(field)) {
        defaultTextPaths.add(field.path);
      }
    }
    translated = withTranslatableFieldValues(filtered, values, pageComponents);
  }
  return {
    definition: {
      ...translated,
      site: withoutLanguageFields(translated.site, ["translations"]),
      pages: translated.pages.map((page) =>
        withoutLanguageFields(page, ["languages", "translations"]),
      ).map((page) => ({
        ...page,
        sections: page.sections.map((section) =>
          withoutLanguageFields(section, ["hiddenIn"]),
        ),
      })) as SitePage[],
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((post) =>
          withoutLanguageFields(post, ["languages", "translations"]),
        ) as BlogPost[],
      },
    },
    defaultTextPaths,
  };
}

/**
 * The Site Definition that the meta tags of one language read (spec #291
 * section 5.2, decision 16). Read-time only, never stored.
 *
 * It is the language view, with one change: each plain-text field that has
 * no translation in `language` is blank, not default-language text. A meta
 * tag cannot carry `lang`, so default-language text there would be wrong.
 * The ADR-0008 SEO fallback then runs on this definition and finds only text
 * in `language`. In the default language it is the language view itself.
 * See ADR-0062.
 */
export function languageSeoView(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  const view = languageView(definition, language, pageComponents);
  if (view.defaultTextPaths.size === 0) return view.definition;
  const blanks = new Map<string, TranslationText>();
  for (const field of listTranslatableSiteFields(view.definition, pageComponents)) {
    if (field.format === "plainText" && view.defaultTextPaths.has(field.path)) {
      blanks.set(field.path, "");
    }
  }
  return withTranslatableFieldValues(view.definition, blanks, pageComponents);
}

function hasText(field: TranslatableSiteField): boolean {
  return typeof field.value === "string"
    ? field.value.trim() !== ""
    : field.value.children.length > 0;
}

/**
 * The rich-text files of every translated rich-text field.
 *
 * A translated field is published at
 * `content/rich-text/_<lang>/<field path as folders>.md`. It stays inside
 * `content/rich-text/`, so the build watch filter every installation already
 * has rebuilds on it, and no field path segment starts with `_`, so it cannot
 * clash with a default-language file (spec #291 section 5.3).
 *
 * Only `value` is published. `basis` is never written to a file. A field shown
 * in default-language text has no file, and neither has a field on a page,
 * section or post that the language does not show.
 */
export function serializeTranslatedRichTextForPublication(
  definition: SiteDefinition,
): ReadonlyArray<PublishedRichTextArtifact> {
  // A definition read for a serialization version older than 1.8.0 has no
  // language settings, and so no translations.
  const languages = definition.site.languages as SiteLanguages | undefined;
  if (languages === undefined) return [];
  return languages.available
    .filter((language) => language !== languages.default)
    .flatMap((language) => {
      const stored = translationsInLanguage(definition, language);
      const view = languageView(definition, language);
      return serializeSiteDefinitionRichTextForPublication(view.definition)
        .filter(({ fieldPath }) => stored.has(fieldPath))
        .map((artifact) => ({
          ...artifact,
          filePath:
            `content/rich-text/_${language}/${artifact.fieldPath.replaceAll(".", "/")}.md` as const,
        }));
    });
}

function refuse(code: string): never {
  throw new TypeError(code);
}

function requireSiteLanguages(list: ReadonlyArray<string>, available: ReadonlySet<string>) {
  if (list.some((language) => !available.has(language))) {
    refuse("site_language_unknown");
  }
}

/**
 * The checks on languages and translations that JSON Schema cannot make,
 * because each one compares values across objects. It throws a `TypeError`
 * whose message names the rule. `isBaseSiteDefinition` runs it.
 *
 * `isDefinition` checks each language's translated definition with every
 * ordinary rule: the type and length of each text, the web address rules and
 * the reserved slugs, and that no two pages and no two posts share a slug in
 * one language.
 */
export function assertSiteLanguagesValid(
  definition: SiteDefinition,
  isDefinition: (value: unknown) => boolean,
): void {
  const { languages } = definition.site;
  const available = new Set(languages.available);
  if (!available.has(languages.default)) {
    refuse("site_language_default_absent");
  }
  // A language tag is a first path segment in `prefixed` mode, so it may not
  // be a reserved route word. See ADR-0056.
  if (
    languages.available.some((language) =>
      (reservedPageSlugs as ReadonlyArray<string>).includes(
        language.toLowerCase(),
      ),
    )
  ) {
    refuse("site_language_reserved");
  }
  const home = definition.pages.find(({ slug }) => slug === homePageSlug);
  for (const page of definition.pages) {
    if (page.languages !== undefined) {
      requireSiteLanguages(page.languages, available);
      // Every language needs a home page, or `/<lang>/` would have nothing to
      // show.
      if (page === home && page.languages.length !== available.size) {
        refuse("site_home_page_language_absent");
      }
    }
    for (const section of page.sections) {
      requireSiteLanguages(section.hiddenIn ?? [], available);
    }
  }
  for (const post of definition.blog.posts) {
    requireSiteLanguages(post.languages ?? [], available);
  }
  assertBlogWordsValid(definition, (language) =>
    shownPageSlugsIn(definition, language),
  );

  const fields = new Map(
    listTranslatableSiteFields(definition).map((field) => [field.path, field]),
  );
  const checkOwner = (
    translations: Translations | undefined,
    ownsField: (owner: TranslatableFieldOwner) => boolean,
    leftToRegistry: (path: string) => boolean = () => false,
  ) => {
    for (const [language, entries] of Object.entries(translations ?? {})) {
      if (language === languages.default || !available.has(language)) {
        refuse("translation_language_invalid");
      }
      for (const [path, translation] of Object.entries(entries)) {
        const field = fields.get(path);
        // Only the component registry knows which props of a registered
        // section are text, so `assertRegisteredTranslationsValid` checks
        // these paths (ADR-0059 section 3).
        if (field === undefined && leftToRegistry(path)) continue;
        if (field === undefined || !ownsField(field.owner)) {
          refuse("translation_field_invalid");
        }
        requireTranslationType(field, translation);
      }
    }
  };
  checkOwner(definition.site.translations, (owner) => owner.kind === "site");
  for (const page of definition.pages) {
    checkOwner(
      page.translations,
      (owner) => owner.kind === "page" && owner.pageId === page.id,
      (path) => isRegisteredSectionPath(page, path),
    );
  }
  for (const post of definition.blog.posts) {
    const ownsPostField = (owner: TranslatableFieldOwner) =>
      owner.kind === "post" && owner.postId === post.id;
    if (post.mainImage !== null || post.translations === undefined) {
      checkOwner(post.translations, ownsPostField);
      continue;
    }
    // A main image description whose picture is gone still loads, as text.
    // The field exists only while the post has a main image (#374). A
    // default-language save of the post takes the translation out
    // (`prunePostTranslations`).
    // Refusing it here would refuse the read. Every other translation of the
    // post is checked as usual.
    const description = postMainImageAltPath(post.id);
    const otherTranslations: Translations = Object.fromEntries(
      Object.entries(post.translations).map(([language, entries]) => {
        const { [description]: stored, ...rest } = entries;
        if (stored !== undefined) {
          requireTranslationType({ format: "plainText" }, stored);
        }
        return [language, rest];
      }),
    );
    checkOwner(otherTranslations, ownsPostField);
  }

  for (const language of languages.available) {
    // A language with no translation shows the default text and the default
    // addresses, which the ordinary rules have checked already. Skipping it
    // also ends the check below, which runs on a definition with none.
    if (
      language === languages.default ||
      translationsInLanguage(definition, language).size === 0
    ) {
      continue;
    }
    const translated = translatedDefinition(definition, language);
    // The blog words are checked once, above, against each language's own
    // page addresses. Here every page holds this language's address, so the
    // check of another language's word would compare it with the wrong ones.
    const { blogWords: _checkedAbove, ...plainLanguages } =
      translated.site.languages;
    const plain = {
      ...translated,
      site: {
        ...withoutLanguageFields(translated.site, ["translations"]),
        languages: plainLanguages,
      },
      pages: translated.pages.map((page) =>
        withoutLanguageFields(page, ["translations"]),
      ),
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((post) =>
          withoutLanguageFields(post, ["translations"]),
        ),
      },
    };
    if (!isDefinition(plain)) {
      refuse("translation_value_invalid");
    }
    if (languageTagSlug(definition, language) !== null) {
      refuse("site_page_slug_language");
    }
  }
  if (languageTagSlug(definition) !== null) {
    refuse("site_page_slug_language");
  }
}

function requireTranslationType(
  field: Pick<TranslatableSiteField, "format">,
  translation: Translation,
): void {
  const texts =
    translation.basis === undefined
      ? [translation.value]
      : [translation.value, translation.basis];
  for (const text of texts) {
    if (field.format === "plainText") {
      if (typeof text !== "string") refuse("translation_type_invalid");
    } else {
      if (typeof text === "string") refuse("translation_type_invalid");
      validateRichTextDocument(text as RichTextDocument);
    }
  }
}

/**
 * Whether a path names a prop inside a registered section of a page:
 * `<page prefix><sectionId>.props.…`. The home page has no prefix
 * (ADR-0017).
 */
function isRegisteredSectionPath(
  page: SitePage,
  path: string,
): boolean {
  return page.sections.some(
    (section) =>
      section.type === "registered" &&
      path.startsWith(pageFieldPath(page, `${section.id}.props.`)),
  );
}

/**
 * The checks on the translations of registered section text, which need the
 * installation's component registry. `isSiteDefinitionWithPageComponents`
 * runs it after the base check. It throws a `TypeError` whose message names
 * the rule.
 *
 * - Every translation inside a registered section names a text prop of that
 *   section, on the page that holds it, with the type of that prop.
 * - With each language's translations written in, every section still passes
 *   its component's own rules. So a translation cannot hold text the
 *   component would refuse, such as an empty title.
 */
export function assertRegisteredTranslationsValid(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry,
): void {
  const fields = new Map(
    listTranslatableSiteFields(definition, pageComponents).map((field) => [
      field.path,
      field,
    ]),
  );
  const languagesWithRegisteredText = new Set<string>();
  for (const page of definition.pages) {
    for (const [language, entries] of Object.entries(page.translations ?? {})) {
      for (const [path, translation] of Object.entries(entries)) {
        if (!isRegisteredSectionPath(page, path)) continue;
        const field = fields.get(path);
        if (
          field === undefined ||
          field.owner.kind !== "page" ||
          field.owner.pageId !== page.id
        ) {
          refuse("translation_field_invalid");
        }
        requireTranslationType(field, translation);
        languagesWithRegisteredText.add(language);
      }
    }
  }
  for (const language of languagesWithRegisteredText) {
    const translated = translatedDefinition(definition, language, pageComponents);
    for (const page of translated.pages) {
      for (const section of page.sections) {
        if (
          section.type === "registered" &&
          !pageComponents.validate(section).ok
        ) {
          refuse("translation_value_invalid");
        }
      }
    }
  }
}

/**
 * Whether a site's addresses have a language segment: it has more than one
 * language, or it puts the language in its addresses (ADR-0056).
 */
export function usesLanguageAddresses(definition: SiteDefinition): boolean {
  const { languages } = definition.site;
  return languages.addressMode === "prefixed" || new Set(languages.available).size > 1;
}

/**
 * A page web address in `language` (the default language when absent) that
 * is a site language tag, or `null` when there is none (#525).
 *
 * A language tag is a reserved first path segment once a site has more than
 * one language or puts the language in its addresses, so no page may take one
 * as its web address in any language. A site with one language and today's
 * addresses has no language segment, so an upgraded page keeps its slug
 * (ADR-0056).
 */
export function languageTagSlug(
  definition: SiteDefinition,
  language: string = definition.site.languages.default,
): string | null {
  if (!usesLanguageAddresses(definition)) return null;
  const tags = new Set(
    definition.site.languages.available.map((tag) => tag.toLowerCase()),
  );
  for (const slug of pageSlugsByLanguage(definition).get(language)?.values() ?? []) {
    if (tags.has(slug)) return slug;
  }
  return null;
}

/**
 * A page's web address in `language`: its own translation of the address,
 * or its default-language address when it has none. It is written as the
 * field's write step writes it, trimmed (#525).
 */
export function pageSlugInLanguage(
  definition: SiteDefinition,
  page: SitePage,
  language: string,
): string {
  if (language === definition.site.languages.default) return page.slug;
  const own = page.translations?.[language]?.[`${page.id}.slug`]?.value;
  return typeof own === "string" ? own.trim() : page.slug;
}

/**
 * Each page's web address in each site language, by language and then by
 * page id (#525). This reads the stored translations only, so it is cheap.
 * It gives the same addresses as the translated definition each language's
 * check reads.
 */
export function pageSlugsByLanguage(
  definition: SiteDefinition,
): ReadonlyMap<string, ReadonlyMap<string, string>> {
  return new Map(
    definition.site.languages.available.map((language) => [
      language,
      new Map(
        definition.pages.map((page) => [
          page.id,
          pageSlugInLanguage(definition, page, language),
        ]),
      ),
    ]),
  );
}

/** The web addresses of the pages shown in `language` (#525). */
export function shownPageSlugsIn(
  definition: SiteDefinition,
  language: string,
): ReadonlySet<string> {
  return new Set(
    definition.pages
      .filter((page) => isShownInLanguage(page, language))
      .map((page) => pageSlugInLanguage(definition, page, language)),
  );
}

/**
 * The definition with one translation taken out, so the field shows its
 * default-language text again. An empty language map and an empty
 * `translations` map are taken out too, because "none" has one stored form
 * (ADR-0056 section 5). A translation that does not exist is no change.
 */
export function clearTranslation(
  definition: SiteDefinition,
  language: string,
  path: string,
): SiteDefinition {
  const without = <Owner extends Readonly<{ translations?: Translations }>>(
    owner: Owner,
  ): Owner => {
    if (owner.translations?.[language]?.[path] === undefined) return owner;
    const { [path]: _removed, ...rest } = owner.translations[language]!;
    const { [language]: _language, ...otherLanguages } = owner.translations;
    const translations: Translations =
      Object.keys(rest).length === 0
        ? otherLanguages
        : { ...otherLanguages, [language]: rest };
    const copy = { ...owner };
    if (Object.keys(translations).length === 0) {
      delete (copy as { translations?: Translations }).translations;
    } else {
      (copy as { translations?: Translations }).translations = translations;
    }
    return copy;
  };
  return {
    ...definition,
    site: without(definition.site),
    pages: definition.pages.map(without),
    blog: { ...definition.blog, posts: definition.blog.posts.map(without) },
  };
}

/**
 * Whether a post translation is the main image description of a post that
 * has no main image. It is the one translation with no field that still
 * loads (#374). Only a save of its own post takes it out
 * (`prunePostTranslations`), so a write to anything else leaves that post,
 * and its content hash, as it is.
 */
function isDescriptionWithoutPicture(post: BlogPost, path: string): boolean {
  return post.mainImage === null && path === postMainImageAltPath(post.id);
}

/** One translation whose field no longer exists on its owner. */
type TranslationWithNoField = TranslationClear &
  Readonly<{ postId?: BlogPost["id"]; descriptionWithoutPicture: boolean }>;

/**
 * Every translation whose field no longer exists on its owner. Without
 * `pageComponents`, a translation inside a registered section is not listed,
 * because only the registry knows which of its props are text.
 */
function translationsWithNoField(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry | undefined,
): TranslationWithNoField[] {
  const fields = new Map(
    listTranslatableSiteFields(definition, pageComponents).map((field) => [
      field.path,
      field,
    ]),
  );
  const found: TranslationWithNoField[] = [];
  const collect = (
    translations: Translations | undefined,
    owns: (owner: TranslatableFieldOwner) => boolean,
    keepWithoutRegistry: (path: string) => boolean = () => false,
    post?: BlogPost,
  ) => {
    for (const [language, entries] of Object.entries(translations ?? {})) {
      for (const path of Object.keys(entries)) {
        const field = fields.get(path);
        if (field !== undefined && owns(field.owner)) continue;
        if (pageComponents === undefined && keepWithoutRegistry(path)) continue;
        found.push({
          language,
          path,
          ...(post === undefined ? {} : { postId: post.id }),
          descriptionWithoutPicture:
            post !== undefined && isDescriptionWithoutPicture(post, path),
        });
      }
    }
  };
  collect(definition.site.translations, (owner) => owner.kind === "site");
  for (const page of definition.pages) {
    collect(
      page.translations,
      (owner) => owner.kind === "page" && owner.pageId === page.id,
      (path) => isRegisteredSectionPath(page, path),
    );
  }
  for (const post of definition.blog.posts) {
    collect(
      post.translations,
      (owner) => owner.kind === "post" && owner.postId === post.id,
      undefined,
      post,
    );
  }
  return found;
}

function withoutTranslations(
  definition: SiteDefinition,
  translations: ReadonlyArray<TranslationClear>,
): SiteDefinition {
  return translations.reduce(
    (result, { language, path }) => clearTranslation(result, language, path),
    definition,
  );
}

/**
 * The section with `language` added to or taken out of its `hiddenIn` list.
 * An empty list is taken out, because "shown everywhere" has one stored form.
 * The page's section operations (`hide_in`, `show_in`) and the editor's
 * "Hide in French" (`setSectionHiddenIn`) both use it.
 */
export function withSectionHiddenIn(
  section: PageSection,
  hidden: boolean,
  language: string,
): PageSection {
  const others = (section.hiddenIn ?? []).filter((tag) => tag !== language);
  const hiddenIn = hidden ? [...others, language] : others;
  const { hiddenIn: _previous, ...rest } = section;
  return (
    hiddenIn.length === 0 ? rest : { ...rest, hiddenIn }
  ) as PageSection;
}

/**
 * The definition with one section hidden in, or shown in, one language
 * (spec #291 section 4.5). An empty `hiddenIn` list is taken out, because
 * "shown in every language" has one stored form (ADR-0056 section 5). A
 * section the page does not hold is no change.
 *
 * Which languages a section is hidden in is a layout choice, so a save
 * carries it in the page composition.
 */
export function setSectionHiddenIn(
  definition: SiteDefinition,
  pageId: string,
  sectionId: string,
  language: string,
  hidden: boolean,
): SiteDefinition {
  const page = definition.pages.find(({ id }) => id === pageId);
  if (page === undefined || !page.sections.some(({ id }) => id === sectionId)) {
    return definition;
  }
  return {
    ...definition,
    pages: definition.pages.map((candidate) =>
      candidate.id !== pageId
        ? candidate
        : {
            ...candidate,
            sections: candidate.sections.map((section) =>
              section.id === sectionId
                ? withSectionHiddenIn(section, hidden, language)
                : section,
            ),
          },
    ),
  };
}

/**
 * The definition with every translation taken out whose field no longer
 * exists on its owner. A section removed in any language is removed from the
 * shared layout, so its translations go with it (spec #291 section 4.5,
 * ADR-0056 "Consequences"). The same is true for a removed list item.
 *
 * Without `pageComponents`, a translation inside a registered section is
 * kept, because only the registry knows which of its props are text.
 *
 * The main image description of a post with no main image is kept. It still
 * loads, and only a save of its own post takes it out
 * (`prunePostTranslations`, #374).
 */
export function pruneTranslations(
  definition: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  return withoutTranslations(
    definition,
    translationsWithNoField(definition, pageComponents).filter(
      ({ descriptionWithoutPicture }) => !descriptionWithoutPicture,
    ),
  );
}

/**
 * The definition with every translation of one post taken out whose field
 * the post no longer has, including the main image description of a post
 * with no main image (#374). Nothing outside that post changes. Only the
 * default-language save of the post (`editBlogPostDefinition`) calls this,
 * so that save changes no other post.
 */
export function prunePostTranslations(
  definition: SiteDefinition,
  postId: BlogPost["id"],
): SiteDefinition {
  return withoutTranslations(
    definition,
    translationsWithNoField(definition, undefined).filter(
      (translation) => translation.postId === postId,
    ),
  );
}

/** What the editor draws for one language. */
export type EditorLanguageView = Readonly<{
  /**
   * The stored definition with this language's translations written into the
   * fields. Nothing is taken out: hidden sections, the translations maps and
   * the language lists stay, so a change made on this view can be turned
   * back into a stored draft (`applyLanguageViewChange`). A field with no
   * translation shows its default-language text.
   */
  definition: SiteDefinition;
  /**
   * The field paths shown in this language that have default-language text
   * and no translation: the texts that "need French". A web address is never
   * here (decision 4). An SEO title or description is, because the owner
   * still has to write it. Empty in the default language.
   */
  missingPaths: ReadonlySet<string>;
  /**
   * The translations shown in this language whose default-language text
   * changed after they were written or last confirmed (decision 14), keyed
   * by field path. Each holds the old default-language text (`basis`), the
   * current one (`current`) and the translation (`value`), so the editor can
   * show the old and the new text side by side. Empty in the default
   * language.
   */
  outOfDate: ReadonlyMap<string, OutOfDateTranslation>;
}>;

/** One translation to check: what it was written against, and what is there now. */
export type OutOfDateTranslation = Readonly<{
  /**
   * The default-language text when the translation was written. Absent when
   * the translation was not checked against any default-language text
   * (#391): the editor then shows it as not checked yet.
   */
  basis?: TranslationText;
  /** The default-language text now. */
  current: TranslationText;
  /** The translation as it is stored. */
  value: TranslationText;
}>;

/**
 * The definition as the editor draws it in one language (spec #291 section
 * 4.1). The editor's working state stays the whole stored definition; this is
 * only what the canvas and the field list show.
 */
export function editorLanguageView(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): EditorLanguageView {
  if (language === definition.site.languages.default) {
    return { definition, missingPaths: new Set(), outOfDate: new Map() };
  }
  const shownPaths = new Set(
    listTranslatableSiteFields(
      languageView(definition, language, pageComponents).definition,
      pageComponents,
    ).map(({ path }) => path),
  );
  const stored = translationsInLanguage(definition, language);
  const fields = listTranslatableSiteFields(definition, pageComponents);
  const missingPaths = new Set(
    fields
      .filter(
        (field) =>
          field.role !== "slug" &&
          shownPaths.has(field.path) &&
          !stored.has(field.path) &&
          hasText(field),
      )
      .map(({ path }) => path),
  );
  const outOfDate = new Map<string, OutOfDateTranslation>();
  for (const field of fields) {
    const translation = stored.get(field.path);
    if (
      translation === undefined ||
      !shownPaths.has(field.path) ||
      !isTranslationOutOfDate(translation, field.value)
    ) {
      continue;
    }
    outOfDate.set(field.path, {
      ...(translation.basis === undefined ? {} : { basis: translation.basis }),
      current: field.value,
      value: translation.value,
    });
  }
  return {
    definition: translatedDefinition(definition, language, pageComponents),
    missingPaths,
    outOfDate,
  };
}

/** One text a translator must write or check in one language. */
export type TranslationWorkItem = Readonly<{
  path: string;
  format: TranslatableSiteField["format"];
  owner: TranslatableFieldOwner;
  defaultValue: TranslationText;
}> &
  (
    | Readonly<{ status: "missing" }>
    | Readonly<{
        status: "outOfDate";
        /**
         * The default-language text when the translation was written.
         * Absent when it was not checked against any (#391).
         */
        basis?: TranslationText;
        /** The translation as it is stored. */
        value: TranslationText;
      }>
  );

/**
 * The field paths a page's translation count covers, in field-list order:
 * every field whose page is this page, and every field of the whole site (the
 * site name, the navigation, the footer), because those show on every page.
 *
 * A post's texts are not here. They are not on the page, and a post counts
 * its own texts (`translationCounts`). Issue #300 decided this: before, one
 * missing post title counted on every page.
 *
 * The page editor's count, the page list and the MCP page count all use this
 * list, so the three never differ.
 */
export function editorPageFieldPaths(
  definition: SiteDefinition,
  pageId: string,
  pageComponents?: PageComponentRegistry,
): string[] {
  const postPaths = blogPostFieldPaths(definition, pageComponents);
  return listEditableSiteFields(definition, pageComponents)
    .filter(
      (field) =>
        !postPaths.has(field.path) &&
        (field.pageId === undefined || field.pageId === pageId),
    )
    .map(({ path }) => path);
}

/** How many texts of one page or post one language still needs. */
export type TranslationCounts = Readonly<{
  /** Texts with no translation: the texts "to write". */
  missing: number;
  /** Translations whose default-language text changed: the texts "to check". */
  outOfDate: number;
}>;

function countWork(items: ReadonlyArray<TranslationWorkItem>): TranslationCounts {
  return {
    missing: items.filter(({ status }) => status === "missing").length,
    outOfDate: items.filter(({ status }) => status === "outOfDate").length,
  };
}

/**
 * The texts of one page that one language still needs, in the order the page
 * editor's field list shows them (spec #291 section 5.9). `missing` are the
 * texts "to write" and `outOfDate` the texts "to check".
 *
 * The page's texts are the paths `editorPageFieldPaths` gives: the page's own
 * texts and the texts of the whole site. A post's texts are not here.
 *
 * This is the one page count. The page editor walks these lists, and
 * `translationCounts` counts them for the page list and MCP, so the three
 * never differ. `view` is the language's `editorLanguageView`.
 */
export function pageTranslationTexts(
  definition: SiteDefinition,
  view: Pick<EditorLanguageView, "missingPaths" | "outOfDate">,
  pageId: string,
  pageComponents?: PageComponentRegistry,
): Readonly<{ missing: string[]; outOfDate: string[] }> {
  const paths = editorPageFieldPaths(definition, pageId, pageComponents);
  return {
    missing: paths.filter((path) => view.missingPaths.has(path)),
    outOfDate: paths.filter((path) => view.outOfDate.has(path)),
  };
}

/**
 * The counts of texts to write and texts to check in one language, for each
 * page and each post (spec #291 sections 4.1 and 5.9).
 *
 * A page counts the lists `pageTranslationTexts` gives. A post counts its own
 * texts. The page list, the page editor and MCP all read this count. Every
 * count is zero in the default language.
 */
export function translationCounts(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): Readonly<{
  page(pageId: string): TranslationCounts;
  post(postId: string): TranslationCounts;
}> {
  if (language === definition.site.languages.default) {
    const none: TranslationCounts = { missing: 0, outOfDate: 0 };
    return { page: () => none, post: () => none };
  }
  const view = editorLanguageView(definition, language, pageComponents);
  const work = translationWork(definition, language, pageComponents);
  return {
    page(pageId) {
      const texts = pageTranslationTexts(definition, view, pageId, pageComponents);
      return { missing: texts.missing.length, outOfDate: texts.outOfDate.length };
    },
    post(postId) {
      return countWork(
        work.filter(
          ({ owner }) => owner.kind === "post" && owner.postId === postId,
        ),
      );
    },
  };
}

/**
 * Every text one language still needs, in field-list order (spec #291
 * section 5.9). A missing text is a path the editor marks as missing
 * (`editorLanguageView`). An out-of-date text is a stored translation whose
 * `basis` is not the current default-language text (decision 14). A field
 * not shown in the language is not listed. Empty in the default language.
 */
export function translationWork(
  definition: SiteDefinition,
  language: string,
  pageComponents?: PageComponentRegistry,
): ReadonlyArray<TranslationWorkItem> {
  if (language === definition.site.languages.default) return [];
  const { missingPaths, outOfDate } = editorLanguageView(
    definition,
    language,
    pageComponents,
  );
  return listTranslatableSiteFields(definition, pageComponents).flatMap(
    (field): TranslationWorkItem[] => {
      const base = {
        path: field.path,
        format: field.format,
        owner: field.owner,
        defaultValue: field.value,
      };
      if (missingPaths.has(field.path)) return [{ ...base, status: "missing" }];
      const check = outOfDate.get(field.path);
      if (check === undefined) return [];
      return [
        {
          ...base,
          status: "outOfDate",
          ...(check.basis === undefined ? {} : { basis: check.basis }),
          value: check.value,
        },
      ];
    },
  );
}

function translatableValues(
  definition: SiteDefinition,
  pageComponents: PageComponentRegistry | undefined,
): Map<string, TranslationText> {
  return new Map(
    listTranslatableSiteFields(definition, pageComponents).map((field) => [
      field.path,
      field.value,
    ]),
  );
}

/**
 * Turn a change made on the editor's view of a non-default language back into
 * the stored draft (spec #291 section 4.6).
 *
 * - The layout is shared: the order of sections, added and removed sections,
 *   section styles, photos and links are taken from `after` as they are.
 * - The default-language text of every field that already existed stays as
 *   it is stored. Text the owner changed in the view becomes a translation in
 *   `language`, with `basis` set to a copy of the current default-language
 *   text.
 * - A field that is new in `after`, such as the text of a new section, keeps
 *   its text as default-language text. There was no stored text to keep.
 * - Translations of fields that no longer exist are taken out.
 *
 * `before` is the view the change was made on. In the default language the
 * view is the definition, so `after` is returned as it is.
 */
export function applyLanguageViewChange(
  definition: SiteDefinition,
  language: string,
  before: SiteDefinition,
  after: SiteDefinition,
  pageComponents?: PageComponentRegistry,
): SiteDefinition {
  if (language === definition.site.languages.default) return after;
  const storedValues = translatableValues(definition, pageComponents);
  const beforeValues = translatableValues(before, pageComponents);
  const afterValues = translatableValues(after, pageComponents);
  const restored = new Map<string, TranslationText>();
  for (const path of afterValues.keys()) {
    const stored = storedValues.get(path);
    if (stored !== undefined) restored.set(path, stored);
  }
  let result = withTranslatableFieldValues(after, restored, pageComponents);
  for (const [path, value] of afterValues) {
    const shown = beforeValues.get(path);
    if (shown === undefined || canonicalJson(shown) === canonicalJson(value)) {
      continue;
    }
    result = setTranslation(result, language, path, value, pageComponents);
  }
  return pruneTranslations(result, pageComponents);
}

/** One translation written between two drafts. */
export type TranslationWrite = Readonly<{
  language: string;
  path: string;
  value: TranslationText;
}>;

/** One translation removed between two drafts. */
export type TranslationClear = Readonly<{ language: string; path: string }>;

function everyTranslation(
  definition: SiteDefinition,
): Map<string, TranslationClear & Readonly<{ translation: Translation }>> {
  const found = new Map<
    string,
    TranslationClear & Readonly<{ translation: Translation }>
  >();
  const owners: ReadonlyArray<Readonly<{ translations?: Translations }>> = [
    definition.site,
    ...definition.pages,
    ...definition.blog.posts,
  ];
  for (const owner of owners) {
    for (const [language, entries] of Object.entries(owner.translations ?? {})) {
      for (const [path, translation] of Object.entries(entries)) {
        found.set(JSON.stringify([language, path]), { language, path, translation });
      }
    }
  }
  return found;
}

/**
 * The translations `after` writes or removes compared with `before`. A
 * translation whose text or `basis` differs is written again, so a save also
 * carries a confirmation. The editor sends these with a save, because the
 * ordinary field edits carry only default-language text.
 */
export function translationChanges(
  before: SiteDefinition,
  after: SiteDefinition,
): Readonly<{
  written: ReadonlyArray<TranslationWrite>;
  cleared: ReadonlyArray<TranslationClear>;
}> {
  const previous = everyTranslation(before);
  const next = everyTranslation(after);
  const written: TranslationWrite[] = [];
  const cleared: TranslationClear[] = [];
  for (const [key, { language, path, translation }] of next) {
    const old = previous.get(key)?.translation;
    if (old === undefined || canonicalJson(old) !== canonicalJson(translation)) {
      written.push({ language, path, value: translation.value });
    }
  }
  for (const [key, { language, path }] of previous) {
    if (!next.has(key)) cleared.push({ language, path });
  }
  return { written, cleared };
}

/**
 * The translation part of one save: each translation to write, and each
 * translation to clear.
 */
export type TranslationSaveChanges = Readonly<{
  edits: ReadonlyArray<SiteDefinitionEdit>;
  cleared: ReadonlyArray<TranslationClear>;
}>;

/**
 * The translations a save must carry, as the save command takes them. Each
 * translation `working` writes becomes a field edit that names its language,
 * with rich text serialized. Each translation it takes out from a stored
 * field is listed in `cleared`. The server sets each `basis` again when it
 * writes, unless the edit carries the `basis` the owner checked (#300). A
 * working translation with no `basis` gives `basis: null`, so the server
 * stores it with no basis and it stays out of date (#391).
 *
 * This is the only function that turns translation changes into save edits.
 * The page editor calls it. The MCP write tools (#298) must call it too.
 *
 * The caller must give the component registry of its site. Without it, the
 * text of a registered section has no field (ADR-0059 section 3), so its
 * translations are neither written nor cleared. The argument is required, so
 * that leaving it out is a choice a caller can see.
 */
export function translationSaveChanges(
  persisted: SiteDefinition,
  working: SiteDefinition,
  pageComponents: PageComponentRegistry | undefined,
): TranslationSaveChanges {
  const workingFields = listTranslatableSiteFields(working, pageComponents);
  const formats = new Map(
    workingFields.map((field) => [field.path, field.format]),
  );
  // The default-language text this save leaves in each field: the server
  // writes the save's own default-language edits first (#300).
  const savedDefault = new Map(
    workingFields.map((field) => [field.path, canonicalJson(field.value)]),
  );
  const workingTranslations = everyTranslation(working);
  // A translation checked against other text than the save leaves carries
  // that text as its `basis`, compared in its stored form. Otherwise the
  // server sets the same basis itself, so the edit carries none. A
  // translation with no basis carries `null` (#391).
  const checkedAgainst = (
    language: string,
    path: string,
  ): TranslationText | null | undefined => {
    const translation = workingTranslations.get(JSON.stringify([language, path]))
      ?.translation;
    if (translation === undefined) return undefined;
    const { basis } = translation;
    if (basis === undefined) return null;
    return canonicalJson(basis) === savedDefault.get(path) ? undefined : basis;
  };
  // A translation can only be cleared from a field the stored draft has.
  const storedPaths = new Set(
    listTranslatableSiteFields(persisted, pageComponents).map(({ path }) => path),
  );
  const { written, cleared } = translationChanges(persisted, working);
  return {
    edits: written.flatMap(({ language, path, value }): SiteDefinitionEdit[] => {
      const format = formats.get(path);
      if (format === undefined) return [];
      const basis = checkedAgainst(language, path);
      return [
        format === "richText"
          ? {
              path,
              format,
              value: serializeRichTextDocument(value as RichTextDocument),
              language,
              ...(basis === undefined
                ? {}
                : {
                    basis:
                      basis === null
                        ? null
                        : serializeRichTextDocument(basis as RichTextDocument),
                  }),
            }
          : {
              path,
              format,
              value: value as string,
              language,
              ...(basis === undefined ? {} : { basis: basis as string | null }),
            },
      ];
    }),
    cleared: cleared.filter(({ path }) => storedPaths.has(path)),
  };
}
