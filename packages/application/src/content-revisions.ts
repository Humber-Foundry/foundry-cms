import {
  addPageToDefinition,
  applyPageComposition,
  applySiteDefinitionEdits,
  bindSiteMediaOccurrence,
  blogPostIdsForSiteDefinitionEdits,
  DuplicateEditableSiteFieldPathError,
  RepeatedSectionIdError,
  repeatedSectionIdRefusalKey,
  repeatedSectionIdSentence,
  requireUniqueSectionIds,
  requireUniqueSectionIdsIfReadable,
  duplicatePageInDefinition,
  findPageById,
  mintedPageId,
  removePageFromDefinition,
  setPageLanguages,
  SiteMediaOccurrencePageError,
  PageLifecycleError,
  changeSiteLanguages,
  LanguageSettingsError,
  type LanguageSettingsChange,
  type LanguageSettingsErrorCode,
  type PageLifecycleErrorCode,
  type PageLinkReference,
  createBlogPostDefinition,
  createBlogPostId,
  editBlogPostDefinition,
  listTranslatableSiteFields,
  republishBlogPostDefinition,
  unpublishBlogPostDefinition,
  BlogPostSchemaError,
  clearTranslation,
  isTranslationLanguage,
  pruneTranslations,
  type TranslationClear,
  type TranslationSaveChanges,
  foundationPageComponentRegistry,
  findPageByCompositionSlotId,
  findPageByMediaOccurrenceId,
  homePage,
  isSiteDefinitionWithPageComponents,
  pageCompositionSlotId,
  pageFieldPath,
  planPageSectionRestructure,
  sectionOriginalIn,
  sectionOriginalQueries,
  sectionOriginalSearchLength,
  sectionVariantFieldPath,
  type BlogPost,
  type BlogPostId,
  type PageComposition,
  type PageComponentRegistry,
  type PageSection,
  type PageSectionOperation,
  type SectionOriginalQuery,
  type SiteDefinition,
  siteDefinitionReferencedMediaAssetIds,
  type SiteDefinitionEdit,
  type SiteId,
  type SitePage,
  type StoredSiteDefinitionSchemaVersion,
  type SiteMediaOccurrence,
} from "@humber-foundry/site-definition";
import { AccessDeniedError } from "./human-access";
import { sha256CanonicalJson } from "./deterministic-hash";
import {
  createBlogPostArtifactFingerprint,
  createBlogPostArtifactFingerprints,
  type BlogPostArtifactFingerprint,
} from "./blog-artifacts";
import { brandErrorClass } from "./error-brand";

export type ContentRevisionInputs = Readonly<{
  contentHash: string;
  schemaVersion: StoredSiteDefinitionSchemaVersion;
  rendererVersion: string;
  productionBase: string;
}>;

declare const contentWorkspaceIdBrand: unique symbol;
export type ContentWorkspaceId = string & {
  readonly [contentWorkspaceIdBrand]: "ContentWorkspaceId";
};

export function createContentWorkspaceId(value: string): ContentWorkspaceId {
  if (!/^workspace_[a-z0-9_]+$/.test(value)) {
    throw new TypeError("content_workspace_id_invalid");
  }
  return value as ContentWorkspaceId;
}

declare const contentActorIdBrand: unique symbol;
export type ContentActorId = string & {
  readonly [contentActorIdBrand]: "ContentActorId";
};

export const publishedBaseContentActorId =
  "system:published-base" as ContentActorId;

export function createContentActorId(value: string): ContentActorId {
  if (!/^(?:membership|mcp|integration)[-_][A-Za-z0-9._:-]+$/.test(value)) {
    throw new TypeError("content_actor_id_invalid");
  }
  return value as ContentActorId;
}

export function restoreContentActorId(value: string): ContentActorId {
  return value === publishedBaseContentActorId
    ? publishedBaseContentActorId
    : createContentActorId(value);
}

export type ContentRevision = Readonly<{
  workspaceId: ContentWorkspaceId;
  revision: number;
  definition: SiteDefinition;
  inputs: ContentRevisionInputs;
  createdAt: string;
  createdBy: ContentActorId;
}>;

export type SavedContentRevision = ContentRevision &
  Readonly<{ bookmark: string }>;

export type JoinedMcpMutationAudit = Readonly<{
  invocationId: string;
  connectionId: string;
  actorId: string;
  siteId: SiteDefinition["site"]["id"];
  operation: string;
  inputHash: string;
  protocolVersion: string;
  scopesEvaluated: ReadonlyArray<string>;
  idempotencyKey: string;
  occurredAt: string;
  contractVersion: string;
}>;

export type JoinedMcpMutationResult = Readonly<{
  resultHash: string;
  workspaceId: ContentWorkspaceId;
  revision: number;
  contentHash: string;
  previewId?: string;
}>;

export type SaveContentRevisionCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  /**
   * The structural change of each page whose sections changed, at most one per
   * page. Each composition names its own page through its `slotId`, so a save
   * that carries several pages writes each one onto the page it belongs to.
   */
  compositions?: ReadonlyArray<PageComposition>;
  /**
   * Translations this save takes out, so each field shows its
   * default-language text again. The editor sends one when Undo goes back
   * past a saved translation (spec #291 section 4.1). A translation the draft
   * does not hold is no change.
   */
  clearedTranslations?: ReadonlyArray<TranslationClear>;
  idempotencyKey: string;
  joinedAudit?: JoinedMcpMutationAudit;
}>;

type BlogPostMutationCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  siteId: SiteDefinition["site"]["id"];
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  idempotencyKey: string;
}>;

/**
 * Start one post. `translations` is optional: the edits and cleared
 * translations `translationSaveChanges` built for a post started in another
 * language (issue #298). They are written after the post, in the same
 * revision.
 */
export type CreateBlogPostCommand = BlogPostMutationCommand &
  Readonly<{
    post: Omit<
      BlogPost,
      "revision" | "collectionState" | "targetVisibility"
    >;
    translations?: TranslationSaveChanges;
  }>;

/**
 * Rewrite one post. `post` is the whole default-language post, and every
 * translation is kept. `translations` is a write in the other languages:
 * the edits and cleared translations `translationSaveChanges` built (issue
 * #298). A command may carry one of them or both. The post composer sends
 * both, so one save of the post in every language is one revision (#398).
 * With both, the post is written first, then the translations, because
 * `translationSaveChanges` reads the `basis` against the saved
 * default-language text. Each translation must be of this post.
 */
export type EditBlogPostCommand = BlogPostMutationCommand &
  Readonly<{ postId: BlogPostId }> &
  (
    | Readonly<{
        post: Omit<
          BlogPost,
          "id" | "revision" | "collectionState" | "targetVisibility"
        >;
        translations?: TranslationSaveChanges;
      }>
    | Readonly<{
        translations: TranslationSaveChanges;
      }>
  );

/**
 * What a blog post write gives back: the new revision, the post it acted on,
 * and whether the store answered from the record of an earlier identical
 * request. It is the saved revision with two extra fields, so every caller
 * that already read the revision keeps reading it unchanged.
 *
 * `postId` and `replayed` are what an MCP tool has to report, the same two
 * things `PageMutationResult` reports for a page. See ADR-0036.
 */
export type BlogPostMutationResult = SavedContentRevision &
  Readonly<{ postId: BlogPostId; replayed: boolean }>;

export type UnpublishBlogPostCommand = BlogPostMutationCommand &
  Readonly<{ postId: BlogPostId }>;
export type RepublishBlogPostCommand = BlogPostMutationCommand &
  Readonly<{ postId: BlogPostId }>;

type BlogPostAuditState = Readonly<{
  revision: number;
  targetVisibility: BlogPost["targetVisibility"];
  aggregateRevision?: number;
  liveRevision?: number | null;
  aggregateVersion?: number;
}> | null;

type BlogPostTransitionAudit = Readonly<{
  postId: BlogPostId | null;
  commandType:
    | "blog.post.create"
    | "blog.post.edit"
    | "blog.post.unpublish"
    | "blog.post.republish";
  requestId: string;
  reasonCode: string;
  beforeState: BlogPostAuditState;
  afterState: BlogPostAuditState;
  occurredAt: string;
}>;

type BlogPostAggregateState = Readonly<{
  currentRevision: number;
  liveRevision: number | null;
  lastVerifiedRevision: number | null;
  lastVerifiedVisibility: BlogPost["targetVisibility"] | "absent" | null;
  version: number;
}>;

/**
 * Keep each section's stored style unless this save also edits that style.
 *
 * `page` is the page the composition belongs to. A section style is an
 * editable field of its page, so its field path carries the page id on every
 * page below the home page. Reading the style through the page keeps two pages
 * that hold sections with the same id apart.
 *
 * This is exported because it is the seam ticket #158 uses when the editor
 * composes a page other than the home page. Until then the one caller inside
 * this module passes the home page.
 */
export function compositionWithStoredSectionStyles(
  page: SitePage,
  composition: PageComposition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
): PageComposition {
  const existingById = new Map(
    page.sections.map((section) => [section.id, section]),
  );
  const variantEdits = new Map(
    edits
      .filter(({ path }) => path.endsWith(".variant"))
      .map(({ path, value }) => [path, value]),
  );
  return {
    ...composition,
    components: composition.components.map((component) => {
      const existing = existingById.get(component.id);
      if (
        existing === undefined ||
        variantEdits.get(
          pageFieldPath(page, sectionVariantFieldPath(component.id)),
        ) !== component.variant
      ) {
        return component;
      }
      if (component.type === "hero" && existing.type === "hero") {
        return { ...component, variant: existing.variant };
      }
      if (
        component.type === "services" &&
        existing.type === "services"
      ) {
        return { ...component, variant: existing.variant };
      }
      if (component.type === "proof" && existing.type === "proof") {
        return { ...component, variant: existing.variant };
      }
      if (
        component.type === "callToAction" &&
        existing.type === "callToAction"
      ) {
        return { ...component, variant: existing.variant };
      }
      return component;
    }),
  };
}

