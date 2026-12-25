"use client";

import { useEffect, useState, type ReactNode } from "react";

import {
  blankTextRefusal,
  formatSeoKeywords,
  imageDescriptionHint,
  languageName,
  parseSeoKeywords,
  parseSerializedRichTextDocument,
  postSlugRefusal,
  seoFieldHints,
  serializeRichTextDocument,
  toSeoShareImage,
  translationSaveChanges,
  type BlogPost,
  type BlogPostId,
  type OutOfDateTranslation,
  type SeoMetadata,
  type SeoShareImage,
  type SerializedRichTextDocument,
  type SiteDefinition,
  type Translations,
  type TranslationSaveChanges,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  listOfLanguageNames,
  translatedLanguagesByPath,
  translationExistsHint,
} from "../src/editor-language";
import {
  postLanguageView,
  postTextPath,
  postTextRefusals,
  sentPostTranslations,
  trimmedPostTranslations,
  withComposerPost,
  writePostText,
  type PostTextKey,
} from "../src/post-composer-language";

import { blogPostPlainText } from "./blog-operations";
import { ChangePhotoField, type EditorMediaContext } from "./change-photo-field";
import {
  BlogPostDateField,
  SharedBlogPostDateNote,
} from "./blog-post-date-field";
import {
  blogPostDateParts,
  readBlogPostDateParts,
  type BlogPostDatePart,
} from "./blog-post-date-fields";
import { ComposerActions, emptyRichTextBody } from "./composer";
import { LanguageSwitch } from "./language-switch";
import { LanguagesField } from "./languages-field";
import { RichTextEditor } from "./rich-text-editor";
import { outOfDateLabel } from "./translation-check";
import {
  TranslationFieldCheck,
  TranslationFieldMarks,
  translationMarkIds,
  useOpenTranslationChecks,
} from "./translation-field-mark";

/** What the writing box hands back when the owner saves. */
export type BlogPostDraft = Readonly<{
  title: string;
  slug: string;
  excerpt: string;
  seo: SeoMetadata;
  mainImage: SeoShareImage | null;
  body: SerializedRichTextDocument;
  /**
   * "This post in" (#398): the languages the post is shown in. The composer
   * of a saved post sends it on every save. A list of every site language
   * is stored as no list, which means every language.
   */
  languages?: ReadonlyArray<string>;
  /** The date shown on the post, sent back as loaded (ADR-0077). */
  publishedOn?: string;
}>;

/**
 * What a saved post's composer needs to write the post in each site
 * language (#398): the draft the post is in, and the post's id.
 */
export type BlogPostComposerDraft = Readonly<{
  definition: SiteDefinition;
  postId: BlogPostId;
}>;

/** The language marks of one composer field in a language that is not the default. */
type FieldLanguage = Readonly<{
  path: string;
  check: OutOfDateTranslation | undefined;
  checkOpen: boolean;
  onToggleCheck(): void;
  outOfDateMark: string;
  missing: boolean;
  missingLabel: string;
  sameLabel: string;
  onSame(): void;
  onStillCorrect(): void;
  defaultLanguage: string;
  disabled: boolean;
}>;

/**
 * One text field of the composer. In the default language it is a plain
 * `<label>` around its input. In another language it carries the page
 * editor's marks: "needs French" with "Same in French", and the out-of-date
 * mark that opens the old and the new default-language text. The marks are
 * buttons, so the field is then a `<div>` and only its name is a `<label>`,
 * as in the page editor's field list.
 */
