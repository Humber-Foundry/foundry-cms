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
  listTranslatableSiteFields,
  serializeSiteDefinitionRichTextForPublication,
  withTranslatableFieldValues,
  type PublishedRichTextArtifact,
  type TranslatableFieldOwner,
  type TranslatableSiteField,
} from "./editable-fields";
import { homePageSlug, reservedPageSlugs } from "./pages";
import type { PageComponentRegistry } from "./page-component-registry";
import { validateRichTextDocument, type RichTextDocument } from "./rich-text";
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
 * the current default-language value is no longer the same.
 */
export function isTranslationOutOfDate(
  translation: Translation,
  currentDefaultValue: TranslationText,
): boolean {
  return canonicalJson(translation.basis) !== canonicalJson(currentDefaultValue);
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

/** The translation of one field in one language, or `undefined`. */
export function findTranslation(
  definition: SiteDefinition,
  language: string,
  path: string,
): Translation | undefined {
  const field = listTranslatableSiteFields(definition).find(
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
 * confirms it.
 */
export function setTranslation(
  definition: SiteDefinition,
  language: string,
  path: string,
  value: TranslationText,
): SiteDefinition {
  const { languages } = definition.site;
  if (language === languages.default || !languages.available.includes(language)) {
    throw new TranslationRefusedError("translation_language_invalid");
  }
  const field = listTranslatableSiteFields(definition).find(
    (candidate) => candidate.path === path,
  );
  if (field === undefined) {
    throw new TranslationRefusedError("translation_field_invalid");
  }
  if ((typeof value === "string") !== (field.format === "plainText")) {
    throw new TranslationRefusedError("translation_value_invalid");
  }
  const entry: Translation = {
    value: structuredClone(value),
    basis: structuredClone(field.value),
  };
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
function translatedDefinition(
  definition: SiteDefinition,
  language: string,
): SiteDefinition {
  const values = new Map<string, TranslationText>();
  for (const [path, translation] of translationsInLanguage(definition, language)) {
    values.set(path, translation.value);
  }
  return withTranslatableFieldValues(definition, values);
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

  const fields = new Map(
    listTranslatableSiteFields(definition).map((field) => [field.path, field]),
  );
  const checkOwner = (
    translations: Translations | undefined,
    ownsField: (owner: TranslatableFieldOwner) => boolean,
  ) => {
    for (const [language, entries] of Object.entries(translations ?? {})) {
      if (language === languages.default || !available.has(language)) {
        refuse("translation_language_invalid");
      }
      for (const [path, translation] of Object.entries(entries)) {
        const field = fields.get(path);
        if (field === undefined || !ownsField(field.owner)) {
          refuse("translation_field_invalid");
        }
        for (const text of [translation.value, translation.basis]) {
          if (field.format === "plainText") {
            if (typeof text !== "string") refuse("translation_type_invalid");
          } else {
            if (typeof text === "string") refuse("translation_type_invalid");
            validateRichTextDocument(text as RichTextDocument);
          }
        }
      }
    }
  };
  checkOwner(definition.site.translations, (owner) => owner.kind === "site");
  for (const page of definition.pages) {
    checkOwner(
      page.translations,
      (owner) => owner.kind === "page" && owner.pageId === page.id,
    );
  }
  for (const post of definition.blog.posts) {
    checkOwner(
      post.translations,
      (owner) => owner.kind === "post" && owner.postId === post.id,
    );
  }

  const usesLanguageAddresses =
    languages.addressMode === "prefixed" || available.size > 1;
  const languageTags = new Set(
    languages.available.map((language) => language.toLowerCase()),
  );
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
    const plain = {
      ...translated,
      site: withoutLanguageFields(translated.site, ["translations"]),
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
    if (usesLanguageAddresses) {
      requireNoLanguageSlug(translated, languageTags);
    }
  }
  if (usesLanguageAddresses) {
    requireNoLanguageSlug(definition, languageTags);
  }
}

/**
 * A language tag is a reserved first path segment once a site has more than
 * one language or puts the language in its addresses, so no page may take one
 * as its web address in any language. A site with one language and today's
 * addresses has no language segment, so an upgraded page keeps its slug
 * (ADR-0056).
 */
function requireNoLanguageSlug(
  definition: SiteDefinition,
  languageTags: ReadonlySet<string>,
): void {
  if (definition.pages.some(({ slug }) => languageTags.has(slug))) {
    refuse("site_page_slug_language");
  }
}