/**
 * What every page operation needs, whoever asks for it.
 *
 * These are the same five things every other content operation takes: who is
 * asking, which draft, which schema, which revision they read before they
 * decided, and the key that makes a retry safe. The dashboard sends them
 * through the revisions route; the MCP page tools (#161) send them directly.
 * There is one implementation, so both refuse for the same reasons.
 */
export type PageMutationCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  idempotencyKey: string;
  joinedAudit?: JoinedMcpMutationAudit;
}>;

/**
 * One change to the language settings of the draft: add or remove a site
 * language, choose the default language, or choose the address mode (#376).
 * It takes the same five things every page operation takes.
 */
export type ChangeLanguageSettingsCommand = PageMutationCommand &
  Readonly<{ change: LanguageSettingsChange }>;

export type LanguageSettingsResult = Readonly<{
  revision: SavedContentRevision;
  replayed: boolean;
}>;

export type CreatePageCommand = PageMutationCommand &
  Readonly<{
    title: string;
    slug: string;
    /** One of the ids in `pageStartingLayouts`, such as `blank`. */
    startingLayout: string;
    /** The languages the page is shown in. Absent means every one. */
    languages?: ReadonlyArray<string>;
  }>;

export type RenamePageCommand = PageMutationCommand &
  Readonly<{
    pageId: string;
    title: string;
    slug: string;
    /**
     * The languages the page is shown in, from the page settings ("This page
     * in: English, French", #300). Absent keeps the page's languages.
     */
    languages?: ReadonlyArray<string>;
  }>;

export type DuplicatePageCommand = PageMutationCommand &
  Readonly<{
    pageId: string;
    title: string;
    slug: string;
    /** The languages the copy is shown in. Absent keeps the source's. */
    languages?: ReadonlyArray<string>;
  }>;

export type DeletePageCommand = PageMutationCommand &
  Readonly<{ pageId: string }>;

/**
 * Change which sections one page holds, in which order, and in which section
 * style.
 *
 * It takes the same five things every other page operation takes, plus the
 * page and the list of section operations. The operations themselves are
 * planned by `planPageSectionRestructure` and written through the same page
 * composition boundary the editor writes through. See ADR-0035.
 */
export type RestructurePageCommand = PageMutationCommand &
  Readonly<{
    pageId: string;
    operations: ReadonlyArray<PageSectionOperation>;
  }>;

/**
 * The page id a create or a duplicate mints for this request.
 *
 * It is built from the one thing that identifies the request and nothing else:
 * its idempotency key, inside its workspace. Sending the same request twice
 * therefore mints the same id, so a retry after an unknown result can never
 * leave two pages behind. See ADR-0033.
 *
 * `createPage` and `duplicatePage` call this themselves. A caller only needs
 * it to name the page a request it already carried out made: the MCP page
 * tools call it when they replay a stored receipt, because a receipt records
 * the revision and not the page.
 */
export async function mintedContentPageId(
  input: Readonly<{
    workspaceId: ContentWorkspaceId;
    idempotencyKey: string;
  }>,
): Promise<string> {
  return mintedPageId(
    await sha256CanonicalJson({
      purpose: "foundry.page.id",
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
    }),
  );
}

/**
 * The blog post id an agent's create mints for this request.
 *
 * A blog post id is a version 4 UUID, and the same request must always mint
 * the same one, so the bytes come from the request's own digest rather than
 * from a random source. The digest is built from the idempotency key inside
 * its workspace, exactly as `mintedContentPageId` builds a page id, so a
 * retry after an unknown result can never leave two posts behind.
 *
 * An agent never chooses the id. The MCP blog tools call this to mint it, and
 * call it again to name the post a stored receipt was for. See ADR-0036.
 */
export async function mintedContentBlogPostId(
  input: Readonly<{
    workspaceId: ContentWorkspaceId;
    idempotencyKey: string;
  }>,
): Promise<BlogPostId> {
  const digest = await sha256CanonicalJson({
    purpose: "foundry.blog.post.id",
    workspaceId: input.workspaceId,
    idempotencyKey: input.idempotencyKey,
  });
  // Version 4 and variant 10xx, so the value passes `createBlogPostId` and
  // reads as a UUID everywhere a post id is shown or stored.
  const version = `4${digest.slice(13, 16)}`;
  const variant = `${"89ab"[Number.parseInt(digest[16]!, 16) % 4]}${digest.slice(17, 20)}`;
  return createBlogPostId(
    [
      digest.slice(0, 8),
      digest.slice(8, 12),
      version,
      variant,
      digest.slice(20, 32),
    ].join("-"),
  );
}

/**
 * What a page operation gives back.
 *
 * `pageId` is the page the operation acted on: the new page for a create or a
 * duplicate, the named page for a rename or a delete. `replayed` is true when
 * this exact request had already been carried out, in which case no second
 * page was made and no second revision was written.
 */
export type PageMutationResult = Readonly<{
  revision: SavedContentRevision;
  pageId: string;
  replayed: boolean;
}>;

export type CreateContentWorkspaceCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  idempotencyKey: string;
  joinedAudit?: JoinedMcpMutationAudit;
}>;

export type SaveContentMediaOccurrenceCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  occurrence: SiteMediaOccurrence;
  idempotencyKey: string;
  joinedAudit?: JoinedMcpMutationAudit;
}>;

/**
 * What a photo save will be checked against before any photo store write:
 * the save command without its retry key and without the photo revision,
 * which the photo store gives only when it writes (#446).
 */
export type CheckContentMediaOccurrenceCommand = Readonly<{
  actorId: ContentActorId;
  workspaceId: ContentWorkspaceId;
  schemaVersion: SiteDefinition["schemaVersion"];
  baseRevision: number;
  occurrenceId: SiteMediaOccurrence["occurrenceId"];
}>;

export function isValidContentMutationIdempotencyKey(
  value: string,
): boolean {
  return /^[A-Za-z0-9._:-]{16,128}$/u.test(value);
}

type PersistContentRevisionCommand = Readonly<{
  baseRevision: number;
  idempotencyKey: string;
  requestHash: string;
  revision: ContentRevision;
  mediaOccurrence?: Readonly<{
    occurrenceId: SiteMediaOccurrence["occurrenceId"];
    revision: number;
    assetId: string;
    crop: SiteMediaOccurrence["crop"];
  }>;
  blogTransitions?: ReadonlyArray<
    Omit<BlogPostTransitionAudit, "reasonCode" | "postId"> &
      Readonly<{
        postId: BlogPostId;
        revisionId: string;
        artifact: BlogPostArtifactFingerprint;
        observedAggregate: BlogPostAggregateState | null;
      }>
  >;
  blogArtifacts: ReadonlyArray<BlogPostArtifactFingerprint>;
  joinedAudit?: JoinedMcpMutationAudit;
}>;

export type ContentRevisionStore = Readonly<{
  initialize(
    initialRevision: ContentRevision,
    ownerActorId: ContentActorId,
    joinedAudit?: JoinedMcpMutationAudit,
  ): Promise<boolean>;
  requireAccess(actorId: ContentActorId): Promise<void>;
  addCollaborator(
    ownerActorId: ContentActorId,
    collaboratorActorId: ContentActorId,
  ): Promise<void>;
  replay(
    idempotencyKey: string,
    requestHash: string,
  ): Promise<SavedContentRevision | null>;
  getCurrent(): Promise<ContentRevision>;
  getRevision(
    revision: number,
    bookmark?: string,
  ): Promise<ContentRevision | null>;
  getRevisionWithBookmark(
    revision: number,
  ): Promise<SavedContentRevision | null>;
  /**
   * The newest revision at or below `atOrBelow` whose page holds the section
   * that `query` names, or `null` (ADR-0075). It searches the newest
   * `searchedRevisions` revisions and revision 0.
   */
  findSectionOriginal(
    query: SectionOriginalQuery &
      Readonly<{ atOrBelow: number; searchedRevisions: number }>,
  ): Promise<ContentRevision | null>;
  getBlogPostAggregate(
    postId: BlogPostId,
  ): Promise<BlogPostAggregateState | null>;
  persist(
    command: PersistContentRevisionCommand,
  ): Promise<
    Readonly<{
      revision: SavedContentRevision;
      replayed: boolean;
    }>
  >;
  recordRejectedBlogTransition(input: {
    workspaceId: ContentWorkspaceId;
    actorId: ContentActorId;
  } & BlogPostTransitionAudit): Promise<void>;
  recordJoinedMcpAudit(
    audit: JoinedMcpMutationAudit,
    result: JoinedMcpMutationResult,
  ): Promise<void>;
}>;

export class ContentRevisionConflictError extends Error {
  readonly currentRevision: number;

  constructor(currentRevision: number) {
    super("content_revision_conflict");
    this.name = "ContentRevisionConflictError";
    this.currentRevision = currentRevision;
  }
}

/** True for a ContentRevisionConflictError from any module copy (ADR-0067). */
export const isContentRevisionConflictError = brandErrorClass(
  ContentRevisionConflictError,
  "ContentRevisionConflictError",
);

export class ContentRevisionIdempotencyError extends Error {
  constructor() {
    super("content_revision_idempotency_key_conflict");
    this.name = "ContentRevisionIdempotencyError";
  }
}

/** True for a ContentRevisionIdempotencyError from any module copy (ADR-0067). */
export const isContentRevisionIdempotencyError = brandErrorClass(
  ContentRevisionIdempotencyError,
  "ContentRevisionIdempotencyError",
);

export class ContentRevisionValidationError extends Error {
  readonly fields: Readonly<Record<string, string>>;

