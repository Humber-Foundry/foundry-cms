import {
  blankTextRefusal,
  editorLanguageView,
  listEditableSiteFields,
  parseSeoKeywords,
  parseSerializedRichTextDocument,
  postSlugPattern,
  postSlugRefusal,
  richTextDocumentHasVisibleText,
  seoFieldHints,
  seoKeywordLimit,
  serializedRichTextHasNoVisibleText,
  serializeRichTextDocument,
  setTranslation,
  type BlogPost,
  type BlogPostId,
  type OutOfDateTranslation,
  type RichTextDocument,
  type SiteDefinition,
  type Translations,
  type TranslationText,
} from "@humber-foundry/site-definition";

/**
 * The post composer's rules for writing a post in a site language (#398).
 * The composer uses the same language view as the page editor
 * (`editorLanguageView`), on a draft that holds the post as the composer
 * shows it now.
 */

/** The texts of a post the composer shows, by the name the composer uses. */
export type PostTextKey =
  | "title"
  | "slug"
  | "excerpt"
  | "body"
  | "mainImageAlt"
  | "seoTitle"
  | "seoDescription"
  | "seoKeywords"
  | "shareImageAlt";

const fieldOfKey: Readonly<Record<PostTextKey, string>> = {
  title: "title",
  slug: "slug",
  excerpt: "excerpt",
  body: "body",
  mainImageAlt: "mainImage.alt",
  seoTitle: "seo.title",
  seoDescription: "seo.description",
  seoKeywords: "seo.keywords",
  shareImageAlt: "seo.shareImage.alt",
};

/** The field path of one text of a post, such as `<postId>.mainImage.alt`. */
export function postTextPath(postId: BlogPostId, key: PostTextKey): string {
  return `${postId}.${fieldOfKey[key]}`;
}

/** The post fields the composer writes in the default language. */
export type ComposerPost = Omit<
  BlogPost,
  "id" | "revision" | "collectionState" | "targetVisibility"
>;

/**
 * The draft with one post as the composer shows it now: the default-language
 * text of the form, and the translations written so far. Nothing else in
 * the draft changes. A new post is not in the draft yet, so it is added at
 * the end, as the create adds it.
 */
export function withComposerPost(
  definition: SiteDefinition,
  postId: BlogPostId,
  post: ComposerPost,
): SiteDefinition {
  if (!definition.blog.posts.some(({ id }) => id === postId)) {
    return {
      ...definition,
      blog: {
        ...definition.blog,
        posts: [
          ...definition.blog.posts,
          {
            ...post,
            id: postId,
            revision: 1,
            collectionState: "active",
            targetVisibility: "public",
          },
        ],
      },
    };
  }
  return {
    ...definition,
    blog: {
      ...definition.blog,
      posts: definition.blog.posts.map((stored) => {
        if (stored.id !== postId) return stored;
        const {
          translations: _translations,
          languages: _languages,
          ...kept
        } = stored;
        return { ...kept, ...post };
      }),
    },
  };
}

/** What the composer shows for one post in one language. */
export type PostLanguageView = Readonly<{
  /** Each text in the language, or the default text when it has none. */
  texts: Readonly<Partial<Record<PostTextKey, string>>>;
  /** The texts with default-language text and no translation. */
  missing: ReadonlySet<PostTextKey>;
  /** The translations whose default-language text changed. */
  outOfDate: ReadonlyMap<PostTextKey, OutOfDateTranslation>;
}>;

/**
 * One post in one language, from the same language view the page editor
 * draws (`editorLanguageView`). A rich-text value is serialized, as the
 * composer's body editor takes it.
 */
export function postLanguageView(
  working: SiteDefinition,
  postId: BlogPostId,
  language: string,
): PostLanguageView {
  const view = editorLanguageView(working, language);
  const fields = new Map(
    listEditableSiteFields(view.definition).map((field) => [field.path, field]),
  );
  // A written translation is shown as it is stored. The view writes it
  // through the field, which can change it: the main image description is
  // trimmed, so a space typed at the end would be taken out at once.
  const stored =
    working.blog.posts.find(({ id }) => id === postId)?.translations?.[language] ?? {};
  const texts: Partial<Record<PostTextKey, string>> = {};
  const missing = new Set<PostTextKey>();
  const outOfDate = new Map<PostTextKey, OutOfDateTranslation>();
  for (const key of Object.keys(fieldOfKey) as PostTextKey[]) {
    const path = postTextPath(postId, key);
    const field = fields.get(path);
    const translation = stored[path];
    if (field !== undefined) {
      texts[key] =
        translation === undefined
          ? field.value
          : typeof translation.value === "string"
            ? translation.value
            : serializeRichTextDocument(translation.value as RichTextDocument);
    }
    if (view.missingPaths.has(path)) missing.add(key);
    const check = view.outOfDate.get(path);
    if (check !== undefined) outOfDate.set(key, check);
  }
  return { texts, missing, outOfDate };
}