function ComposerTextField({
  id,
  label,
  className,
  hint,
  language,
  refusal,
  input,
}: {
  id: string;
  label: string;
  className?: string;
  hint?: string;
  language: FieldLanguage | undefined;
  /** Why the form refuses the text, said under the field (#521). */
  refusal?: string;
  /**
   * The control. It gets the ids of the marks and of the refusal that
   * describe it, and whether the text is refused.
   */
  input(describedBy: string | undefined, invalid: boolean): ReactNode;
}) {
  const hintNode =
    hint === undefined || hint === "" ? null : (
      <small className="composer-hint">{hint}</small>
    );
  const invalid = refusal !== undefined;
  const refusalId = `${id}-refusal`;
  // Outside the label, so the sentence is not part of the field's name.
  const refusalNode = invalid ? (
    <small className="composer-error" id={refusalId}>
      {refusal}
    </small>
  ) : null;
  if (language === undefined) {
    return (
      <>
        <label className={className}>
          <span>{label}</span>
          {hintNode}
          {input(invalid ? refusalId : undefined, invalid)}
        </label>
        {refusalNode}
      </>
    );
  }
  const describedBy = [
    ...translationMarkIds(
      language.path,
      language.missing,
      language.check !== undefined,
    ),
    ...(invalid ? [refusalId] : []),
  ].join(" ");
  return (
    <div
      className={[className, "composer-field", language.missing ? "editor-field-missing" : ""]
        .filter((name) => name !== undefined && name !== "")
        .join(" ")}
      data-field-path={language.path}
    >
      <span className="composer-field-name">
        <label htmlFor={id}>{label}</label>
        <TranslationFieldMarks
          path={language.path}
          check={language.check}
          checkOpen={language.checkOpen}
          onToggleCheck={language.onToggleCheck}
          outOfDateMark={language.outOfDateMark}
          missing={language.missing}
          missingLabel={language.missingLabel}
          sameLabel={language.sameLabel}
          disabled={language.disabled}
          onSame={language.onSame}
        />
      </span>
      {hintNode}
      <TranslationFieldCheck
        path={language.path}
        check={language.check}
        open={language.checkOpen}
        defaultLanguage={language.defaultLanguage}
        disabled={language.disabled}
        onStillCorrect={language.onStillCorrect}
      />
      {input(describedBy === "" ? undefined : describedBy, invalid)}
      {refusalNode}
    </div>
  );
}

