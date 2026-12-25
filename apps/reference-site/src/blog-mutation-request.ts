import {
  createContentActorId,
  createContentWorkspaceId,
  type ContentRevisionApplication,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createSerializedRichTextDocument,
  isBlogPostDate,
  parseSerializedRichTextDocument,
  type SeoMetadata,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
  type TranslationSaveChanges,
} from "@humber-foundry/site-definition";

import { installedSiteDefinition } from "@/foundry/site-definition";

/**
 * The blog post commands the dashboard sends to the revisions route
 * (`app/api/foundry-cms/revisions/route.ts`): how a request body is read,
 * and which application command each one becomes. They are here, not in
 * the route file, because a route file may export only its handlers. A
 * test reads a body the same way the route reads it (#398).
 */

export type BlogMutationBody =
  | Readonly<{
      operation: "create_blog_post";
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      post: Omit<
        SiteDefinition["blog"]["posts"][number],
        "revision" | "collectionState" | "targetVisibility"
      >;
      /**
       * Text the owner wrote in other languages before the first save
       * (#398). It is part of the post's first revision.
       */
      translations?: TranslationSaveChanges;
    }>
  | Readonly<{
      operation: "edit_blog_post";
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      postId: SiteDefinition["blog"]["posts"][number]["id"];
      post: Omit<
        SiteDefinition["blog"]["posts"][number],
        "id" | "revision" | "collectionState" | "targetVisibility"
      >;
      /**
       * The post's text in the other languages, as the composer wrote it
       * (#398). It is written after `post`, in the same revision.
       */
      translations?: TranslationSaveChanges;
    }>
  | Readonly<{
      operation: "unpublish_blog_post";
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      postId: SiteDefinition["blog"]["posts"][number]["id"];
    }>
  | Readonly<{
      operation: "republish_blog_post";
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      postId: SiteDefinition["blog"]["posts"][number]["id"];
    }>;

export type BlogMutationOperation = BlogMutationBody["operation"];

export const blogMutationCommandTypes: Readonly<
  Record<
    BlogMutationOperation,
    | "blog.post.create"
    | "blog.post.edit"
    | "blog.post.unpublish"
    | "blog.post.republish"
  >
> = {
  create_blog_post: "blog.post.create",
  edit_blog_post: "blog.post.edit",
  unpublish_blog_post: "blog.post.unpublish",
  republish_blog_post: "blog.post.republish",
};

export function isBlogMutationOperation(
  value: unknown,
): value is BlogMutationOperation {
  return (
    typeof value === "string" &&
    Object.hasOwn(blogMutationCommandTypes, value)
  );
}

/**
 * Read one share image. Absent and null both mean no picture. A present value
 * must carry both an address and a description; the schema validator then
 * decides whether the address itself is one this site will publish.
 */
function parseSeoShareImage(value: unknown): SeoMetadata["shareImage"] {
  if (value === undefined || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof value !== "object" ||
    typeof candidate.url !== "string" ||
    typeof candidate.alt !== "string"
  ) {
    throw new TypeError("blog_command_invalid");
  }
  return { url: candidate.url, alt: candidate.alt };
}

/**
 * Read one SEO and sharing block. Every field may be blank or absent, but a
 * field that is present and the wrong shape is a bad command, not something to
 * quietly repair: a silently dropped keyword would leave the composer showing
 * one list and the revision holding another.
 */
function parseSeoMetadata(value: unknown): SeoMetadata {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("blog_command_invalid");
  }
  const seo = value as Record<string, unknown>;
  if (
    typeof seo.title !== "string" ||
    typeof seo.description !== "string" ||
    (seo.keywords !== undefined &&
      (!Array.isArray(seo.keywords) ||
        seo.keywords.some((keyword) => typeof keyword !== "string")))
  ) {
    throw new TypeError("blog_command_invalid");
  }
  return {
    title: seo.title,
    description: seo.description,
    keywords: (seo.keywords ?? []) as ReadonlyArray<string>,
    shareImage: parseSeoShareImage(seo.shareImage),
  };
}

/**
 * Translations to clear, as a save or a post save sends them: `undefined`
 * when the body has none, `null` when their shape is wrong. The shape is
 * checked here; whether the language is a site language is the domain's
 * decision.
 */