  constructor(fields: Readonly<Record<string, string>>) {
    super("content_revision_validation_failed");
    this.name = "ContentRevisionValidationError";
    this.fields = fields;
  }
}

/** True for a ContentRevisionValidationError from any module copy (ADR-0067). */
export const isContentRevisionValidationError = brandErrorClass(
  ContentRevisionValidationError,
  "ContentRevisionValidationError",
);

/**
 * The posts whose stored translations hold at least one of `cleared`: the
 * posts these clears change. A clear of a translation that is not stored
 * changes no post.
 */
function postsWithClearedTranslations(
  definition: SiteDefinition,
  cleared: ReadonlyArray<TranslationClear>,
): ReadonlyArray<BlogPost> {
  return definition.blog.posts.filter(({ translations }) =>
    cleared.some(
      ({ language, path }) => translations?.[language]?.[path] !== undefined,
    ),
  );
}

/**
 * A draft that gives one field path twice has no language view, so it is
 * never saved (ADR-0056 section 9). This turns that error into a validation
 * failure that names the path, so the owner knows what to fix. Any other
 * error is returned as it is.
 */
function fieldPathConflictAsValidationError(error: unknown): unknown {
  // A section id used more than once is refused with one sentence that names
  // the id and its pages (ADR-0072). It names no single field, so it is
  // given under its own key.
  if (error instanceof RepeatedSectionIdError) {
    return new ContentRevisionValidationError({
      [repeatedSectionIdRefusalKey]: error.sentence,
    });
  }
  if (!(error instanceof DuplicateEditableSiteFieldPathError)) return error;
  return new ContentRevisionValidationError({
    [error.path]: `Two parts of the site use the field ${error.path}. Give one of them another id.`,
  });
}

/**
 * Refuses a write on a stored draft whose section ids cannot be read, before
 * the write reads anything else in the draft. Such a draft has the wrong
 * shape, for example the pre-1.7.0 `home` shape with no `pages` list. It is
 * refused as stale, as publish refuses it (#459, #481), and nothing is
 * written.
 *
 * It refuses only a wrong shape. A section id used more than once does not
 * throw here: each caller keeps the refusal it gave before, so the Owner
 * still reads the sentence that names the id (ADR-0072). Every write path
 * that reads the pages of a stored draft calls it before that read.
 */
export function requireReadableStoredDraft(definition: SiteDefinition): void {
  let readable: boolean;
  try {
    readable = requireUniqueSectionIdsIfReadable(definition);
  } catch (error) {
    // The ids can be read, so the shape is right. The caller refuses the
    // repeated id.
    if (error instanceof RepeatedSectionIdError) return;
    throw error;
  }
  if (!readable) throw new ContentRevisionStaleError();
}

/**
 * The posts a save's edits write to. A stored draft that holds one section id
 * twice on one page gives a field path twice, and the paths cannot be read.
 * The repeated section id is the cause, so the save is refused with the
 * sentence that names it and its page (ADR-0072).
 */
function blogPostIdsOfEdits(
  definition: SiteDefinition,
  edits: ReadonlyArray<SiteDefinitionEdit>,
): ReadonlyArray<BlogPostId> {
  try {
    return blogPostIdsForSiteDefinitionEdits(definition, edits);
  } catch (error) {
    const sentence =
      error instanceof DuplicateEditableSiteFieldPathError
        ? repeatedSectionIdSentence(definition)
        : null;
    if (sentence !== null) {
      throw new ContentRevisionValidationError({
        [repeatedSectionIdRefusalKey]: sentence,
      });
    }
    throw error;
  }
}

/**
 * A page operation the draft refused.
 *
 * It is a validation failure like any other, so every caller that already
 * handles `ContentRevisionValidationError` answers it with the same 422 and
 * the same per-field sentences. It carries two extra things for a caller that
 * wants them: `code`, the stable word a program reads, and `references`, the
 * links that still point at a page whose delete was refused. The dashboard
 * uses `references` to name those links and offer to open them; the MCP page
 * tools (#161) read `code`.
 */
export class ContentPageOperationError extends ContentRevisionValidationError {
  readonly code: PageLifecycleErrorCode;
  readonly references: ReadonlyArray<PageLinkReference>;

  constructor(error: PageLifecycleError) {
    super(error.fields);
    this.name = "ContentPageOperationError";
    this.code = error.code;
    this.references = error.references;
  }
}

/**
 * A language settings change the draft refused (#376).
 *
 * It is a validation failure on the `languages` field, so a caller that
 * handles `ContentRevisionValidationError` answers it with the same 422. It
 * carries `code`, the stable word a program reads.
 */
export class ContentLanguageSettingsError extends ContentRevisionValidationError {
  readonly code: LanguageSettingsErrorCode;

  constructor(error: LanguageSettingsError) {
    super({ languages: error.message });
    this.name = "ContentLanguageSettingsError";
    this.code = error.code;
  }
}

export class ContentRevisionConfigurationError extends Error {
  constructor() {
    super("content_revision_not_configured");
    this.name = "ContentRevisionConfigurationError";
  }
}

export class ContentWorkspaceAccessError extends Error {
  constructor() {
    super("content_workspace_access_denied");
    this.name = "ContentWorkspaceAccessError";
  }
}

/** True for a ContentWorkspaceAccessError from any module copy (ADR-0067). */
export const isContentWorkspaceAccessError = brandErrorClass(
  ContentWorkspaceAccessError,
  "ContentWorkspaceAccessError",
);

export class ContentRevisionStaleError extends Error {
  readonly acknowledgedRevision: number | undefined;

  constructor(acknowledgedRevision?: number) {
    super("content_revision_stale");
    this.name = "ContentRevisionStaleError";
    this.acknowledgedRevision = acknowledgedRevision;
  }
}

export class ContentRevisionBookmarkError extends Error {
  constructor() {
    super("content_revision_bookmark_invalid");
    this.name = "ContentRevisionBookmarkError";
  }
}

export function assertContentRevisionIdempotency(
  recordedRequestHash: string,
  requestHash: string,
): void {
  if (recordedRequestHash !== requestHash) {
    throw new ContentRevisionIdempotencyError();
  }
}

export function assertContentRevisionBase(
  baseRevision: number,
  currentRevision: number,
): void {
  if (baseRevision !== currentRevision) {
    throw new ContentRevisionConflictError(currentRevision);
  }
}

export function withContentRevisionBookmark(
  revision: ContentRevision,
  bookmark: string,
): SavedContentRevision {
  return { ...revision, bookmark };
}

export function isContentRevisionRenderableBy(
  revision: ContentRevision,
  inputs: Readonly<{
    schemaVersion: SiteDefinition["schemaVersion"];
    rendererVersion: string;
    productionBase: string;
  }>,
): boolean {
  return (
    revision.inputs.schemaVersion === inputs.schemaVersion &&
    revision.inputs.rendererVersion === inputs.rendererVersion &&
    revision.inputs.productionBase === inputs.productionBase
  );
}

function deepFreeze<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function immutableRevision(revision: ContentRevision): ContentRevision {
  return deepFreeze(structuredClone(revision));
}

export type InMemoryMediaContentCoordinator = Readonly<{
  runExclusive<Value>(operation: () => Promise<Value>): Promise<Value>;
}>;