/** The web address a title suggests: lowercase words joined with hyphens. */
function blogPostSlugFromTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .replace(/[’']/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 120)
    .replace(/-+$/gu, "");
}

/**
 * The summary shown in the blog list. The owner can write one; left empty,
 * the opening lines of the post are used, and an empty post falls back to
 * its title so the saved draft always validates.
 */
function blogPostSummary(
  summary: string,
  body: SerializedRichTextDocument,
  title: string,
): string {
  const written = summary.trim();
  if (written !== "") return written.slice(0, 320);
  const opening = blogPostPlainText(parseSerializedRichTextDocument(body))
    .replace(/\s+/gu, " ")
    .trim();
  const source = opening === "" ? title : opening;
  if (source.length <= 200) return source;
  return `${source.slice(0, 200).replace(/\s+\S*$/u, "")}…`;
}

/**
 * The form for one post: a title, a body you write into, and the
 * details (summary and web address) folded away until they are wanted.
 *
 * It lives on its own screen now — `/dash/blog/new` for a new post and
 * `/dash/blog/<postId>` for a saved one (#230).
 */
export function BlogPostComposer({
  editorId,
  initialPost,
  draft,
  media,
  busy,
  saveLabel,
  newPostDate,
  onSave,
  onCancel,
  onUnsavedChange,
}: {
  editorId: string;
  initialPost?: Pick<
    BlogPost,
    | "title"
    | "slug"
    | "excerpt"
    | "body"
    | "seo"
    | "mainImage"
    | "languages"
    | "translations"
    | "publishedOn"
  >;
  /**
   * The draft of a saved post. With it, a site with more than one language
   * gets the EN | FR switch, the language marks and "This post in" (#398).
   * A new post has none, so it is written in the default language.
   */
  draft?: BlogPostComposerDraft;
  media: EditorMediaContext;
  busy: boolean;
  saveLabel: string;
  /** The date a new post starts with: today in the site time zone. */
  newPostDate?: string;
  /**
   * Save the post. `translations` holds the text written in the other
   * languages, when there is any to write or clear.
   */
  onSave(post: BlogPostDraft, translations?: TranslationSaveChanges): void;
  /** What the "Cancel" control does. Every Blog screen gives it one. */
  onCancel(): void;
  /** Told whether the form now differs from the text it opened with. */
  onUnsavedChange?(unsaved: boolean): void;
}) {
  const [title, setTitle] = useState(initialPost?.title ?? "");
  const [slug, setSlug] = useState(initialPost?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(initialPost !== undefined);
  const [summary, setSummary] = useState(initialPost?.excerpt ?? "");
  const [seoTitle, setSeoTitle] = useState(initialPost?.seo.title ?? "");
  const [seoDescription, setSeoDescription] = useState(
    initialPost?.seo.description ?? "",
  );
  const [keywords, setKeywords] = useState(
    formatSeoKeywords(initialPost?.seo.keywords ?? []),
  );
  const [shareImageUrl, setShareImageUrl] = useState(
    initialPost?.seo.shareImage?.url ?? "",
  );
  const [shareImageAlt, setShareImageAlt] = useState(
    initialPost?.seo.shareImage?.alt ?? "",
  );
  const [mainImageUrl, setMainImageUrl] = useState(
    initialPost?.mainImage?.url ?? "",
  );
  const [mainImageAlt, setMainImageAlt] = useState(
    initialPost?.mainImage?.alt ?? "",
  );
  const [body, setBody] = useState<SerializedRichTextDocument>(() =>
    initialPost === undefined
      ? emptyRichTextBody()
      : serializeRichTextDocument(initialPost.body),
  );
  // A new post starts with today's date, and a saved post with its own.
  const [dateParts, setDateParts] = useState(() =>
    blogPostDateParts(
      initialPost === undefined ? newPostDate : initialPost.publishedOn,
    ),
  );
  const dateReading = readBlogPostDateParts(dateParts);
  const [bodyInvalid, setBodyInvalid] = useState(false);
  // A blank text is said only after a Save (#521).
  const [saveTried, setSaveTried] = useState(false);
  // The field the focus goes to after a refused Save.
  const [focusKey, setFocusKey] = useState<
    PostTextKey | `date-${BlogPostDatePart}` | null
  >(null);
  const effectiveSlug = slugEdited ? slug : blogPostSlugFromTitle(title);

  // The site languages, when the composer has the draft and the site has
  // more than one. Otherwise the composer writes the default language only,
  // and draws no language view, no switch and no language name.
  const siteLanguages = draft?.definition.site.languages;
  const languages =
    siteLanguages !== undefined && siteLanguages.available.length > 1
      ? siteLanguages
      : undefined;
  const defaultLanguage = siteLanguages?.default ?? "";
  const [requestedLanguage, setRequestedLanguage] = useState(defaultLanguage);
  const language =
    languages?.available.includes(requestedLanguage) === true
      ? requestedLanguage
      : defaultLanguage;
  const inDefaultLanguage = language === defaultLanguage;
  // The post's text in the other languages, as the owner writes it. The
  // form state above is the default-language text.
  const [translations, setTranslations] = useState<Translations | undefined>(
    initialPost?.translations,
  );
  // "This post in". No stored list means every language.
  const [shownIn, setShownIn] = useState<ReadonlyArray<string>>(
    initialPost?.languages ?? siteLanguages?.available ?? [],
  );
  const { openChecks, toggleCheck } = useOpenTranslationChecks();
  // Every value the Owner can change, with the body in one written form, so
  // the same text typed again does not count as a change.
  const formText = JSON.stringify([
    title, effectiveSlug, summary, seoTitle, seoDescription, keywords,
    shareImageUrl, shareImageAlt, mainImageUrl, mainImageAlt,
    serializeRichTextDocument(parseSerializedRichTextDocument(body)),
    translations, shownIn, dateParts,
  ]);
  const [openedText] = useState(formText);
  const unsaved = formText !== openedText;
  useEffect(() => onUnsavedChange?.(unsaved), [unsaved, onUnsavedChange]);

  /** The default-language post the form holds now. */
  function defaultLanguagePost(): BlogPostDraft {
    return {
      title: title.trim(),
      slug: effectiveSlug,
      excerpt: blogPostSummary(summary, body, title.trim()),
      seo: {
        title: seoTitle.trim(),
        description: seoDescription.trim(),
        keywords: parseSeoKeywords(keywords),
        shareImage: toSeoShareImage(shareImageUrl, shareImageAlt),
      },
      mainImage: toSeoShareImage(mainImageUrl, mainImageAlt),
      body,
      // The date the form holds (ADR-0077). With no date, none is sent,
      // and a save removes the stored date.
      ...("date" in dateReading && dateReading.date !== undefined
        ? { publishedOn: dateReading.date }
        : {}),
    };
  }

  // The draft with this post as the form shows it now. The language view,
  // the marks and the save are all read from it, the same as in the page
  // editor. Its `languages` is left out, so the post's texts are shown in
  // every language while the owner writes them.
  const working =
    draft === undefined
      ? undefined
      : withComposerPost(draft.definition, draft.postId, {
          ...defaultLanguagePost(),
          body: parseSerializedRichTextDocument(body),
          ...(translations === undefined ? {} : { translations }),
        });
  const view =
    working === undefined || draft === undefined || inDefaultLanguage
      ? undefined
      : postLanguageView(working, draft.postId, language);
  // In the default language: which texts have a translation, so the hint
  // can say that a change marks it for checking (spec #291 section 4.3).
  const translatedByPath =
    languages === undefined || !inDefaultLanguage || working === undefined
      ? undefined
      : translatedLanguagesByPath(working);

  /** Writes one text in the language shown. */
  function writeText(key: PostTextKey, value: Parameters<typeof writePostText>[4]) {
    if (working === undefined || draft === undefined) return;
    setTranslations(writePostText(working, draft.postId, language, key, value));
  }

  /**
   * The value and the change handler of one text: the default-language
   * form state, or the text in the language shown.
   */
  function text(
    key: PostTextKey,
    value: string,
    setValue: (next: string) => void,
  ): Readonly<{ value: string; onChange(next: string): void }> {
    if (view === undefined) return { value, onChange: setValue };
    return {
      value: view.texts[key] ?? "",
      onChange: (next) => writeText(key, next),
    };
  }

  /** The marks of one text in the language shown, or `undefined`. */
  function marksOf(key: PostTextKey): FieldLanguage | undefined {
    if (view === undefined || draft === undefined) return undefined;
    const editedLanguageName = languageName(language);
    const path = postTextPath(draft.postId, key);
    const check = view.outOfDate.get(key);
    return {
      path,
      check,
      checkOpen: openChecks.has(path),
      onToggleCheck: () => toggleCheck(path),
      outOfDateMark: outOfDateLabel(languageName(defaultLanguage)),
      missing: view.missing.has(key),
      missingLabel: `needs ${editedLanguageName}`,
      sameLabel: `Same in ${editedLanguageName}`,
      onSame: () => writeText(key, view.texts[key] ?? ""),
      onStillCorrect: () => {
        if (check !== undefined) writeText(key, check.value);
      },
      defaultLanguage,
      disabled: busy,
    };
  }

  /** A field's hint, with "French exists for this text…" in the default language. */
  function hintOf(key: PostTextKey, hint?: string): string | undefined {
    const translated =
      draft === undefined
        ? undefined
        : translatedByPath?.get(postTextPath(draft.postId, key));
    const parts = [
      hint,
      translated === undefined || translated.length === 0
        ? undefined
        : translationExistsHint(translated),
    ].filter((part): part is string => part !== undefined);
    return parts.length === 0 ? undefined : parts.join(" ");
  }

  // The translations a save sends: a blank title, web address, summary or
  // body the draft did not have when the form opened is not sent (#521).
  const sentTranslations =
    draft === undefined
      ? translations
      : sentPostTranslations(translations, initialPost?.translations, draft.postId);

  /**
   * The texts a save sends in another language: the translations it sends
   * in it (#521). A text with no translation is not sent.
   */
  function sentTexts(tag: string): Partial<Record<PostTextKey, string>> {
    if (working === undefined || draft === undefined) return {};
    const { texts } = postLanguageView(working, draft.postId, tag);
    const sent = sentTranslations?.[tag] ?? {};
    return Object.fromEntries(
      Object.entries(texts).filter(
        ([key]) => sent[postTextPath(draft.postId, key as PostTextKey)] !== undefined,
      ),
    );
  }

  /**
   * The default-language texts of the form. The summary is not checked
   * here: left empty, it is filled from the text (`blogPostSummary`).
   */
  const defaultTexts: Partial<Record<PostTextKey, string>> = {
    title,
    mainImageAlt,
    body,
    slug: effectiveSlug,
    seoTitle,
    seoDescription,
    seoKeywords: keywords,
    shareImageAlt,
  };
  // Every language is checked, the language shown first (#521).
  const checkedLanguages = [
    language,
    ...(languages?.available ?? []).filter((tag) => tag !== language),
  ];
  const refusals = postTextRefusals(
    checkedLanguages.map((tag) => ({
      language: tag,
      texts: tag === defaultLanguage ? defaultTexts : sentTexts(tag),
    })),
  );

  /** Why the text shown at `key` is refused, when the form says it now. */
  function refusalOf(key: PostTextKey): string | undefined {
    const reason = refusals.find(
      (refused) => refused.language === language && refused.key === key,
    )?.reason;
    // A blank text and a badly formed address are said after a Save.
    const onSaveOnly = reason === blankTextRefusal || reason === postSlugRefusal;
    return onSaveOnly && !saveTried ? undefined : reason;
  }

  // A change of any text ends the search for a field to focus, so the
  // search cannot take the focus from the Owner while they type.
  useEffect(() => {
    setFocusKey(null);
  }, [formText]);

  // After a refused Save, the focus goes to the first refused field, in its
  // section, opened. The field ids follow the text names, so "seoTitle" is
  // `<editorId>-seo-title`. A language switch draws the body editor a little
  // later, so the field is looked for again on the next frames. When it is
  // not found, the search ends.
  useEffect(() => {
    if (focusKey === null) return;
    const fieldId =
      focusKey === "body"
        ? editorId
        : focusKey.startsWith("date-")
          ? `${editorId}-${focusKey}`
          : `${editorId}-${focusKey.replace(
              /[A-Z]/gu,
              (letter) => `-${letter.toLowerCase()}`,
            )}`;
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const field = document.getElementById(fieldId);
      if (field !== null) {
        field.closest("details")?.setAttribute("open", "");
        field.focus();
        setFocusKey(null);
      } else if (tries < 60) {
        tries += 1;
        frame = requestAnimationFrame(focus);
      } else {
        setFocusKey(null);
      }
    };
    focus();
    return () => cancelAnimationFrame(frame);
  });
  const bodyRefusal = refusalOf("body");

  const titleText = text("title", title, setTitle);
  const mainImageAltText = text("mainImageAlt", mainImageAlt, setMainImageAlt);
  const summaryText = text("excerpt", summary, setSummary);
  const slugText = text("slug", effectiveSlug, (next) => {
    setSlugEdited(true);
    setSlug(next);
  });
  const seoTitleText = text("seoTitle", seoTitle, setSeoTitle);
  const seoDescriptionText = text(
    "seoDescription",
    seoDescription,
    setSeoDescription,
  );
  const keywordsText = text("seoKeywords", keywords, setKeywords);
  const shareImageAltText = text("shareImageAlt", shareImageAlt, setShareImageAlt);
  const bodyText = text("body", body, (next) =>
    setBody(next as SerializedRichTextDocument),
  );
  // The schema refuses a longer list. Say so here, next to the box, rather
  // than letting the save come back with a generic schema complaint.
  const keywordsRefusal = refusalOf("seoKeywords");
  const bodyMarks = marksOf("body");
  // Photos are shared by every language (spec #291 section 4.5), so another
  // language shows this note where the photo controls are.
  const sharedPhotosNote =
    languages === undefined ? null : (
      <p className="composer-hint">
        Photos are shared by {listOfLanguageNames(languages.available)}.
      </p>
    );

  return (
    <form
      className="composer"
      // The form checks every field itself: a closed section or another
      // language cannot show the browser's own message (#521).
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // The date is a field of the default language, after its title.
        // The language shown still comes first (#521).
        const rank = (tag: string) => checkedLanguages.indexOf(tag);
        const found = refusals.findIndex(({ language: tag, key }) =>
          tag === defaultLanguage
            ? key !== "title"
            : rank(tag) > rank(defaultLanguage),
        );
        const at = found < 0 ? refusals.length : found;
        const part = "refusal" in dateReading ? dateReading.part : null;
        const ordered = [
          ...refusals.slice(0, at),
          ...(part === null
            ? []
            : [{ language: defaultLanguage, key: `date-${part}` as const }]),
          ...refusals.slice(at),
        ];
        const first = bodyInvalid
          ? { language, key: "body" as const }
          : ordered[0];
        if (first !== undefined) {
          setSaveTried(true);
          setRequestedLanguage(first.language);
          setFocusKey(first.key);
          return;
        }
        const chosen =
          siteLanguages?.available.filter((tag) => shownIn.includes(tag)) ?? [];
        const isNew =
          draft !== undefined &&
          !draft.definition.blog.posts.some(({ id }) => id === draft.postId);
        const post: BlogPostDraft = {
          ...defaultLanguagePost(),
          // Sent on every save of a saved post, so ticking every box again
          // shows the post in every language again. A new post with no
          // list is shown in every language, so a create sends a list only
          // when some language is not ticked.
          ...(draft === undefined ||
          siteLanguages === undefined ||
          (isNew && chosen.length === siteLanguages.available.length)
            ? {}
            : { languages: chosen }),
        };
        const saved = trimmedPostTranslations(sentTranslations);
        const changes =
          draft === undefined
            ? undefined
            : translationSaveChanges(
                draft.definition,
                withComposerPost(draft.definition, draft.postId, {
                  ...defaultLanguagePost(),
                  body: parseSerializedRichTextDocument(body),
                  ...(saved === undefined ? {} : { translations: saved }),
                }),
                installedPageComponentRegistry,
              );
        onSave(
          post,
          changes === undefined ||
            (changes.edits.length === 0 && changes.cleared.length === 0)
            ? undefined
            : changes,
        );
      }}
    >
      {languages === undefined ? null : (
        <div className="composer-language">
          <LanguageSwitch
            languages={languages.available}
            current={language}
            onSwitch={(tag) => setRequestedLanguage(tag)}
          />
        </div>
      )}
      {/* While a change waits for its answer, or its result is not known,
        * every field is off, so a retry saves the text the Owner sees. The
        * language switch is outside: it changes no text. */}
      <fieldset className="composer-lock" disabled={busy}>
      <ComposerTextField
        id={`${editorId}-title`}
        label="Title"
        className="composer-title"
        hint={hintOf("title")}
        language={marksOf("title")}
        refusal={refusalOf("title")}
        input={(describedBy, invalid) => (
          <input
            id={`${editorId}-title`}
            name="title"
            required
            maxLength={160}
            placeholder="Post title"
            aria-invalid={invalid}
            aria-describedby={describedBy}
            value={titleText.value}
            onChange={(event) => titleText.onChange(event.target.value)}
          />
        )}
      />
      {languages === undefined || inDefaultLanguage ? (
        <BlogPostDateField
          id={`${editorId}-date`}
          parts={dateParts}
          onChange={setDateParts}
          refusal={
            saveTried && "refusal" in dateReading
              ? { reason: dateReading.refusal, part: dateReading.part }
              : undefined
          }
        />
      ) : (
        <SharedBlogPostDateNote
          reading={dateReading}
          language={language}
          languages={languages.available}
          defaultLanguage={defaultLanguage}
        />
      )}
      <div className="composer-main-image">
        {inDefaultLanguage ? (
          <ChangePhotoField
            label="Main image — shown large at the top of the post"
            value={mainImageUrl}
            onChange={setMainImageUrl}
            media={media}
          />
        ) : (
          sharedPhotosNote
        )}
        {/* A post with no main image has no description in another
            language: the description belongs to the photo (#374). */}
        {!inDefaultLanguage && mainImageUrl === "" ? null : (
          <ComposerTextField
            id={`${editorId}-main-image-alt`}
            label="Main image description"
            hint={hintOf("mainImageAlt", imageDescriptionHint)}
            language={marksOf("mainImageAlt")}
            input={(describedBy) => (
              <input
                id={`${editorId}-main-image-alt`}
                name="mainImageAlt"
                maxLength={300}
                aria-describedby={describedBy}
                value={mainImageAltText.value}
                onChange={(event) => mainImageAltText.onChange(event.target.value)}
              />
            )}
          />
        )}
      </div>
      {bodyMarks === undefined ? null : (
        <div className="composer-field-name" data-field-path={bodyMarks.path}>
          <TranslationFieldMarks
            path={bodyMarks.path}
            check={bodyMarks.check}
            checkOpen={bodyMarks.checkOpen}
            onToggleCheck={bodyMarks.onToggleCheck}
            outOfDateMark={bodyMarks.outOfDateMark}
            missing={bodyMarks.missing}
            missingLabel={bodyMarks.missingLabel}
            sameLabel={bodyMarks.sameLabel}
            disabled={bodyMarks.disabled}
            onSame={bodyMarks.onSame}
          />
          <TranslationFieldCheck
            path={bodyMarks.path}
            check={bodyMarks.check}
            open={bodyMarks.checkOpen}
            defaultLanguage={defaultLanguage}
            disabled={bodyMarks.disabled}
            onStillCorrect={bodyMarks.onStillCorrect}
          />
        </div>
      )}
      <RichTextEditor
        // Each language has its own text, so the editor starts again when
        // the owner switches.
        key={language}
        id={editorId}
        label="Post body"
        describedBy={[
          ...(bodyMarks === undefined
            ? []
            : translationMarkIds(
                bodyMarks.path,
                bodyMarks.missing,
                bodyMarks.check !== undefined,
              )),
          `${editorId}-hint`,
          ...(bodyRefusal === undefined ? [] : [`${editorId}-refusal`]),
        ].join(" ")}
        value={bodyText.value as SerializedRichTextDocument}
        disabled={busy}
        invalid={bodyInvalid || bodyRefusal !== undefined}
        media={media}
        onChange={bodyText.onChange}
        onValidationChange={setBodyInvalid}
      />
      {bodyRefusal === undefined ? null : (
        <small className="composer-error" id={`${editorId}-refusal`}>
          {bodyRefusal}
        </small>
      )}
      <p className="composer-hint" id={`${editorId}-hint`}>
        Write the post here. Use the buttons above for headings, bold text,
        lists, links and photos.
        {hintOf("body") === undefined ? null : <> {hintOf("body")}</>}
      </p>
      <details className="composer-settings">
        <summary>
          {languages === undefined
            ? "Post settings — summary shown in the blog list"
            : "Post settings — summary and languages"}
        </summary>
        <div>
          <ComposerTextField
            id={`${editorId}-excerpt`}
            label="Summary — shown in the blog list"
            hint={hintOf("excerpt")}
            language={marksOf("excerpt")}
            refusal={refusalOf("excerpt")}
            input={(describedBy, invalid) => (
              <textarea
                id={`${editorId}-excerpt`}
                name="excerpt"
                maxLength={320}
                placeholder="Left empty, the first lines of the post are used."
                aria-invalid={invalid}
                aria-describedby={describedBy}
                value={summaryText.value}
                onChange={(event) => summaryText.onChange(event.target.value)}
              />
            )}
          />
          {languages === undefined ? null : (
            <LanguagesField
              legend="This post in"
              idPrefix={`${editorId}-languages`}
              className="composer-languages"
              languages={languages.available.map((tag) => ({
                tag,
                name: languageName(tag),
              }))}
              chosen={shownIn}
              // The default language cannot be turned off here. A post stored
              // without it (for example by an MCP client) can turn it on again.
              isLocked={(tag) => tag === defaultLanguage && shownIn.includes(tag)}
              hint={`${languageName(defaultLanguage)} cannot be turned off here.`}
              error={undefined}
              onChange={setShownIn}
            />
          )}
        </div>
      </details>
      <details className="composer-settings">
        <summary>SEO and sharing — how this post looks in search and when shared</summary>
        <div>
          {/*
            The web address leads this section because it is the owner's only
            control over the post's canonical URL. See ADR-0008.
          */}
          <ComposerTextField
            id={`${editorId}-slug`}
            label="Web address"
            hint={hintOf("slug")}
            language={marksOf("slug")}
            refusal={refusalOf("slug")}
            input={(describedBy, invalid) => (
              <span className="composer-slug">
                <span aria-hidden="true">/blog/</span>
                <input
                  id={`${editorId}-slug`}
                  name="slug"
                  required
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  maxLength={120}
                  aria-invalid={invalid}
                  aria-describedby={describedBy}
                  value={slugText.value}
                  onChange={(event) => slugText.onChange(event.target.value)}
                />
              </span>
            )}
          />
          <ComposerTextField
            id={`${editorId}-seo-title`}
            label="SEO title"
            hint={hintOf("seoTitle", seoFieldHints.post.title)}
            language={marksOf("seoTitle")}
            input={(describedBy) => (
              <input
                id={`${editorId}-seo-title`}
                name="seoTitle"
                maxLength={300}
                aria-describedby={describedBy}
                value={seoTitleText.value}
                onChange={(event) => seoTitleText.onChange(event.target.value)}
              />
            )}
          />
          <ComposerTextField
            id={`${editorId}-seo-description`}
            label="SEO description"
            hint={hintOf("seoDescription", seoFieldHints.post.description)}
            language={marksOf("seoDescription")}
            input={(describedBy) => (
              <textarea
                id={`${editorId}-seo-description`}
                name="seoDescription"
                maxLength={1000}
                aria-describedby={describedBy}
                value={seoDescriptionText.value}
                onChange={(event) =>
                  seoDescriptionText.onChange(event.target.value)
                }
              />
            )}
          />
          <ComposerTextField
            id={`${editorId}-seo-keywords`}
            label="Keywords"
            hint={hintOf("seoKeywords", seoFieldHints.keywords)}
            language={marksOf("seoKeywords")}
            input={(describedBy) => (
              <>
                <input
                  id={`${editorId}-seo-keywords`}
                  name="seoKeywords"
                  value={keywordsText.value}
                  aria-invalid={keywordsRefusal !== undefined}
                  aria-describedby={[describedBy, "seo-keywords-error"]
                    .filter((part) => part !== undefined)
                    .join(" ")}
                  onChange={(event) => keywordsText.onChange(event.target.value)}
                />
                <small className="composer-error" id="seo-keywords-error">
                  {keywordsRefusal ?? ""}
                </small>
              </>
            )}
          />
          {inDefaultLanguage ? (
            <>
              <ChangePhotoField
                label="Thumbnail — shown in the blog list and when the post is shared"
                value={shareImageUrl}
                onChange={setShareImageUrl}
                media={media}
              />
              <p className="composer-hint">{seoFieldHints.shareImageUrl}</p>
            </>
          ) : (
            sharedPhotosNote
          )}
          <ComposerTextField
            id={`${editorId}-share-image-alt`}
            label="Thumbnail description"
            hint={hintOf("shareImageAlt", seoFieldHints.shareImageAlt)}
            language={marksOf("shareImageAlt")}
            input={(describedBy) => (
              <input
                id={`${editorId}-share-image-alt`}
                name="seoShareImageAlt"
                maxLength={300}
                aria-describedby={describedBy}
                value={shareImageAltText.value}
                onChange={(event) => shareImageAltText.onChange(event.target.value)}
              />
            )}
          />
        </div>
      </details>
      <ComposerActions
        busy={busy}
        saveLabel={saveLabel}
        // Save stays usable. A refused text stops it at the field (#521).
        blocked={false}
        onCancel={onCancel}
      />
      </fieldset>
    </form>
  );
}