export function parseClearedTranslations(
  value: unknown,
): TranslationClear[] | undefined | null {
  return value === undefined
    ? undefined
    : Array.isArray(value) &&
        value.every(
          (entry: unknown) =>
            typeof entry === "object" &&
            entry !== null &&
            "language" in entry &&
            typeof entry.language === "string" &&
            "path" in entry &&
            typeof entry.path === "string",
        )
      ? (value as TranslationClear[]).map(({ language, path }) => ({
          language,
          path,
        }))
      : null;
}

/**
 * The field edits of a save or a post save. Each edit with a wrong shape adds
 * a message to `errors`, keyed by its field path.
 */
export function parseSiteDefinitionEdits(
  list: ReadonlyArray<unknown>,
  errors: Record<string, string>,
): SiteDefinitionEdit[] {
  const edits: SiteDefinitionEdit[] = [];
  list.forEach((edit, index) => {
    if (typeof edit !== "object" || edit === null) {
      errors[`edits.${index}`] = "Provide a field path and text value.";
      return;
    }
    const entry = edit as Record<string, unknown>;
    const path =
      typeof entry.path === "string" ? entry.path : `edits.${index}.path`;
    // A language names the site language the text is in (#299). It is
    // carried on as written, so the request stays the same for a retry.
    const language =
      typeof entry.language === "string"
        ? { language: entry.language }
        : {};
    // The default-language text a translation was checked against (#300),
    // or `null` for a translation stored with no basis (#391). Its shape is
    // checked here; whether the edit may carry it is the domain's decision
    // (`applySiteDefinitionEdits`).
    const basis =
      typeof entry.basis === "string" || entry.basis === null
        ? { basis: entry.basis }
        : {};
    if (typeof entry.path !== "string") {
      errors[path] = "Provide a stable Site Definition field path.";
    } else if (
      entry.language !== undefined &&
      typeof entry.language !== "string"
    ) {
      errors[path] = "Provide a site language tag.";
    } else if (typeof entry.value !== "string") {
      errors[path] = "Enter a text value.";
    } else if (
      entry.basis !== undefined &&
      entry.basis !== null &&
      typeof entry.basis !== "string"
    ) {
      errors[path] = "Provide the checked text as text.";
    } else if (
      entry.format !== undefined &&
      entry.format !== "plainText" &&
      entry.format !== "richText"
    ) {
      errors[path] = "Provide a supported field value format.";
    } else if (entry.format === "richText") {
      try {
        edits.push({
          path: entry.path,
          format: "richText",
          value: createSerializedRichTextDocument(entry.value),
          ...language,
          ...(basis.basis === undefined
            ? {}
            : {
                basis:
                  basis.basis === null
                    ? null
                    : createSerializedRichTextDocument(basis.basis),
              }),
        });
      } catch {
        errors[path] =
          "Rich text is invalid or contains unsupported or unsafe content.";
      }
    } else {
      edits.push(
        entry.format === "plainText"
          ? {
              path: entry.path,
              format: "plainText",
              value: entry.value,
              ...language,
              ...basis,
            }
          : {
              path: entry.path,
              value: entry.value,
              ...language,
              ...basis,
            },
      );
    }
  });
  return edits;
}

