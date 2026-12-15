import {
  AccessDeniedError,
  isContentRevisionConflictError,
  isContentRevisionIdempotencyError,
  ContentPageOperationError,
  ContentLanguageSettingsError,
  isContentRevisionValidationError,
  ContentRevisionConfigurationError,
  ContentRevisionStaleError,
  isContentWorkspaceAccessError,
  type ContentRevision,
  isMediaSiteAccessError,
  isMediaValidationError,
  createContentActorId,
  createContentWorkspaceId,
  createMediaAssetId,
} from "@humber-foundry/application";

import { installedSiteDefinition } from "@/foundry/site-definition";
import {
  createSerializedRichTextDocument,
  createBlogPostId,
  isPageCompositionSlotId,
  parseSerializedRichTextDocument,
  RichTextValidationError,
  siteDefinitionReferencedMediaAssetIds,
  type PageComposition,
  type SeoMetadata,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
  type TranslationSaveChanges,
  type LanguageSettingsChange,
  homePage,
} from "@humber-foundry/site-definition";

import { AccessIdentityError } from "../../../../src/access-identity";
import {
  loadContentRevisionApplication,
  openDefaultContentWorkspace,
  requireExistingContentWorkspaceAccess,
} from "../../../../src/content-revision-runtime";
import {
  contentWorkspaceIdForActor,
  contentWorkspaceIdForMutation,
} from "../../../../src/content-workspace-ids";
import {
  HumanAccessConfigurationError,
} from "../../../../src/human-access-configuration";
import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanIdentityRequestContext,
} from "../../../../src/human-access-runtime";
import {
  createHumanMediaAccessToken,
  createHumanMutationToken,
  verifyHumanMediaAccessToken,
  verifyHumanMutation,
} from "../../../../src/human-mutation-runtime";
import { HumanRequestIntegrityError } from "../../../../src/human-request-integrity";
import {
  MediaAssetConfigurationError,
  loadMediaAssetApplication,
} from "../../../../src/media-asset-runtime";
import { revisionPreviewGatewayUrl } from "../../../../src/content-revision-links";
import { offeredSiteLanguages } from "../../../../src/product-strings";
import { createRevisionPreviewCapability } from "../../../../src/preview-capability-runtime";

type SaveBody = {
  workspaceId: ReturnType<typeof createContentWorkspaceId>;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  edits: SiteDefinitionEdit[];
  compositions?: PageComposition[];
  clearedTranslations?: TranslationClear[];
};