export function createInMemoryMediaContentCoordinator(): InMemoryMediaContentCoordinator {
  let tail = Promise.resolve();

  return Object.freeze({
    async runExclusive<Value>(operation: () => Promise<Value>): Promise<Value> {
      const previous = tail;
      let release = () => {};
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  });
}

/**
 * The blog post state that the in-memory content revision stores of one site
 * share: each post's aggregate and the id of every post revision written.
 *
 * In D1 these are site rows (`blog_posts`, `blog_post_revisions`), so a post
 * id belongs to the whole site, not to one workspace. Give the stores of one
 * site the same state to get that behaviour in memory (#429).
 */
export type InMemoryBlogPostSiteState = Readonly<{
  aggregates: Map<BlogPostId, BlogPostAggregateState>;
  postRevisionIds: Set<string>;
}>;

export function createInMemoryBlogPostSiteState(): InMemoryBlogPostSiteState {
  return { aggregates: new Map(), postRevisionIds: new Set() };
}

export function createInMemoryContentRevisionStore({
  isMediaOccurrenceCurrent = async () => true,
  isMediaAssetAvailable = async () => true,
  mediaContentCoordinator,
  blogPostSiteState = createInMemoryBlogPostSiteState(),
}: {
  isMediaOccurrenceCurrent?: (
    occurrence: NonNullable<PersistContentRevisionCommand["mediaOccurrence"]>,
  ) => Promise<boolean>;
  isMediaAssetAvailable?: (assetId: string) => Promise<boolean>;
  mediaContentCoordinator?: InMemoryMediaContentCoordinator;
  /** Share one site state between the stores of one site. */
  blogPostSiteState?: InMemoryBlogPostSiteState;
} = {}): ContentRevisionStore {
  const revisions = new Map<number, ContentRevision>();
  const receipts = new Map<
    string,
    Readonly<{ requestHash: string; revision: SavedContentRevision }>
  >();
  let currentRevision = 0;
  let ownerActorId: ContentActorId | undefined;
  const collaborators = new Set<ContentActorId>();
  const blogPosts = blogPostSiteState.aggregates;
  const postRevisionIds = blogPostSiteState.postRevisionIds;

  return {
    async initialize(initialRevision, initialOwnerActorId) {
      if (revisions.size === 0) {
        // As D1 does, write a post revision for each post of revision 0.
        const initialArtifacts = await Promise.all(
          initialRevision.definition.blog.posts.map((post) =>
            createBlogPostArtifactFingerprint({
              definition: initialRevision.definition,
              post,
              schemaVersion: initialRevision.definition.schemaVersion,
              rendererVersion: initialRevision.inputs.rendererVersion,
            }),
          ),
        );
        if (revisions.size !== 0) {
          return false;
        }
        const immutable = immutableRevision(initialRevision);
        revisions.set(immutable.revision, immutable);
        currentRevision = immutable.revision;
        ownerActorId = initialOwnerActorId;
        for (const artifact of initialArtifacts) {
          postRevisionIds.add(artifact.postRevisionId);
        }
        for (const post of initialRevision.definition.blog.posts) {
          if (blogPosts.has(post.id)) {
            continue;
          }
          blogPosts.set(post.id, {
            currentRevision: post.revision,
            liveRevision:
              post.targetVisibility === "public" ? post.revision : null,
            lastVerifiedRevision: post.revision,
            lastVerifiedVisibility: post.targetVisibility,
            version: post.revision,
          });
        }
        return true;
      }
      return false;
    },
    async requireAccess(actorId) {
      if (actorId !== ownerActorId && !collaborators.has(actorId)) {
        throw new ContentWorkspaceAccessError();
      }
    },
    async addCollaborator(actorId, collaboratorActorId) {
      if (actorId !== ownerActorId) {
        throw new ContentWorkspaceAccessError();
      }
      collaborators.add(collaboratorActorId);
    },
    async getCurrent() {
      return revisions.get(currentRevision)!;
    },
    async getRevision(revision) {
      return revisions.get(revision) ?? null;
    },
    async getRevisionWithBookmark(revisionNumber) {
      const revision = revisions.get(revisionNumber);
      return revision === undefined
        ? null
        : withContentRevisionBookmark(
            revision,
            `local:${revision.workspaceId}:${revision.revision}`,
          );
    },
    async findSectionOriginal({ atOrBelow, searchedRevisions, ...query }) {
      return (
        [...revisions.values()]
          .filter(
            ({ revision }) =>
              revision === 0 ||
              (revision <= atOrBelow && revision > atOrBelow - searchedRevisions),
          )
          .sort((left, right) => right.revision - left.revision)
          .find(
            (revision) =>
              sectionOriginalIn(revision.definition, query) !== undefined,
          ) ?? null
      );
    },
    async getBlogPostAggregate(postId) {
      return blogPosts.get(postId) ?? null;
    },
    async recordRejectedBlogTransition() {},
    async recordJoinedMcpAudit() {},
    async replay(idempotencyKey, requestHash) {
      const receipt = receipts.get(idempotencyKey);
      if (receipt === undefined) {
        return null;
      }
      assertContentRevisionIdempotency(receipt.requestHash, requestHash);
      return receipt.revision;
    },
    persist(command) {
      const operation = async () => {
        const receipt = receipts.get(command.idempotencyKey);
        if (receipt !== undefined) {
          assertContentRevisionIdempotency(
            receipt.requestHash,
            command.requestHash,
          );
          return { revision: receipt.revision, replayed: true };
        }
        assertContentRevisionBase(command.baseRevision, currentRevision);
        const previousPhotos = siteDefinitionReferencedMediaAssetIds(
          revisions.get(currentRevision)!.definition,
        );
        for (const assetId of siteDefinitionReferencedMediaAssetIds(command.revision.definition)) {
          if (previousPhotos.has(assetId)) continue;
          if (!(await isMediaAssetAvailable(assetId))) {
            throw new ContentRevisionValidationError({
              media: "A photo in this draft was deleted. Choose another photo before saving.",
            });
          }
        }
        if (
          command.mediaOccurrence !== undefined &&
          !(await isMediaOccurrenceCurrent(command.mediaOccurrence))
        ) {
          throw new ContentRevisionConflictError(currentRevision);
        }
        for (const transition of command.blogTransitions ?? []) {
          const aggregate = blogPosts.get(transition.postId);
          if (
            (transition.beforeState === null &&
              (transition.observedAggregate !== null ||
                aggregate !== undefined)) ||
            (transition.beforeState !== null &&
              (transition.observedAggregate === null ||
                aggregate === undefined ||
                aggregate.currentRevision !==
                  transition.observedAggregate.currentRevision ||
                aggregate.liveRevision !==
                  transition.observedAggregate.liveRevision ||
                aggregate.lastVerifiedRevision !==
                  transition.observedAggregate.lastVerifiedRevision ||
                aggregate.lastVerifiedVisibility !==
                  transition.observedAggregate.lastVerifiedVisibility ||
                aggregate.version !== transition.observedAggregate.version))
          ) {
            throw new ContentRevisionConflictError(currentRevision);
          }
        }
        // D1 refuses a render artifact whose post revision was never written
        // (`blog_post_render_artifacts.post_revision_id` is a foreign key, #389).
        const writtenPostRevisionIds = new Set(
          (command.blogTransitions ?? []).map(({ revisionId }) => revisionId),
        );
        for (const artifact of command.blogArtifacts) {
          if (
            !postRevisionIds.has(artifact.postRevisionId) &&
            !writtenPostRevisionIds.has(artifact.postRevisionId)
          ) {
            throw new Error("blog_post_render_artifact_revision_missing");
          }
        }
        const revision = immutableRevision(command.revision);
        const saved = deepFreeze(
          withContentRevisionBookmark(
            revision,
            `local:${revision.workspaceId}:${revision.revision}`,
          ),
        );
        revisions.set(revision.revision, revision);
        currentRevision = revision.revision;
        receipts.set(command.idempotencyKey, {
          requestHash: command.requestHash,
          revision: saved,
        });
        for (const transition of command.blogTransitions ?? []) {
          postRevisionIds.add(transition.revisionId);
          if (transition.beforeState === null) {
            blogPosts.set(transition.postId, {
              currentRevision: transition.afterState!.revision,
              liveRevision: null,
              lastVerifiedRevision: null,
              lastVerifiedVisibility: null,
              version: 1,
            });
          }
        }
        return { revision: saved, replayed: false };
      };
      return mediaContentCoordinator !== undefined
        ? mediaContentCoordinator.runExclusive(operation)
        : operation();
    },
  };
}

export function createContentRevisionApplication({
  siteDefinition,
  initialDefinition = siteDefinition,
  initialCreatedBy = publishedBaseContentActorId,
  store,
  workspaceId,
  actorId,
  rendererVersion,
  productionBase,
  pageComponents = foundationPageComponentRegistry,
  isDefinition = (value): value is SiteDefinition =>
    isSiteDefinitionWithPageComponents(value, pageComponents),
  now = () => new Date().toISOString(),
  authorizeLanguageSettings,
}: {
  siteDefinition: SiteDefinition;
  initialDefinition?: SiteDefinition;
  initialCreatedBy?: ContentActorId;
  store: ContentRevisionStore;
  workspaceId: ContentWorkspaceId;
  actorId: ContentActorId;
  rendererVersion: string;
  productionBase: string | ((publishedContentHash: string) => string);
  pageComponents?: PageComponentRegistry;
  isDefinition?: (value: unknown) => value is SiteDefinition;
  now?: () => string;
  /**
   * The Owner check for a language settings change (#376). The workspace
   * store admits any owner or collaborator of the draft, and an Editor can be
   * one, so the command asks the site's own check. It resolves for an Owner
   * and throws `AccessDeniedError` for anyone else. Without it, every change
   * is refused.
   */
  authorizeLanguageSettings?: () => Promise<unknown>;
}) {
  let initialization: Promise<boolean> | undefined;
  let productionBaseResolution: Promise<string> | undefined;
  const resolveProductionBase = () => {
    productionBaseResolution ??= (async () => {
      const publishedContentHash = await sha256CanonicalJson(siteDefinition);
      return typeof productionBase === "function"
        ? productionBase(publishedContentHash)
        : productionBase;
    })();
    return productionBaseResolution;
  };
  const initialize = (joinedAudit?: JoinedMcpMutationAudit) => {
    initialization ??= (async () => {
      const publishedContentHash =
        await sha256CanonicalJson(initialDefinition);
      const resolvedProductionBase = await resolveProductionBase();
      const initial = immutableRevision({
        workspaceId,
        revision: 0,
        definition: initialDefinition,
        inputs: {
          contentHash: publishedContentHash,
          schemaVersion: siteDefinition.schemaVersion,
          rendererVersion,
          productionBase: resolvedProductionBase,
        },
        createdAt: now(),
        createdBy: initialCreatedBy,
      });
      const created = await store.initialize(initial, actorId, joinedAudit);
      await store.requireAccess(actorId);
      return created;
    })();
    return initialization;
  };

  function assertMutationCommand(command: {
    actorId: ContentActorId;
    workspaceId: ContentWorkspaceId;
    idempotencyKey: string;
  }) {
    if (command.actorId !== actorId) {
      throw new ContentWorkspaceAccessError();
    }
    if (!isValidContentMutationIdempotencyKey(command.idempotencyKey)) {
      throw new ContentRevisionValidationError({
        idempotencyKey: "Use a 16–128 character idempotency key.",
      });
    }
    if (command.workspaceId !== workspaceId) {
      throw new ContentRevisionValidationError({
        workspaceId: "This workspace is not available.",
      });
    }
  }

  async function persistDefinitionMutationWithReplay(input: {
    command: {
      actorId: ContentActorId;
      schemaVersion: SiteDefinition["schemaVersion"];
      baseRevision: number;
      idempotencyKey: string;
      joinedAudit?: JoinedMcpMutationAudit;
    };
    requestIdentity: unknown;
    mutate(
      base: SiteDefinition,
      observedBlogAggregates: ReadonlyMap<
        BlogPostId,
        BlogPostAggregateState | null
      >,
    ): SiteDefinition | Promise<SiteDefinition>;
    blogTransitions?: ReadonlyArray<Readonly<{
      postId: BlogPostId;
      commandType: BlogPostTransitionAudit["commandType"];
    }>>;
  }) {
    await store.requireAccess(actorId);
    const currentProductionBase = await resolveProductionBase();
    const requestHash = await sha256CanonicalJson(input.requestIdentity);
    const replay = await store.replay(
      input.command.idempotencyKey,
      requestHash,
    );
    if (replay !== null) {
      if (
        !isContentRevisionRenderableBy(replay, {
          schemaVersion: siteDefinition.schemaVersion,
          rendererVersion,
          productionBase: currentProductionBase,
        })
      ) {
        throw new ContentRevisionStaleError(replay.revision);
      }
      if (input.command.joinedAudit !== undefined) {
        await store.recordJoinedMcpAudit(input.command.joinedAudit, {
          resultHash: replay.inputs.contentHash,
          workspaceId: replay.workspaceId,
          revision: replay.revision,
          contentHash: replay.inputs.contentHash,
        });
      }
      return { revision: replay, replayed: true as const };
    }
    if (input.command.schemaVersion !== siteDefinition.schemaVersion) {
      throw new ContentRevisionValidationError({
        schemaVersion:
          `Use Site Definition schema ${siteDefinition.schemaVersion}.`,
      });
    }
    const base = await store.getRevision(input.command.baseRevision);
    if (base === null) {
      const current = await store.getCurrent();
      throw new ContentRevisionConflictError(current.revision);
    }
    if (
      !isContentRevisionRenderableBy(base, {
        schemaVersion: siteDefinition.schemaVersion,
        rendererVersion,
        productionBase: currentProductionBase,
      })
    ) {
      throw new ContentRevisionStaleError();
    }
    const observedBlogAggregates = new Map<
      BlogPostId,
      BlogPostAggregateState | null
    >(
      await Promise.all(
        (input.blogTransitions ?? []).map(async ({ postId }) => [
          postId,
          await store.getBlogPostAggregate(postId),
        ] as const),
      ),
    );
    let definition: SiteDefinition;
    try {
      // A stored draft that uses a section id more than once takes no write
      // until it is repaired (ADR-0072, #445). A write could otherwise remove
      // a copy and other content with it, or take content from the wrong
      // copy. This and saveMediaOccurrence are the only two places that write
      // a revision; a scan test keeps it so. A draft with the wrong shape is
      // refused as stale first (#481).
      requireReadableStoredDraft(base.definition);
      requireUniqueSectionIds(base.definition);
      definition = await input.mutate(
        base.definition,
        observedBlogAggregates,
      );
    } catch (error) {
      if (error instanceof BlogPostSchemaError) {
        throw new ContentRevisionValidationError({
          blog: error.code,
        });
      }
      throw fieldPathConflictAsValidationError(error);
    }
    const nextRevision: ContentRevision = {
      workspaceId,
      revision: input.command.baseRevision + 1,
      definition,
      inputs: {
        contentHash: await sha256CanonicalJson(definition),
        schemaVersion: definition.schemaVersion,
        rendererVersion,
        productionBase: base.inputs.productionBase,
      },
      createdAt: now(),
      createdBy: input.command.actorId,
    };
    const blogTransitions =
      input.blogTransitions === undefined
        ? undefined
        : await Promise.all(
            input.blogTransitions.map(async (transition) => {
              const post = definition.blog.posts.find(
                ({ id }) => id === transition.postId,
              );
              if (post === undefined) {
                throw new ContentRevisionConfigurationError();
              }
              const artifact = await createBlogPostArtifactFingerprint({
                definition,
                post,
                schemaVersion: definition.schemaVersion,
                rendererVersion,
              });
              return {
                ...transition,
                revisionId: artifact.postRevisionId,
                artifact,
                observedAggregate:
                  observedBlogAggregates.get(transition.postId) ?? null,
                requestId: input.command.idempotencyKey,
                beforeState: blogPostAuditState(
                  base.definition,
                  transition.postId,
                ),
                afterState: blogPostAuditState(
                  definition,
                  transition.postId,
                ),
                occurredAt: nextRevision.createdAt,
              };
            }),
          );
    const blogArtifacts = await createBlogPostArtifactFingerprints({
      definition,
      inputs: {
        schemaVersion: definition.schemaVersion,
        rendererVersion,
      },
    });
    const persisted = await store.persist({
      baseRevision: input.command.baseRevision,
      idempotencyKey: input.command.idempotencyKey,
      requestHash,
      revision: nextRevision,
      blogArtifacts,
      ...(blogTransitions === undefined ? {} : { blogTransitions }),
      ...(input.command.joinedAudit === undefined
        ? {}
        : { joinedAudit: input.command.joinedAudit }),
    });
    return persisted;
  }

  async function persistDefinitionMutation(
    input: Parameters<typeof persistDefinitionMutationWithReplay>[0],
  ) {
    return (await persistDefinitionMutationWithReplay(input)).revision;
  }

  function blogPostAuditState(
    definition: SiteDefinition,
    postId: BlogPostId,
  ): BlogPostAuditState {
    const post = definition.blog.posts.find(({ id }) => id === postId);
    return post === undefined
      ? null
      : { revision: post.revision, targetVisibility: post.targetVisibility };
  }

  function blogAuditRequestId(value: string): string {
    return isValidContentMutationIdempotencyKey(value)
      ? value
      : `invalid:${crypto.randomUUID()}`;
  }

  async function executeBlogMutation<Result>(
    commandType: BlogPostTransitionAudit["commandType"],
    command: Pick<
      BlogPostMutationCommand,
      | "actorId"
      | "workspaceId"
      | "schemaVersion"
      | "baseRevision"
      | "idempotencyKey"
    >,
    postIds: ReadonlyArray<BlogPostId>,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    if (
      command.actorId !== actorId ||
      command.workspaceId !== workspaceId
    ) {
      throw new ContentWorkspaceAccessError();
    }
    await store.requireAccess(actorId);
    try {
      assertMutationCommand(command);
      return await operation();
    } catch (error) {
      let currentDefinition: SiteDefinition | null = null;
      try {
        currentDefinition = (await store.getCurrent()).definition;
      } catch {
        // Rejection audit remains valid when no workspace revision exists.
      }
      for (const postId of postIds) {
        const aggregate = await store.getBlogPostAggregate(postId);
        const snapshot =
          currentDefinition === null
            ? null
            : blogPostAuditState(currentDefinition, postId);
        const beforeState =
          snapshot === null || aggregate === null
            ? snapshot
            : {
                ...snapshot,
                aggregateRevision: aggregate.currentRevision,
                liveRevision: aggregate.liveRevision,
                aggregateVersion: aggregate.version,
              };
        await store.recordRejectedBlogTransition({
          workspaceId,
          actorId,
          postId,
          commandType,
          reasonCode:
            isContentRevisionValidationError(error) &&
            typeof error.fields.blog === "string"
              ? error.fields.blog
              : error instanceof Error && /^[a-z0-9_]+$/u.test(error.message)
                ? error.message
                : "blog_post_command_rejected",
          requestId: blogAuditRequestId(command.idempotencyKey),
          beforeState,
          afterState: beforeState,
          occurredAt: now(),
        });
      }
      throw error;
    }
  }

  /**
   * The definition with a new post's first translations written. They are
   * part of the post's first revision, so its revision stays as the create
   * set it.
   */
  function startedBlogPostDefinition(
    created: SiteDefinition,
    postId: BlogPostId,
    translations: TranslationSaveChanges,
  ): SiteDefinition {
    const before = created.blog.posts.find(({ id }) => id === postId)!;
    const translated = composedAndEditedDefinition(
      created,
      [],
      translations.edits,
      translations.cleared,
    );
    return {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((post) =>
          post.id === postId ? { ...post, revision: before.revision } : post,
        ),
      },
    };
  }

  /**
   * The definition with one post's translations written, and the post's
   * revision raised once, as any edit of the post raises it.
   */
  function translatedBlogPostDefinition(
    definition: SiteDefinition,
    siteId: SiteId,
    postId: BlogPostId,
    translations: TranslationSaveChanges,
  ): SiteDefinition {
    if (definition.site.id !== siteId) {
      throw new BlogPostSchemaError("cross_site_identifier");
    }
    if (!definition.blog.posts.some(({ id }) => id === postId)) {
      throw new BlogPostSchemaError("post_not_found");
    }
    requirePostTranslations(definition, definition, postId, translations);
    const translated = composedAndEditedDefinition(
      definition,
      [],
      translations.edits,
      translations.cleared,
    );
    // A field edit and a clear of a stored translation raise the post's
    // revision already. A write that changes neither does not, so it is
    // raised here, once.
    const before = definition.blog.posts.find(({ id }) => id === postId)!;
    return {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((post) =>
          post.id === postId && post.revision === before.revision
            ? { ...post, revision: post.revision + 1 }
            : post,
        ),
      },
    };
  }

  /**
   * The definition with one post rewritten in the default language, and then
   * its translations written, as one edit of the post (#398). The post's
   * revision goes up once.
   */
  function editedBlogPostDefinition(
    definition: SiteDefinition,
    siteId: SiteId,
    postId: BlogPostId,
    post: Omit<BlogPost, "id" | "revision" | "collectionState" | "targetVisibility">,
    translations: TranslationSaveChanges | undefined,
  ): SiteDefinition {
    const edited = editBlogPostDefinition(
      definition,
      siteId,
      postId,
      post,
      isDefinition,
    );
    if (
      translations === undefined ||
      (translations.edits.length === 0 && translations.cleared.length === 0)
    ) {
      return edited;
    }
    requirePostTranslations(definition, edited, postId, translations);
    const translated = composedAndEditedDefinition(
      edited,
      [],
      translations.edits,
      translations.cleared,
    );
    const revision = edited.blog.posts.find(({ id }) => id === postId)!.revision;
    return {
      ...translated,
      blog: {
        ...translated.blog,
        posts: translated.blog.posts.map((candidate) =>
          candidate.id === postId ? { ...candidate, revision } : candidate,
        ),
      },
    };
  }

  /**
   * Refuse a translation write of a post that touches anything but that
   * post's translations: a default-language edit, a language that is not one
   * of the site's other languages, or a text of another post, a page or the
   * site. The edit and the create of a post both run it. So a save of one post never changes another one, for
   * example by clearing its main image description (#398).
   *
   * A clear names a translation of the stored draft (`stored`). A write
   * names a field of the draft after the post is written (`written`), so it
   * may name the description of a main image the same save adds.
   */
  function requirePostTranslations(
    stored: SiteDefinition,
    written: SiteDefinition,
    postId: BlogPostId,
    translations: TranslationSaveChanges,
  ): void {
    const ofPost = (definition: SiteDefinition) =>
      new Set(
        listTranslatableSiteFields(definition)
          .filter(({ owner }) => owner.kind === "post" && owner.postId === postId)
          .map(({ path }) => path),
      );
    const storedPaths = ofPost(stored);
    const writtenPaths = ofPost(written);
    const { languages } = stored.site;
    const errors: Record<string, string> = {};
    for (const edit of translations.edits) {
      if (
        !writtenPaths.has(edit.path) ||
        edit.language === undefined ||
        !isTranslationLanguage(languages, edit.language)
      ) {
        errors[edit.path] = "This save can only write translations of this post.";
      }
    }
    for (const { language, path } of translations.cleared) {
      if (!storedPaths.has(path) || !isTranslationLanguage(languages, language)) {
        errors[path] = "This save can only clear translations of this post.";
      }
    }
    if (Object.keys(errors).length > 0) {
      throw new ContentRevisionValidationError(errors);
    }
  }

  /**
   * One base definition with every submitted page composition written onto its
   * own page, and then every field edit applied.
   *
   * This is the one write path for a structure change. The dashboard reaches
   * it through `save`, and `restructurePage` reaches it directly, so both are
   * refused by `applyPageComposition` and `applySiteDefinitionEdits` for the
   * same reasons and in the same words.
   *
   * Each composition names its page through its slot id, so a save that
   * carries two pages writes each one onto its own page and cannot move a
   * section from one page to another.
   */
  function composedAndEditedDefinition(
    baseDefinition: SiteDefinition,
    compositions: ReadonlyArray<PageComposition>,
    edits: ReadonlyArray<SiteDefinitionEdit>,
    clearedTranslations: ReadonlyArray<TranslationClear> = [],
    originals: ReadonlyMap<string, PageSection> = new Map(),
  ): SiteDefinition {
    let composedDefinition = baseDefinition;
    for (const composition of compositions) {
      const page = findPageByCompositionSlotId(
        composedDefinition,
        composition.slotId,
      );
      if (page === undefined) {
        // Either this site has no such page, or two pages claim the slot and
        // there is no single right answer. Both are refused, because writing
        // the sections onto a guessed page would change a page the owner never
        // edited.
        throw new ContentRevisionValidationError({
          [composition.slotId]:
            "This site has no one page for these sections.",
        });
      }
      const composed = applyPageComposition(
        composedDefinition,
        page,
        compositionWithStoredSectionStyles(page, composition, edits),
        pageComponents,
        { originals },
      );
      if (!composed.ok) {
        throw new ContentRevisionValidationError(composed.errors);
      }
      composedDefinition = composed.definition;
    }
    // The layout is shared by every language, so a section or a list item a
    // composition removed takes its translations with it (ADR-0056).
    if (compositions.length > 0) {
      composedDefinition = pruneTranslations(composedDefinition, pageComponents);
    }
    const { languages } = composedDefinition.site;
    const clearedPosts = new Map(
      postsWithClearedTranslations(composedDefinition, clearedTranslations).map(
        (post) => [post.id, post.revision],
      ),
    );
    for (const { language, path } of clearedTranslations) {
      if (!isTranslationLanguage(languages, language)) {
        throw new ContentRevisionValidationError({
          [path]: `This site has no other language ${language}.`,
        });
      }
      composedDefinition = clearTranslation(composedDefinition, language, path);
    }
    // The registry gives the text of an installation-registered section its
    // field paths, so an edit can name that text by path (ADR-0052 section 2).
    const edited = applySiteDefinitionEdits(
      composedDefinition,
      edits,
      isDefinition,
      pageComponents,
    );
    if (!edited.ok) {
      throw new ContentRevisionValidationError(edited.errors);
    }
    if (clearedPosts.size === 0) return edited.definition;
    // A clear changes its post as a field edit does, so it raises the
    // post's revision too (#389). A field edit in the same save raised it
    // already, so each post goes up once per save.
    return {
      ...edited.definition,
      blog: {
        ...edited.definition.blog,
        posts: edited.definition.blog.posts.map((post) =>
          clearedPosts.get(post.id) === post.revision
            ? { ...post, revision: post.revision + 1 }
            : post,
        ),
      },
    };
  }

  /**
   * The stored original of each section that a composition brings to a page
   * that does not hold it (ADR-0075): the section as the newest revision at
   * or below the base holds it, on the same page, with the same kind. It
   * reads one revision for each such section.
   */
  async function storedSectionOriginals(
    base: SiteDefinition,
    baseRevision: number,
    compositions: ReadonlyArray<PageComposition>,
  ): Promise<ReadonlyMap<string, PageSection>> {
    const originals = new Map<string, PageSection>();
    for (const composition of compositions) {
      const page = findPageByCompositionSlotId(base, composition.slotId);
      if (page === undefined) continue;
      for (const query of sectionOriginalQueries(page, composition)) {
        const found = await store.findSectionOriginal({
          ...query,
          atOrBelow: baseRevision,
          searchedRevisions: sectionOriginalSearchLength,
        });
        if (found === null) continue;
        try {
          requireReadableStoredDraft(found.definition);
        } catch (error) {
          // A revision in a shape this code cannot read gives no original.
          if (error instanceof ContentRevisionStaleError) continue;
          throw error;
        }
        const original = sectionOriginalIn(found.definition, query);
        if (original !== undefined) originals.set(query.sectionId, original);
      }
    }
    return originals;
  }

  async function saveDefinitionMutation(command: SaveContentRevisionCommand) {
    try {
      return await saveDefinitionMutationUnmapped(command);
    } catch (error) {
      throw fieldPathConflictAsValidationError(error);
    }
  }

  async function saveDefinitionMutationUnmapped(
    command: SaveContentRevisionCommand,
  ) {
    if (command.actorId !== actorId) {
      throw new ContentWorkspaceAccessError();
    }
    if (command.workspaceId !== workspaceId) {
      throw new ContentRevisionValidationError({
        workspaceId: "This workspace is not available.",
      });
    }
    await store.requireAccess(actorId);
    const requestedBase = await store.getRevision(command.baseRevision);
    const fieldDefinition =
      requestedBase?.definition ?? (await store.getCurrent()).definition;
    // The reads below find the posts the edits change, and they assume the
    // current shape. A draft with the wrong shape is refused first (#481).
    requireReadableStoredDraft(fieldDefinition);
    // A clear of a post's stored translation is an edit of that post, as a
    // field edit is, so the save runs as an edit of each such post (#389).
    const blogPostIds = [
      ...new Set([
        ...blogPostIdsOfEdits(fieldDefinition, command.edits),
        ...postsWithClearedTranslations(
          fieldDefinition,
          command.clearedTranslations ?? [],
        ).map(({ id }) => id),
      ]),
    ];
    const operation = () =>
      persistDefinitionMutationWithReplay({
        command,
        requestIdentity: {
          actorId: command.actorId,
          workspaceId: command.workspaceId,
          schemaVersion: command.schemaVersion,
          baseRevision: command.baseRevision,
          edits: command.edits,
          ...(command.compositions === undefined ||
          command.compositions.length === 0
            ? {}
            : { compositions: command.compositions }),
          ...(command.clearedTranslations === undefined ||
          command.clearedTranslations.length === 0
            ? {}
            : { clearedTranslations: command.clearedTranslations }),
        },
        mutate: async (baseDefinition) =>
          composedAndEditedDefinition(
            baseDefinition,
            command.compositions ?? [],
            command.edits,
            command.clearedTranslations,
            await storedSectionOriginals(
              baseDefinition,
              command.baseRevision,
              command.compositions ?? [],
            ),
          ),
        ...(blogPostIds.length === 0
          ? {}
          : {
              blogTransitions: blogPostIds.map((postId) => ({
                commandType: "blog.post.edit" as const,
                postId,
              })),
            }),
      });
    if (blogPostIds.length === 0) {
      assertMutationCommand(command);
      return operation();
    }
    return executeBlogMutation(
      "blog.post.edit",
      command,
      blogPostIds,
      operation,
    );
  }

  /**
   * The page id this create or duplicate mints. `mintedContentPageId` holds
   * the rule and the reasons for it; this only names the two things it reads.
   */
  async function mintPageId(command: PageMutationCommand): Promise<string> {
    return mintedContentPageId({
      workspaceId: command.workspaceId,
      idempotencyKey: command.idempotencyKey,
    });
  }

  /** Run one page operation as a new revision of the draft. */
  async function runPageMutation(
    command: PageMutationCommand,
    pageId: string,
    requestIdentity: unknown,
    mutate: (base: SiteDefinition) => SiteDefinition,
  ): Promise<PageMutationResult> {
    const persisted = await persistDefinitionMutationWithReplay({
      command,
      requestIdentity,
      mutate(base) {
        try {
          return mutate(base);
        } catch (error) {
          if (error instanceof PageLifecycleError) {
            throw new ContentPageOperationError(error);
          }
          throw error;
        }
      },
    });
    return Object.freeze({
      revision: persisted.revision,
      pageId,
      replayed: persisted.replayed,
    });
  }

  /**
   * What identifies one page operation, apart from what it is being asked to
   * do: the operation's own name, who is asking, which draft, which schema and
   * which revision they read. The idempotency key is left out because it is
   * the receipt this is stored under, not part of what was asked.
   */
  function pageRequestIdentity(
    operation: string,
    command: PageMutationCommand,
  ) {
    return {
      operation,
      actorId: command.actorId,
      workspaceId: command.workspaceId,
      schemaVersion: command.schemaVersion,
      baseRevision: command.baseRevision,
    };
  }

  /**
   * Rename one page by editing its two fields.
   *
   * A page's name and its web address are editable fields, so a rename is the
   * same write the editor makes when the owner retypes either one. That is why
   * there is no second set of rules here: `applySiteDefinitionEdits` runs the
   * field's own refusals, and the owner reads the same sentence on both
   * surfaces. See ADR-0033.
   */
  function renamePageDefinition(
    base: SiteDefinition,
    command: RenamePageCommand,
  ): SiteDefinition {
    if (findPageById(base, command.pageId) === undefined) {
      throw new PageLifecycleError("page_not_found", {
        pageId: "That page is not in this draft any more.",
      });
    }
    const titlePath = `${command.pageId}.title`;
    const slugPath = `${command.pageId}.slug`;
    const edited = applySiteDefinitionEdits(
      base,
      [
        { path: titlePath, value: command.title },
        { path: slugPath, value: command.slug },
      ],
      isDefinition,
    );
    if (edited.ok) {
      return command.languages === undefined
        ? edited.definition
        : setPageLanguages(edited.definition, command.pageId, command.languages);
    }
    // Report each refusal against the name the caller used for it, so a
    // dashboard dialog and an MCP tool can both show it beside the right box.
    const fields = Object.create(null) as Record<string, string>;
    for (const [path, message] of Object.entries(edited.errors)) {
      fields[
        path === titlePath ? "title" : path === slugPath ? "slug" : path
      ] = message;
    }
    throw new ContentRevisionValidationError(fields);
  }

  /**
   * Every check that can refuse a photo save and can run before the photo
   * store is written. A photo change runs it before its photo store write,
   * and saveMediaOccurrence runs the same function, so the two cannot come
   * to disagree. The checks that need the photo store's own write (the base
   * is still current, the photo head is at the new revision) stay in the
   * store's persist (#446).
   */
  async function checkMediaOccurrenceSave(
    command: CheckContentMediaOccurrenceCommand,
  ): Promise<ContentRevision> {
    if (command.actorId !== actorId) {
      throw new ContentWorkspaceAccessError();
    }
    if (command.workspaceId !== workspaceId) {
      throw new ContentRevisionValidationError({
        workspaceId: "This workspace is not available.",
      });
    }
    await store.requireAccess(actorId);
    if (command.schemaVersion !== siteDefinition.schemaVersion) {
      throw new ContentRevisionValidationError({
        schemaVersion:
          `Use Site Definition schema ${siteDefinition.schemaVersion}.`,
      });
    }
    const base = await store.getRevision(command.baseRevision);
    if (base === null) {
      const current = await store.getCurrent();
      throw new ContentRevisionConflictError(current.revision);
    }
    if (
      !isContentRevisionRenderableBy(base, {
        schemaVersion: siteDefinition.schemaVersion,
        rendererVersion,
        productionBase: await resolveProductionBase(),
      })
    ) {
      throw new ContentRevisionStaleError();
    }
    // The same refusals as persistDefinitionMutationWithReplay gives
    // (ADR-0072, #445, #481).
    try {
      requireReadableStoredDraft(base.definition);
      requireUniqueSectionIds(base.definition);
    } catch (error) {
      throw fieldPathConflictAsValidationError(error);
    }
    // The occurrence id names the page the photo goes on. A draft that
    // holds no such page cannot take the photo, so it is refused here
    // rather than written onto some other page. See ADR-0026.
    if (
      findPageByMediaOccurrenceId(base.definition, command.occurrenceId) ===
        undefined
    ) {
      throw new ContentRevisionValidationError({
        occurrenceId: "This draft has no page for that photo slot.",
      });
    }
    return base;
  }

  return Object.freeze({
    workspaceId,
    rendererVersion,
    queries: Object.freeze({
      /**
       * Refuses a photo save that would be refused, with the same error,
       * and writes nothing. Run it before the photo store write (#446).
       */
      async checkMediaOccurrenceSave(
        command: CheckContentMediaOccurrenceCommand,
      ): Promise<void> {
        await checkMediaOccurrenceSave(command);
      },
      async getCurrent() {
        await store.requireAccess(actorId);
        return store.getCurrent();
      },
      async getRevision(revision: number, bookmark?: string) {
        await store.requireAccess(actorId);
        return store.getRevision(revision, bookmark);
      },
      async getRevisionWithBookmark(revision: number) {
        await store.requireAccess(actorId);
        return store.getRevisionWithBookmark(revision);
      },
      async isRevisionCurrent(revision: ContentRevision) {
        await store.requireAccess(actorId);
        return isContentRevisionRenderableBy(revision, {
          schemaVersion: siteDefinition.schemaVersion,
          rendererVersion,
          productionBase: await resolveProductionBase(),
        });
      },
    }),
    commands: Object.freeze({
      async recordRejectedBlogPostCommand(command: {
        actorId: ContentActorId;
        postId: BlogPostId | null;
        commandType: BlogPostTransitionAudit["commandType"];
        reasonCode: string;
        requestId: string;
      }) {
        if (command.actorId !== actorId) {
          throw new ContentWorkspaceAccessError();
        }
        await store.requireAccess(actorId);
        await store.recordRejectedBlogTransition({
          workspaceId,
          actorId,
          postId: command.postId,
          commandType: command.commandType,
          reasonCode: command.reasonCode,
          requestId: blogAuditRequestId(command.requestId),
          beforeState: null,
          afterState: null,
          occurredAt: now(),
        });
      },
      async create(command: CreateContentWorkspaceCommand) {
        if (command.actorId !== actorId) {
          throw new ContentWorkspaceAccessError();
        }
        if (
          !isValidContentMutationIdempotencyKey(command.idempotencyKey)
        ) {
          throw new ContentRevisionValidationError({
            idempotencyKey: "Use a 16–128 character idempotency key.",
          });
        }
        if (command.workspaceId !== workspaceId) {
          throw new ContentRevisionValidationError({
            workspaceId: "This workspace is not available.",
          });
        }
        await initialize(command.joinedAudit);
        return store.getCurrent();
      },
      async createWithReplay(command: CreateContentWorkspaceCommand) {
        if (command.actorId !== actorId) {
          throw new ContentWorkspaceAccessError();
        }
        if (
          !isValidContentMutationIdempotencyKey(command.idempotencyKey)
        ) {
          throw new ContentRevisionValidationError({
            idempotencyKey: "Use a 16–128 character idempotency key.",
          });
        }
        if (command.workspaceId !== workspaceId) {
          throw new ContentRevisionValidationError({
            workspaceId: "This workspace is not available.",
          });
        }
        const alreadyInitialized = initialization !== undefined;
        const created = await initialize(command.joinedAudit);
        const initial = await store.getRevisionWithBookmark(0);
        if (initial === null) {
          throw new ContentRevisionConfigurationError();
        }
        if (
          alreadyInitialized &&
          command.joinedAudit !== undefined
        ) {
          await store.recordJoinedMcpAudit(command.joinedAudit, {
            resultHash: initial.inputs.contentHash,
            workspaceId: initial.workspaceId,
            revision: initial.revision,
            contentHash: initial.inputs.contentHash,
          });
        }
        return { revision: initial, replayed: alreadyInitialized || !created };
      },
      async save(command: SaveContentRevisionCommand) {
        return (await saveDefinitionMutation(command)).revision;
      },
      async saveWithReplay(command: SaveContentRevisionCommand) {
        return saveDefinitionMutation(command);
      },
      async createPage(command: CreatePageCommand): Promise<PageMutationResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        const pageId = await mintPageId(command);
        return runPageMutation(
          command,
          pageId,
          {
            ...pageRequestIdentity("create_page", command),
            title: command.title,
            slug: command.slug,
            startingLayout: command.startingLayout,
            ...(command.languages === undefined
              ? {}
              : { languages: command.languages }),
          },
          (base) =>
            addPageToDefinition(
              base,
              {
                pageId,
                title: command.title,
                slug: command.slug,
                startingLayout: command.startingLayout,
                ...(command.languages === undefined
                  ? {}
                  : { languages: command.languages }),
              },
              isDefinition,
              pageComponents,
            ),
        );
      },
      async renamePage(command: RenamePageCommand): Promise<PageMutationResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        return runPageMutation(
          command,
          command.pageId,
          {
            ...pageRequestIdentity("rename_page", command),
            pageId: command.pageId,
            title: command.title,
            slug: command.slug,
            ...(command.languages === undefined
              ? {}
              : { languages: command.languages }),
          },
          (base) => renamePageDefinition(base, command),
        );
      },
      async duplicatePage(
        command: DuplicatePageCommand,
      ): Promise<PageMutationResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        const pageId = await mintPageId(command);
        return runPageMutation(
          command,
          pageId,
          {
            ...pageRequestIdentity("duplicate_page", command),
            pageId: command.pageId,
            title: command.title,
            slug: command.slug,
            ...(command.languages === undefined
              ? {}
              : { languages: command.languages }),
          },
          (base) =>
            duplicatePageInDefinition(
              base,
              {
                sourcePageId: command.pageId,
                pageId,
                title: command.title,
                slug: command.slug,
                ...(command.languages === undefined
                  ? {}
                  : { languages: command.languages }),
              },
              isDefinition,
              pageComponents,
            ),
        );
      },
      /**
       * Change the language settings of the draft (#376). The change is a
       * new draft revision, so it reaches the live site only when the owner
       * approves and publishes the draft (ADR-0004).
       */
      async changeLanguageSettings(
        command: ChangeLanguageSettingsCommand,
      ): Promise<LanguageSettingsResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        if (authorizeLanguageSettings === undefined) {
          throw new AccessDeniedError("capability_not_authorized");
        }
        await authorizeLanguageSettings();
        const persisted = await persistDefinitionMutationWithReplay({
          command,
          requestIdentity: {
            ...pageRequestIdentity("change_language_settings", command),
            change: command.change,
          },
          mutate(base) {
            try {
              return changeSiteLanguages(
                base,
                command.change,
                isDefinition,
                pageComponents,
              );
            } catch (error) {
              if (error instanceof LanguageSettingsError) {
                throw new ContentLanguageSettingsError(error);
              }
              throw error;
            }
          },
        });
        return Object.freeze({
          revision: persisted.revision,
          replayed: persisted.replayed,
        });
      },
      async deletePage(command: DeletePageCommand): Promise<PageMutationResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        return runPageMutation(
          command,
          command.pageId,
          {
            ...pageRequestIdentity("delete_page", command),
            pageId: command.pageId,
          },
          (base) => removePageFromDefinition(base, command.pageId, isDefinition),
        );
      },
      async restructurePage(
        command: RestructurePageCommand,
      ): Promise<PageMutationResult> {
        await store.requireAccess(actorId);
        assertMutationCommand(command);
        return runPageMutation(
          command,
          command.pageId,
          {
            ...pageRequestIdentity("restructure_page", command),
            pageId: command.pageId,
            operations: command.operations,
          },
          (base) => {
            const page = findPageById(base, command.pageId);
            if (page === undefined) {
              throw new PageLifecycleError("page_not_found", {
                pageId: "That page is not in this draft any more.",
              });
            }
            const plan = planPageSectionRestructure(
              base,
              page,
              command.operations,
              pageComponents,
            );
            return composedAndEditedDefinition(
              base,
              [{ slotId: pageCompositionSlotId(page), components: plan.sections }],
              Object.entries(plan.variantChanges).map(
                ([sectionId, variant]) => ({
                  path: pageFieldPath(page, sectionVariantFieldPath(sectionId)),
                  value: variant,
                }),
              ),
            );
          },
        );
      },
      async createBlogPost(
        command: CreateBlogPostCommand,
      ): Promise<BlogPostMutationResult> {
        return executeBlogMutation(
          "blog.post.create",
          command,
          [command.post.id],
          async () => {
            const persisted = await persistDefinitionMutationWithReplay({
              command,
              requestIdentity: { operation: "create_blog_post", ...command },
              mutate: (definition) => {
                const created = createBlogPostDefinition(
                  definition,
                  command.siteId,
                  command.post,
                  isDefinition,
                );
                if (command.translations === undefined) return created;
                // The same check as an edit, for the new post (#398). The
                // new post has no stored translations, so a create clears
                // nothing.
                requirePostTranslations(
                  definition,
                  created,
                  command.post.id,
                  command.translations,
                );
                return startedBlogPostDefinition(
                  created,
                  command.post.id,
                  command.translations,
                );
              },
              blogTransitions: [
                {
                  commandType: "blog.post.create",
                  postId: command.post.id,
                },
              ],
            });
            return {
              ...persisted.revision,
              postId: command.post.id,
              replayed: persisted.replayed,
            };
          },
        );
      },
      async editBlogPost(
        command: EditBlogPostCommand,
      ): Promise<BlogPostMutationResult> {
        return executeBlogMutation(
          "blog.post.edit",
          command,
          [command.postId],
          async () => {
            const persisted = await persistDefinitionMutationWithReplay({
              command,
              requestIdentity: { operation: "edit_blog_post", ...command },
              mutate: (definition) =>
                "post" in command
                  ? editedBlogPostDefinition(
                      definition,
                      command.siteId,
                      command.postId,
                      command.post,
                      command.translations,
                    )
                  : translatedBlogPostDefinition(
                      definition,
                      command.siteId,
                      command.postId,
                      command.translations,
                    ),
              blogTransitions: [
                {
                  commandType: "blog.post.edit",
                  postId: command.postId,
                },
              ],
            });
            return {
              ...persisted.revision,
              postId: command.postId,
              replayed: persisted.replayed,
            };
          },
        );
      },
      async unpublishBlogPost(command: UnpublishBlogPostCommand) {
        return executeBlogMutation(
          "blog.post.unpublish",
          command,
          [command.postId],
          () =>
            persistDefinitionMutation({
              command,
              requestIdentity: {
                operation: "unpublish_blog_post",
                ...command,
              },
              mutate: async (definition, observedBlogAggregates) => {
                const aggregate =
                  observedBlogAggregates.get(command.postId) ?? null;
                if (
                  aggregate?.liveRevision === null ||
                  aggregate === null
                ) {
                  throw new BlogPostSchemaError("post_not_live");
                }
                return unpublishBlogPostDefinition(
                  definition,
                  command.siteId,
                  command.postId,
                  isDefinition,
                );
              },
              blogTransitions: [
                {
                  commandType: "blog.post.unpublish",
                  postId: command.postId,
                },
              ],
            }),
        );
      },
      async republishBlogPost(command: RepublishBlogPostCommand) {
        return executeBlogMutation(
          "blog.post.republish",
          command,
          [command.postId],
          () =>
            persistDefinitionMutation({
              command,
              requestIdentity: {
                operation: "republish_blog_post",
                ...command,
              },
              mutate: async (definition, observedBlogAggregates) => {
                const aggregate =
                  observedBlogAggregates.get(command.postId) ?? null;
                if (
                  aggregate === null ||
                  aggregate.liveRevision !== null ||
                  (
                    aggregate.lastVerifiedVisibility !== "unpublished" &&
                    aggregate.lastVerifiedVisibility !== "absent"
                  )
                ) {
                  throw new ContentRevisionValidationError({
                    blog: "post_not_unpublished",
                  });
                }
                return republishBlogPostDefinition(
                  definition,
                  command.siteId,
                  command.postId,
                  isDefinition,
                );
              },
              blogTransitions: [
                {
                  commandType: "blog.post.republish",
                  postId: command.postId,
                },
              ],
            }),
        );
      },
      async saveMediaOccurrence(command: SaveContentMediaOccurrenceCommand) {
        if (command.actorId !== actorId) {
          throw new ContentWorkspaceAccessError();
        }
        if (!/^[A-Za-z0-9._:-]{16,128}$/.test(command.idempotencyKey)) {
          throw new ContentRevisionValidationError({
            idempotencyKey: "Use a 16–128 character idempotency key.",
          });
        }
        if (command.workspaceId !== workspaceId) {
          throw new ContentRevisionValidationError({
            workspaceId: "This workspace is not available.",
          });
        }
        await store.requireAccess(actorId);
        const currentProductionBase = await resolveProductionBase();
        // The MCP audit of this call is not part of the request: it differs
        // on every call, as for every other save.
        const { joinedAudit, ...requestIdentity } = command;
        const requestHash = await sha256CanonicalJson(requestIdentity);
        const replay = await store.replay(
          command.idempotencyKey,
          requestHash,
        );
        if (replay !== null) {
          if (
            !isContentRevisionRenderableBy(replay, {
              schemaVersion: siteDefinition.schemaVersion,
              rendererVersion,
              productionBase: currentProductionBase,
            })
          ) {
            throw new ContentRevisionStaleError(replay.revision);
          }
          if (joinedAudit !== undefined) {
            await store.recordJoinedMcpAudit(joinedAudit, {
              resultHash: replay.inputs.contentHash,
              workspaceId: replay.workspaceId,
              revision: replay.revision,
              contentHash: replay.inputs.contentHash,
            });
          }
          return replay;
        }
        const base = await checkMediaOccurrenceSave({
          actorId: command.actorId,
          workspaceId: command.workspaceId,
          schemaVersion: command.schemaVersion,
          baseRevision: command.baseRevision,
          occurrenceId: command.occurrence.occurrenceId,
        });
        let definition;
        try {
          definition = bindSiteMediaOccurrence(
            base.definition,
            command.occurrence,
          );
        } catch (error) {
          if (!(error instanceof SiteMediaOccurrencePageError)) throw error;
          throw new ContentRevisionValidationError({
            occurrenceId: "This draft has no page for that photo slot.",
          });
        }
        const nextRevision: ContentRevision = {
          workspaceId,
          revision: command.baseRevision + 1,
          definition,
          inputs: {
            contentHash: await sha256CanonicalJson(definition),
            schemaVersion: definition.schemaVersion,
            rendererVersion,
            productionBase: base.inputs.productionBase,
          },
          createdAt: now(),
          createdBy: command.actorId,
        };
        const blogArtifacts = await createBlogPostArtifactFingerprints({
          definition,
          inputs: {
            schemaVersion: definition.schemaVersion,
            rendererVersion,
          },
        });
        return (
          await store.persist({
          baseRevision: command.baseRevision,
          idempotencyKey: command.idempotencyKey,
          requestHash,
          revision: nextRevision,
          blogArtifacts,
          mediaOccurrence: {
            occurrenceId: command.occurrence.occurrenceId,
            revision: command.occurrence.revision,
            assetId: command.occurrence.asset.assetId,
            crop: command.occurrence.crop,
          },
          // The MCP receipt and audit row are written in the same write as
          // the revision, as for every other joined MCP tool (#446).
          ...(joinedAudit === undefined ? {} : { joinedAudit }),
          })
        ).revision;
      },
      async addCollaborator(collaboratorActorId: ContentActorId) {
        await store.requireAccess(actorId);
        await store.addCollaborator(actorId, collaboratorActorId);
      },
    }),
  });
}

export type ContentRevisionApplication = ReturnType<
  typeof createContentRevisionApplication
>;