export function parseBlogMutation(value: unknown): BlogMutationBody | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (!isBlogMutationOperation(candidate.operation)) {
    return null;
  }
  if (
    typeof candidate.workspaceId !== "string" ||
    candidate.schemaVersion !== installedSiteDefinition.schemaVersion ||
    !Number.isSafeInteger(candidate.baseRevision) ||
    (candidate.baseRevision as number) < 0
  ) {
    throw new TypeError("blog_command_invalid");
  }
  const common = {
    workspaceId: createContentWorkspaceId(candidate.workspaceId),
    schemaVersion: candidate.schemaVersion,
    baseRevision: candidate.baseRevision as number,
  };
  if (
    candidate.operation === "unpublish_blog_post" ||
    candidate.operation === "republish_blog_post"
  ) {
    if (typeof candidate.postId !== "string") {
      throw new TypeError("blog_command_invalid");
    }
    return {
      operation: candidate.operation,
      ...common,
      postId: createBlogPostId(candidate.postId),
    };
  }
  if (typeof candidate.post !== "object" || candidate.post === null) {
    throw new TypeError("blog_command_invalid");
  }
  const post = candidate.post as Record<string, unknown>;
  if (
    typeof post.slug !== "string" ||
    typeof post.title !== "string" ||
    typeof post.excerpt !== "string" ||
    typeof post.body !== "string"
  ) {
    throw new TypeError("blog_command_invalid");
  }
  // "This post in" (#398). The dashboard sends the list on every save.
  // Absent keeps the stored list, as before.
  if (
    post.languages !== undefined &&
    (!Array.isArray(post.languages) ||
      !post.languages.every((language) => typeof language === "string"))
  ) {
    throw new TypeError("blog_command_invalid");
  }
  // The date shown on the post (ADR-0077). An unreal date is refused.
  if (
    post.publishedOn !== undefined &&
    (typeof post.publishedOn !== "string" || !isBlogPostDate(post.publishedOn))
  ) {
    throw new TypeError("blog_command_invalid");
  }
  const content = {
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    seo: parseSeoMetadata(post.seo),
    mainImage: parseSeoShareImage(post.mainImage),
    body: parseSerializedRichTextDocument(
      createSerializedRichTextDocument(post.body),
    ),
    ...(post.languages === undefined
      ? {}
      : { languages: [...(post.languages as string[])] }),
    ...(post.publishedOn === undefined ? {} : { publishedOn: post.publishedOn }),
  };
  if (candidate.operation === "create_blog_post") {
    if (typeof post.id !== "string") {
      throw new TypeError("blog_command_invalid");
    }
    const translations = parsePostTranslations(candidate.translations);
    return {
      operation: candidate.operation,
      ...common,
      post: { id: createBlogPostId(post.id), ...content },
      ...(translations === undefined ? {} : { translations }),
    };
  }
  if (typeof candidate.postId !== "string") {
    throw new TypeError("blog_command_invalid");
  }
  const translations = parsePostTranslations(candidate.translations);
  return {
    operation: candidate.operation,
    ...common,
    postId: createBlogPostId(candidate.postId),
    post: content,
    ...(translations === undefined ? {} : { translations }),
  };
}

/**
 * The translations a post save carries (#398): the same field edits and
 * cleared translations as a save. Whether each one is of this post is the
 * domain's decision.
 */
function parsePostTranslations(
  value: unknown,
): TranslationSaveChanges | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) {
    throw new TypeError("blog_command_invalid");
  }
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.edits)) {
    throw new TypeError("blog_command_invalid");
  }
  const errors = Object.create(null) as Record<string, string>;
  const edits = parseSiteDefinitionEdits(candidate.edits, errors);
  const cleared = parseClearedTranslations(candidate.cleared ?? []);
  if (Object.keys(errors).length > 0 || cleared === null || cleared === undefined) {
    throw new TypeError("blog_command_invalid");
  }
  return { edits, cleared };
}

export async function saveBlogMutation(
  application: ContentRevisionApplication,
  mutation: BlogMutationBody,
  command: {
    actorId: ReturnType<typeof createContentActorId>;
    workspaceId: BlogMutationBody["workspaceId"];
    siteId: SiteDefinition["site"]["id"];
    schemaVersion: SiteDefinition["schemaVersion"];
    baseRevision: number;
    idempotencyKey: string;
  },
) {
  switch (mutation.operation) {
    case "create_blog_post":
      return application.commands.createBlogPost({
        ...command,
        post: mutation.post,
        ...(mutation.translations === undefined
          ? {}
          : { translations: mutation.translations }),
      });
    case "edit_blog_post":
      return application.commands.editBlogPost({
        ...command,
        postId: mutation.postId,
        post: mutation.post,
        ...(mutation.translations === undefined
          ? {}
          : { translations: mutation.translations }),
      });
    case "unpublish_blog_post":
      return application.commands.unpublishBlogPost({
        ...command,
        postId: mutation.postId,
      });
    case "republish_blog_post":
      return application.commands.republishBlogPost({
        ...command,
        postId: mutation.postId,
      });
  }
}