type BlogMutationBody =
  | Readonly<{
      operation: "create_blog_post";
      workspaceId: ReturnType<typeof createContentWorkspaceId>;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      post: Omit<
        SiteDefinition["blog"]["posts"][number],
        "revision" | "collectionState" | "targetVisibility"
      >;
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

type BlogMutationOperation = BlogMutationBody["operation"];

const blogMutationCommandTypes: Readonly<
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

function isBlogMutationOperation(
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
function parseClearedTranslations(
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
function parseSiteDefinitionEdits(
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
    // The default-language text a translation was checked against (#300).
    // Its shape is checked here; whether the edit may carry it is the
    // domain's decision (`applySiteDefinitionEdits`).
    const basis =
      typeof entry.basis === "string" ? { basis: entry.basis } : {};
    if (typeof entry.path !== "string") {
      errors[path] = "Provide a stable Site Definition field path.";
    } else if (
      entry.language !== undefined &&
      typeof entry.language !== "string"
    ) {
      errors[path] = "Provide a site language tag.";
    } else if (typeof entry.value !== "string") {
      errors[path] = "Enter a text value.";
    } else if (entry.basis !== undefined && typeof entry.basis !== "string") {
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
            : { basis: createSerializedRichTextDocument(basis.basis) }),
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

function parseBlogMutation(value: unknown): BlogMutationBody | null {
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
  };
  if (candidate.operation === "create_blog_post") {
    if (typeof post.id !== "string") {
      throw new TypeError("blog_command_invalid");
    }
    return {
      operation: candidate.operation,
      ...common,
      post: { id: createBlogPostId(post.id), ...content },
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

/**
 * A page operation asked for by the dashboard.
 *
 * Every one carries the same four things as a save: which draft, which
 * schema, which revision the owner read before they decided, and — in the
 * request header — the key that makes a retry safe. The page id is minted by
 * the application, never sent by the browser, so a create cannot be talked
 * into taking an id that is already in use. See ADR-0033.
 */
type PageMutationCommon = Readonly<{
  workspaceId: ReturnType<typeof createContentWorkspaceId>;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
}>;

type PageMutationBody =
  | (PageMutationCommon &
      Readonly<{
        operation: "create_page";
        title: string;
        slug: string;
        startingLayout: string;
      }>)
  | (PageMutationCommon &
      Readonly<{
        operation: "rename_page";
        pageId: string;
        title: string;
        slug: string;
        /** "This page in": the languages the page is shown in (#300). */
        languages?: ReadonlyArray<string>;
      }>)
  | (PageMutationCommon &
      Readonly<{
        operation: "duplicate_page";
        pageId: string;
        title: string;
        slug: string;
      }>)
  | (PageMutationCommon &
      Readonly<{ operation: "delete_page"; pageId: string }>);

const pageMutationOperations = [
  "create_page",
  "rename_page",
  "duplicate_page",
  "delete_page",
] as const;

function isPageMutationOperation(
  value: unknown,
): value is PageMutationBody["operation"] {
  return (pageMutationOperations as ReadonlyArray<unknown>).includes(value);
}

function parsePageMutation(value: unknown): PageMutationBody | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (!isPageMutationOperation(candidate.operation)) {
    return null;
  }
  if (
    typeof candidate.workspaceId !== "string" ||
    candidate.schemaVersion !== installedSiteDefinition.schemaVersion ||
    !Number.isSafeInteger(candidate.baseRevision) ||
    (candidate.baseRevision as number) < 0
  ) {
    throw new TypeError("page_command_invalid");
  }
  const common = {
    workspaceId: createContentWorkspaceId(candidate.workspaceId),
    schemaVersion: candidate.schemaVersion,
    baseRevision: candidate.baseRevision as number,
  };
  if (candidate.operation === "delete_page") {
    if (typeof candidate.pageId !== "string") {
      throw new TypeError("page_command_invalid");
    }
    return { operation: "delete_page", ...common, pageId: candidate.pageId };
  }
  if (typeof candidate.title !== "string" || typeof candidate.slug !== "string") {
    throw new TypeError("page_command_invalid");
  }
  if (candidate.operation === "create_page") {
    if (typeof candidate.startingLayout !== "string") {
      throw new TypeError("page_command_invalid");
    }
    return {
      operation: "create_page",
      ...common,
      title: candidate.title,
      slug: candidate.slug,
      startingLayout: candidate.startingLayout,
    };
  }
  if (typeof candidate.pageId !== "string") {
    throw new TypeError("page_command_invalid");
  }
  if (candidate.operation === "rename_page" && candidate.languages !== undefined) {
    if (
      !Array.isArray(candidate.languages) ||
      !candidate.languages.every((language) => typeof language === "string")
    ) {
      throw new TypeError("page_command_invalid");
    }
    return {
      operation: "rename_page",
      ...common,
      pageId: candidate.pageId,
      title: candidate.title,
      slug: candidate.slug,
      languages: candidate.languages as ReadonlyArray<string>,
    };
  }
  return {
    operation: candidate.operation,
    ...common,
    pageId: candidate.pageId,
    title: candidate.title,
    slug: candidate.slug,
  };
}

/**
 * A language settings change asked for from Settings (#376). It carries the
 * same three things as a page operation, plus the change. A language to add,
 * or to make the default, must be one the product ships strings for
 * (decision 11).
 */
type LanguageSettingsBody = PageMutationCommon &
  Readonly<{
    operation: "change_language_settings";
    change: LanguageSettingsChange;
  }>;

function parseLanguageSettingsChange(value: unknown): LanguageSettingsChange {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("language_settings_invalid");
  }
  const change = value as Record<string, unknown>;
  if (change.kind === "set_address_mode") {
    if (change.addressMode !== "single" && change.addressMode !== "prefixed") {
      throw new TypeError("language_settings_invalid");
    }
    return { kind: "set_address_mode", addressMode: change.addressMode };
  }
  if (change.kind === "set_blog_word") {
    // The change checks the language and the word, and names a refusal in
    // a sentence the owner reads (#302).
    if (typeof change.language !== "string" || typeof change.word !== "string") {
      throw new TypeError("language_settings_invalid");
    }
    return { kind: "set_blog_word", language: change.language, word: change.word };
  }
  if (
    (change.kind !== "add_language" &&
      change.kind !== "remove_language" &&
      change.kind !== "set_default_language") ||
    typeof change.language !== "string"
  ) {
    throw new TypeError("language_settings_invalid");
  }
  // A language the owner adds, or makes the default language, must be one
  // the product ships strings for. Every site language enters this way or
  // through the 1.8.0 upgrade (`en`). So this check refuses no site language.
  if (
    change.kind !== "remove_language" &&
    !offeredSiteLanguages.includes(change.language)
  ) {
    throw new TypeError("language_not_offered");
  }
  return { kind: change.kind, language: change.language };
}

function parseLanguageSettings(value: unknown): LanguageSettingsBody | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.operation !== "change_language_settings") return null;
  if (
    typeof candidate.workspaceId !== "string" ||
    candidate.schemaVersion !== installedSiteDefinition.schemaVersion ||
    !Number.isSafeInteger(candidate.baseRevision) ||
    (candidate.baseRevision as number) < 0
  ) {
    throw new TypeError("language_settings_invalid");
  }
  return {
    operation: "change_language_settings",
    workspaceId: createContentWorkspaceId(candidate.workspaceId),
    schemaVersion: candidate.schemaVersion,
    baseRevision: candidate.baseRevision as number,
    change: parseLanguageSettingsChange(candidate.change),
  };
}

async function savePageMutation(
  application: Awaited<ReturnType<typeof loadContentRevisionApplication>>,
  mutation: PageMutationBody,
  command: {
    actorId: ReturnType<typeof createContentActorId>;
    workspaceId: PageMutationBody["workspaceId"];
    schemaVersion: SiteDefinition["schemaVersion"];
    baseRevision: number;
    idempotencyKey: string;
  },
) {
  switch (mutation.operation) {
    case "create_page":
      return application.commands.createPage({
        ...command,
        title: mutation.title,
        slug: mutation.slug,
        startingLayout: mutation.startingLayout,
      });
    case "rename_page":
      return application.commands.renamePage({
        ...command,
        pageId: mutation.pageId,
        title: mutation.title,
        slug: mutation.slug,
        ...(mutation.languages === undefined
          ? {}
          : { languages: mutation.languages }),
      });
    case "duplicate_page":
      return application.commands.duplicatePage({
        ...command,
        pageId: mutation.pageId,
        title: mutation.title,
        slug: mutation.slug,
      });
    case "delete_page":
      return application.commands.deletePage({
        ...command,
        pageId: mutation.pageId,
      });
  }
}

async function saveBlogMutation(
  application: Awaited<ReturnType<typeof loadContentRevisionApplication>>,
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

function selectedBlogPostId(
  mutation: BlogMutationBody,
): SiteDefinition["blog"]["posts"][number]["id"] | null {
  return mutation.operation === "unpublish_blog_post"
    ? null
    : mutation.operation === "create_blog_post"
      ? mutation.post.id
      : mutation.postId;
}

export async function GET(request: Request) {
  try {
    const authenticated = await loadHumanIdentityRequestContext(
      request.headers,
    );
    const access = await authorizeAuthenticatedHumanIdentity(authenticated);
    if (access.state !== "authorized") {
      throw new AccessDeniedError("membership_not_active");
    }
    const url = new URL(request.url);
    const workspaceParameter = url.searchParams.get("workspaceId");
    const revisionParameter = url.searchParams.get("revision");
    const postParameter = url.searchParams.get("post");
    const mediaAccessToken = url.searchParams.get("accessToken");
    if (workspaceParameter === null && revisionParameter === null) {
      return Response.json(
        {
          mutationToken: await createHumanMutationToken(access.identity),
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (workspaceParameter === null || revisionParameter === null) {
      return Response.json({ error: "invalid_preview" }, { status: 400 });
    }
    const revisionNumber = Number(revisionParameter);
    if (
      !Number.isSafeInteger(revisionNumber) ||
      revisionNumber < 0 ||
      String(revisionNumber) !== revisionParameter
    ) {
      return Response.json({ error: "invalid_preview" }, { status: 400 });
    }
    const workspaceId = createContentWorkspaceId(workspaceParameter);
    const actorId = createContentActorId(access.membership.id);
    await requireExistingContentWorkspaceAccess(workspaceId, actorId);
    const application = await loadContentRevisionApplication(
      workspaceId,
      actorId,
    );
    const revision = await application.queries.getRevisionWithBookmark(
      revisionNumber,
    );
    if (
      revision === null ||
      !(await application.queries.isRevisionCurrent(revision))
    ) {
      return Response.json({ error: "preview_unavailable" }, { status: 409 });
    }
    if (
      postParameter !== null &&
      !revision.definition.blog.posts.some(
        ({ slug, targetVisibility }) =>
          slug === postParameter && targetVisibility === "public",
      )
    ) {
      return Response.json({ error: "preview_unavailable" }, { status: 409 });
    }
    const capability = await createRevisionPreviewCapability({
      identity: access.identity,
      workspaceId,
      revision: revisionNumber,
    });
    const revisionAssetIds = [
      ...new Set(
        (homePage(revision.definition).media ?? []).map(
          (occurrence) => occurrence.asset.assetId,
        ),
      ),
    ];
    await Promise.all(
      revisionAssetIds.map((assetId) =>
        verifyHumanMediaAccessToken(
          mediaAccessToken,
          access.identity,
          assetId,
        ),
      ),
    );
    const previewQuery = new URLSearchParams({
      capability,
      bookmark: revision.bookmark,
      ...(mediaAccessToken === null
        ? {}
        : { accessToken: mediaAccessToken }),
    });
    const previewUrl =
      `/__foundry/preview/${workspaceId}/${revisionNumber}` +
      (postParameter === null
        ? ""
        : `/blog/${encodeURIComponent(postParameter)}`) +
      `?${previewQuery.toString()}`;
    return Response.redirect(new URL(previewUrl, request.url), 307);
  } catch (error) {
    if (
      error instanceof AccessIdentityError ||
      error instanceof AccessDeniedError ||
      isContentWorkspaceAccessError(error) ||
      error instanceof HumanRequestIntegrityError
    ) {
      return Response.json({ error: "request_check_failed" }, { status: 403 });
    }
    if (
      error instanceof HumanAccessConfigurationError ||
      error instanceof ContentRevisionConfigurationError ||
      error instanceof MediaAssetConfigurationError
    ) {
      return Response.json(
        { error: "request_check_unavailable" },
        { status: 503 },
      );
    }
    if (error instanceof TypeError) {
      return Response.json({ error: "invalid_preview" }, { status: 400 });
    }
    throw error;
  }
}

function parseSaveBody(
  value: unknown,
):
  | Readonly<{ ok: true; body: SaveBody }>
  | Readonly<{ ok: false; fields?: Readonly<Record<string, string>> }> {
  if (typeof value !== "object" || value === null) {
    return { ok: false };
  }
  const candidate = value as Record<string, unknown>;
  if (
    !Number.isInteger(candidate.baseRevision) ||
    (candidate.baseRevision as number) < 0 ||
    typeof candidate.workspaceId !== "string" ||
    typeof candidate.schemaVersion !== "string" ||
    !Array.isArray(candidate.edits)
  ) {
    return { ok: false };
  }
  // A save carries one structural change per page, each naming its own page
  // through its slot id. The shape is checked here; whether the site holds
  // that page is the domain's decision. Two changes for the same page would
  // make the result depend on their order, so they are refused.
  const isComposition = (entry: unknown): entry is PageComposition =>
    typeof entry === "object" &&
    entry !== null &&
    "slotId" in entry &&
    typeof entry.slotId === "string" &&
    isPageCompositionSlotId(entry.slotId) &&
    "components" in entry &&
    Array.isArray(entry.components);
  // A browser tab opened before this release still sends one `composition`.
  // It is read as a list of one, so an owner mid-edit at the moment of release
  // does not silently lose their unsaved structural change.
  const submitted =
    "compositions" in candidate
      ? candidate.compositions
      : candidate.composition === undefined
        ? undefined
        : [candidate.composition];
  const compositions =
    submitted === undefined
      ? undefined
      : Array.isArray(submitted) &&
          submitted.every(isComposition) &&
          new Set(
            (submitted as PageComposition[]).map(({ slotId }) => slotId),
          ).size === submitted.length
        ? (submitted as PageComposition[])
        : undefined;
  // Translations an Undo took back out (#299).
  const clearedTranslations = parseClearedTranslations(
    candidate.clearedTranslations,
  );
  const hasClearedTranslations = (clearedTranslations?.length ?? 0) > 0;
  if (
    candidate.edits.length === 0 &&
    (compositions === undefined || compositions.length === 0) &&
    !hasClearedTranslations
  ) {
    return { ok: false };
  }
  if (submitted !== undefined && compositions === undefined) {
    return {
      ok: false,
      fields: {
        compositions:
          "Provide a registered slot and its component collection for each page.",
      },
    };
  }
  const errors = Object.create(null) as Record<string, string>;
  if (clearedTranslations === null) {
    errors.clearedTranslations =
      "Provide a language and a field path for each translation to clear.";
  }
  const edits = parseSiteDefinitionEdits(candidate.edits, errors);
  if (Object.keys(errors).length > 0) {
    return { ok: false, fields: errors };
  }
  try {
    return {
      ok: true,
      body: {
        workspaceId: createContentWorkspaceId(candidate.workspaceId),
        schemaVersion:
          candidate.schemaVersion as SiteDefinition["schemaVersion"],
        baseRevision: candidate.baseRevision as number,
        edits,
        ...(compositions === undefined ? {} : { compositions }),
        ...(hasClearedTranslations && clearedTranslations !== null
          ? { clearedTranslations }
          : {}),
      },
    };
  } catch {
    return {
      ok: false,
      fields: { workspaceId: "Provide a valid workspace ID." },
    };
  }
}

export async function POST(request: Request) {
  try {
    const authenticated = await loadHumanIdentityRequestContext(
      request.headers,
    );
    await verifyHumanMutation(request, authenticated.identity);
    const access = await authorizeAuthenticatedHumanIdentity(authenticated);
    if (access.state !== "authorized") {
      throw new AccessDeniedError("membership_not_active");
    }
    const submitted: unknown = await request.json();
    const actorId = createContentActorId(access.membership.id);
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    let blogMutation: BlogMutationBody | null;
    try {
      blogMutation = parseBlogMutation(submitted);
    } catch (error) {
      if (
        (error instanceof TypeError ||
          error instanceof RichTextValidationError) &&
        typeof submitted === "object" &&
        submitted !== null &&
        "operation" in submitted &&
        isBlogMutationOperation(submitted.operation)
      ) {
        const candidate = submitted as Record<string, unknown>;
        const rawPostId =
          candidate.operation === "create_blog_post" &&
          typeof candidate.post === "object" &&
          candidate.post !== null
            ? (candidate.post as Record<string, unknown>).id
            : candidate.postId;
        let postId = null;
        if (typeof rawPostId === "string") {
          try {
            postId = createBlogPostId(rawPostId);
          } catch {
            // A malformed target is represented by the null audit target.
          }
        }
        let workspaceId = await contentWorkspaceIdForActor(actorId);
        if (typeof candidate.workspaceId === "string") {
          try {
            const requestedWorkspaceId = createContentWorkspaceId(
              candidate.workspaceId,
            );
            await requireExistingContentWorkspaceAccess(
              requestedWorkspaceId,
              actorId,
            );
            workspaceId = requestedWorkspaceId;
          } catch (workspaceError) {
            if (
              !(workspaceError instanceof TypeError) &&
              !isContentWorkspaceAccessError(workspaceError)
            ) {
              throw workspaceError;
            }
          }
        }
        const application = await loadContentRevisionApplication(
          workspaceId,
          actorId,
        );
        await application.commands.recordRejectedBlogPostCommand({
          actorId,
          postId,
          commandType:
            blogMutationCommandTypes[
              candidate.operation as BlogMutationOperation
            ],
          reasonCode: "blog_command_invalid",
          requestId: idempotencyKey,
        });
        return Response.json({ error: "invalid_command" }, { status: 400 });
      }
      throw error;
    }
    if (blogMutation !== null) {
      const application = await loadContentRevisionApplication(
        blogMutation.workspaceId,
        actorId,
      );
      const command = {
        actorId,
        workspaceId: blogMutation.workspaceId,
        siteId: installedSiteDefinition.site.id,
        schemaVersion: blogMutation.schemaVersion,
        baseRevision: blogMutation.baseRevision,
        idempotencyKey,
      };
      const saved = await saveBlogMutation(
        application,
        blogMutation,
        command,
      );
      const selectedId = selectedBlogPostId(blogMutation);
      const selectedPost = saved.definition.blog.posts.find(
        ({ id }) => id === selectedId,
      );
      const previewQuery =
        selectedPost === undefined
          ? ""
          : `&post=${encodeURIComponent(selectedPost.slug)}`;
      return Response.json(
        {
          ...saved,
          previewUrl:
            `${revisionPreviewGatewayUrl(saved.workspaceId, saved.revision)}` +
            previewQuery,
        },
        { status: 201 },
      );
    }
    const languageSettings = parseLanguageSettings(submitted);
    if (languageSettings !== null) {
      // Settings is Owner-only, and so is this change to the whole site.
      // The command checks it, so every path into the command is checked.
      const application = await loadContentRevisionApplication(
        languageSettings.workspaceId,
        actorId,
        undefined,
        {
          authorizeLanguageSettings: () =>
            access.application.queries.requireCapability({
              actor: access.identity,
              capability: "site.languages.manage",
            }),
        },
      );
      const result = await application.commands.changeLanguageSettings({
        actorId,
        workspaceId: languageSettings.workspaceId,
        schemaVersion: languageSettings.schemaVersion,
        baseRevision: languageSettings.baseRevision,
        idempotencyKey,
        change: languageSettings.change,
      });
      return Response.json(
        {
          ...result.revision,
          previewUrl: revisionPreviewGatewayUrl(
            result.revision.workspaceId,
            result.revision.revision,
          ),
        },
        { status: 201 },
      );
    }
    const pageMutation = parsePageMutation(submitted);
    if (pageMutation !== null) {
      const application = await loadContentRevisionApplication(
        pageMutation.workspaceId,
        actorId,
      );
      const result = await savePageMutation(application, pageMutation, {
        actorId,
        workspaceId: pageMutation.workspaceId,
        schemaVersion: pageMutation.schemaVersion,
        baseRevision: pageMutation.baseRevision,
        idempotencyKey,
      });
      return Response.json(
        {
          ...result.revision,
          // The page the operation acted on: the new page for a create or a
          // duplicate, so the dashboard can open it straight away.
          pageId: result.pageId,
          previewUrl: revisionPreviewGatewayUrl(
            result.revision.workspaceId,
            result.revision.revision,
          ),
        },
        { status: 201 },
      );
    }
    const operation =
      typeof submitted === "object" &&
      submitted !== null &&
      "operation" in submitted &&
      (submitted.operation === "create_default_workspace" ||
        submitted.operation === "create_workspace")
        ? submitted.operation
        : undefined;
    if (
      typeof submitted === "object" &&
      submitted !== null &&
      "operation" in submitted &&
      submitted.operation === "open_preview"
    ) {
      const candidate = submitted as Record<string, unknown>;
      if (
        typeof candidate.workspaceId !== "string" ||
        !Number.isSafeInteger(candidate.revision) ||
        (candidate.revision as number) < 0 ||
        !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)
      ) {
        return Response.json({ error: "invalid_command" }, { status: 400 });
      }
      let workspaceId;
      try {
        workspaceId = createContentWorkspaceId(candidate.workspaceId);
      } catch {
        return Response.json({ error: "invalid_command" }, { status: 400 });
      }
      await requireExistingContentWorkspaceAccess(workspaceId, actorId);
      const application = await loadContentRevisionApplication(
        workspaceId,
        actorId,
      );
      const revision = await application.queries.getRevisionWithBookmark(
        candidate.revision as number,
      );
      if (
        revision === null ||
        !(await application.queries.isRevisionCurrent(revision))
      ) {
        return Response.json(
          { error: "preview_unavailable" },
          { status: 409 },
        );
      }
      // Every photo the previewed revision references — placed occurrences and
      // page-component image fields — so the authenticated preview can fetch
      // each one at full resolution.
      const requestedAssetIds = [
        ...siteDefinitionReferencedMediaAssetIds(revision.definition),
      ].map((assetId) => createMediaAssetId(assetId));
      const mediaApplication = await loadMediaAssetApplication(actorId);
      const grant = await mediaApplication.commands.grantRevisionAccess({
        actorId,
        workspaceId,
        assetIds: requestedAssetIds,
        idempotencyKey,
      });
      const mediaCapability = await createHumanMediaAccessToken(
        access.identity,
        grant.assetIds,
        grant.accessGrantedAt,
      );
      const previewCapability = await createRevisionPreviewCapability({
        identity: access.identity,
        workspaceId,
        revision: revision.revision,
      });
      const previewQuery = new URLSearchParams({
        capability: previewCapability,
        bookmark: revision.bookmark,
        accessToken: mediaCapability.token,
      });
      return Response.json({
        previewUrl:
          `/__foundry/preview/${workspaceId}/${revision.revision}?${previewQuery.toString()}`,
      });
    }
    if (operation !== undefined) {
      // The default workspace goes through the shared open operation, so this
      // API operation and the dashboard's own first visit create it the same
      // way. A `create_workspace` request asks for a separate workspace, whose
      // id comes from the request's own idempotency key.
      let created: ContentRevision;
      if (operation === "create_default_workspace") {
        created = (
          await openDefaultContentWorkspace(actorId, idempotencyKey)
        ).revision;
      } else {
        const workspaceId = await contentWorkspaceIdForMutation(
          actorId,
          idempotencyKey,
        );
        const application = await loadContentRevisionApplication(
          workspaceId,
          actorId,
        );
        created = await application.commands.create({
          actorId,
          workspaceId,
          idempotencyKey,
        });
      }
      return Response.json(
        {
          ...created,
          previewUrl: revisionPreviewGatewayUrl(
            created.workspaceId,
            created.revision,
          ),
        },
        { status: 201 },
      );
    }
    const parsed = parseSaveBody(submitted);
    if (!parsed.ok && parsed.fields !== undefined) {
      return Response.json(
        { error: "validation_failed", fields: parsed.fields },
        { status: 422 },
      );
    }
    if (!parsed.ok) {
      return Response.json({ error: "invalid_command" }, { status: 400 });
    }
    const body = parsed.body;
    const application = await loadContentRevisionApplication(
      body.workspaceId,
      actorId,
    );
    const saved = await application.commands.save({
      actorId,
      workspaceId: body.workspaceId,
      schemaVersion: body.schemaVersion,
      baseRevision: body.baseRevision,
      edits: body.edits,
      ...(body.compositions === undefined
        ? {}
        : { compositions: body.compositions }),
      ...(body.clearedTranslations === undefined
        ? {}
        : { clearedTranslations: body.clearedTranslations }),
      idempotencyKey,
    });
    return Response.json(
      {
        ...saved,
        previewUrl: revisionPreviewGatewayUrl(
          saved.workspaceId,
          saved.revision,
        ),
      },
      { status: 201 },
    );
  } catch (error) {
    // A refused page operation is a validation failure with two extra things
    // the dashboard shows: the stable reason, and the links that still point
    // at a page whose delete was refused.
    if (error instanceof ContentPageOperationError) {
      return Response.json(
        {
          error: "validation_failed",
          fields: error.fields,
          reason: error.code,
          references: error.references,
        },
        { status: 422 },
      );
    }
    if (error instanceof ContentLanguageSettingsError) {
      return Response.json(
        { error: "validation_failed", fields: error.fields, reason: error.code },
        { status: 422 },
      );
    }
    if (isContentRevisionValidationError(error)) {
      return Response.json(
        { error: "validation_failed", fields: error.fields },
        { status: 422 },
      );
    }
    if (isContentRevisionConflictError(error)) {
      return Response.json(
        {
          error: "revision_conflict",
          currentRevision: error.currentRevision,
        },
        { status: 409 },
      );
    }
    if (isContentRevisionIdempotencyError(error)) {
      return Response.json(
        { error: "idempotency_key_conflict" },
        { status: 409 },
      );
    }
    if (isMediaValidationError(error)) {
      return Response.json(
        { error: "idempotency_key_conflict" },
        { status: 409 },
      );
    }
    if (error instanceof ContentRevisionStaleError) {
      return Response.json(
        {
          error: "revision_stale",
          ...(error.acknowledgedRevision === undefined
            ? {}
            : { acknowledgedRevision: error.acknowledgedRevision }),
        },
        { status: 409 },
      );
    }
    if (
      isContentWorkspaceAccessError(error) ||
      isMediaSiteAccessError(error)
    ) {
      return Response.json({ error: "workspace_access_denied" }, { status: 403 });
    }
    if (
      error instanceof AccessIdentityError ||
      error instanceof AccessDeniedError ||
      error instanceof HumanRequestIntegrityError
    ) {
      return Response.json({ error: "request_check_failed" }, { status: 403 });
    }
    if (
      error instanceof HumanAccessConfigurationError ||
      error instanceof ContentRevisionConfigurationError ||
      error instanceof MediaAssetConfigurationError
    ) {
      return Response.json(
        { error: "request_check_unavailable" },
        { status: 503 },
      );
    }
    if (error instanceof SyntaxError || error instanceof TypeError) {
      return Response.json({ error: "invalid_command" }, { status: 400 });
    }
    throw error;
  }
}