/**
 * The post's translations after one text is written in `language`. It is
 * the page editor's write (`setTranslation`): the `basis` is a copy of the
 * default-language text now, so writing a translation also confirms it.
 */
export function writePostText(
  working: SiteDefinition,
  postId: BlogPostId,
  language: string,
  key: PostTextKey,
  value: TranslationText | string,
): Translations | undefined {
  const text =
    key === "body" && typeof value === "string"
      ? parseSerializedRichTextDocument(value)
      : value;
  const next = setTranslation(working, language, postTextPath(postId, key), text);
  return next.blog.posts.find(({ id }) => id === postId)?.translations;
}

/**
 * The post's translations as a save stores them: each plain text without
 * spaces at its start and end, as the default-language text is saved. The
 * field keeps what the owner types until then, so a space typed between
 * two words is not taken out while they type. Rich text is kept as it is.
 */
export function trimmedPostTranslations(
  translations: Translations | undefined,
): Translations | undefined {
  if (translations === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(translations).map(([language, entries]) => [
      language,
      Object.fromEntries(
        Object.entries(entries).map(([path, entry]) => [
          path,
          typeof entry.value === "string"
            ? { ...entry, value: entry.value.trim() }
            : entry,
        ]),
      ),
    ]),
  );
}

/** The texts of a post in the order the composer shows them. */
const formOrder: ReadonlyArray<PostTextKey> = [
  "title",
  "mainImageAlt",
  "body",
  "excerpt",
  "slug",
  "seoTitle",
  "seoDescription",
  "seoKeywords",
  "shareImageAlt",
];

/**
 * The plain texts of a post that may not be blank: the field rule requires
 * them (#521). The rule below and `sentPostTranslations` both read it.
 */
const requiredPlainTexts: ReadonlyArray<PostTextKey> = ["title", "slug", "excerpt"];

/** Why the composer refuses one text on Save, or `null` (#521). */
function postTextRefusal(key: PostTextKey, value: string): string | null {
  if (requiredPlainTexts.includes(key) && value.trim() === "") {
    return blankTextRefusal;
  }
  // With noValidate, the browser no longer checks the form of the address.
  if (key === "slug" && !postSlugPattern.test(value)) return postSlugRefusal;
  // The one rule for a blank rich text (#516): a picture is not text.
  if (key === "body" && serializedRichTextHasNoVisibleText(value)) {
    return blankTextRefusal;
  }
  if (key === "seoKeywords" && parseSeoKeywords(value).length > seoKeywordLimit) {
    return seoFieldHints.tooManyKeywords;
  }
  return null;
}

/**
 * Every text the composer refuses on Save (#521): the languages in the order
 * given, and each language's texts in the form's order, so the first one is
 * the field the focus goes to. Each language gives only the texts a save
 * sends in it.
 */
export function postTextRefusals(
  languages: ReadonlyArray<
    Readonly<{ language: string; texts: Partial<Record<PostTextKey, string>> }>
  >,
): ReadonlyArray<Readonly<{ language: string; key: PostTextKey; reason: string }>> {
  return languages.flatMap(({ language, texts }) =>
    formOrder.flatMap((key) => {
      const value = texts[key];
      const reason = value === undefined ? null : postTextRefusal(key, value);
      return reason === null ? [] : [{ language, key, reason }];
    }),
  );
}

/**
 * The translations a save sends (#521). A title, web address, summary or
 * body that is blank in a language counts as no translation when the draft
 * had no translation of it when the form opened: the Owner typed it and
 * erased it again. It is not refused and not sent, and the form still shows
 * it. A translation the draft had is kept, so the check refuses it when it
 * is blank, as the field rule does.
 */
export function sentPostTranslations(
  translations: Translations | undefined,
  opened: Translations | undefined,
  postId: BlogPostId,
): Translations | undefined {
  if (translations === undefined) return undefined;
  const bodyPath = postTextPath(postId, "body");
  const plainPaths = requiredPlainTexts.map((key) => postTextPath(postId, key));
  const isBlank = (path: string, value: TranslationText) => {
    if (plainPaths.includes(path)) {
      return typeof value === "string" && value.trim() === "";
    }
    // A body with a picture or any other content is typed content, so it
    // is checked and refused, never left out. Only empty paragraphs are.
    if (path === bodyPath) {
      return (
        typeof value !== "string" &&
        value.children.every((block) => block.type === "paragraph") &&
        !richTextDocumentHasVisibleText(value)
      );
    }
    return false;
  };
  // A language with no text left is left out, so no empty map is sent.
  return Object.fromEntries(
    Object.entries(translations).flatMap(([language, entries]) => {
      const sent = Object.entries(entries).filter(
        ([path, { value }]) =>
          opened?.[language]?.[path] !== undefined || !isBlank(path, value),
      );
      return sent.length === 0 ? [] : [[language, Object.fromEntries(sent)] as const];
    }),
  );
}
