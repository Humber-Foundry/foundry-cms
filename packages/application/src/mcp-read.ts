import {
  designContract,
  findPageById,
  foundationPageComponentRegistry,
  languageView,
  resolvePageSeo,
  sectionTypeTextFields,
  siteDefinitionSchema,
  translationCounts,
  type PageComponentRegistry,
  type SiteDefinition,
  type SiteId,
} from "@humber-foundry/site-definition";

import type { SiteApplication } from "./index";
import {
  isContentRevisionConflictError,
  isContentRevisionIdempotencyError,
  ContentRevisionStaleError,
  isContentRevisionValidationError,
  isContentWorkspaceAccessError,
} from "./content-revisions";
import { sha256CanonicalJson } from "./deterministic-hash";

export const mcpContractVersion = "foundry.mcp.v1" as const;
export const mcpInitialScope = "site.read" as const;
export const mcpContentDraftScope = "content.draft" as const;
export const mcpDesignDraftScope = "design.draft" as const;
export const mcpPublicationScheduleScope = "publication.schedule" as const;
export const mcpPublicationPublishScope = "publication.publish" as const;
export const mcpCampaignDraftScope = "campaign.draft" as const;
export const mcpCampaignTestScope = "campaign.test" as const;
export const mcpAnalyticsReadScope = "analytics.read" as const;
export const mcpSupportedScopes = Object.freeze([
  mcpInitialScope,
  mcpContentDraftScope,
  mcpDesignDraftScope,
  mcpPublicationScheduleScope,
  mcpPublicationPublishScope,
  mcpCampaignDraftScope,
  mcpCampaignTestScope,
  mcpAnalyticsReadScope,
] as const);
/**
 * A client that may start an authorization. `environment` clients come from the
 * operator's allowlist. `dynamic` clients registered themselves under RFC 7591.
 * Neither kind holds any permission; only an Owner's consent grants one.
 */
export type McpRegisteredClient = Readonly<{
  clientId: string;
  name: string;
  redirectUris: ReadonlyArray<string>;
  source: "environment" | "dynamic";
}>;

export const mcpProtocolVersion = "2025-11-25" as const;

/**
 * Protocol revisions this server answers, oldest first. The last entry is the
 * preferred revision the server reports when a client asks for a revision it
 * does not know. Current clients still negotiate the two earlier revisions, so
 * refusing them stops a real connection.
 */
export const mcpSupportedProtocolVersions = Object.freeze([
  "2025-03-26",
  "2025-06-18",
  mcpProtocolVersion,
] as const);

/**
 * The revision to assume when a client sends no `MCP-Protocol-Version` header
 * after initialization. The specification fixes this default at `2025-03-26`.
 */
export const mcpAssumedProtocolVersion = "2025-03-26" as const;

export function isSupportedMcpProtocolVersion(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (mcpSupportedProtocolVersions as ReadonlyArray<string>).includes(value)
  );
}

export type McpConnectionStatus = "active" | "revoked";

export type McpConnectionPrincipal = Readonly<{
  connectionId: string;
  actorId: string;
  clientId: string;
  siteId: SiteId;
  scopes: ReadonlyArray<string>;
}>;

export type McpConnectionGrant = McpConnectionPrincipal &
  Readonly<{
    status: McpConnectionStatus;
  }>;

export type McpConnectionSummary = McpConnectionGrant &
  Readonly<{
    createdAt: string;
    revokedAt: string | null;
    lastUsedAt: string | null;
  }>;

export type McpReadAuditEvent = Readonly<{
  invocationId: string;
  connectionId: string;
  actorId: string;
  siteId: SiteId;
  operation: string;
  inputHash: string;
  protocolVersion: typeof mcpProtocolVersion;
  scopesEvaluated: ReadonlyArray<string>;
  outcome: "allowed" | "denied";
  reason: McpAuditReason | null;
  occurredAt: string;
  contractVersion: typeof mcpContractVersion;
}>;

export type McpLinkedPublicationAudit = McpReadAuditEvent &
  Readonly<{
    idempotencyKey: string;
    workspaceId: string;
    revision: number;
    approvalId: string | null;
    /**
     * Derives the audit `result_hash` from the outcome the store is about to
     * commit. The caller owns the tool result envelope, so a store never has
     * to reproduce its shape; passing a precomputed hash is not possible
     * because the operation identity is only known once the claim is built.
     */
    deriveResultHash(
      outcome: Readonly<{ operationId: string; state: string }>,
    ): Promise<string>;
  }>;

export type McpConnectionStore = Readonly<{
  findCurrentConnection(input: {
    connectionId: string;
    siteId: SiteId;
  }): Promise<McpConnectionGrant | null>;
  recordInvocation(event: McpReadAuditEvent): Promise<void>;
}>;

export type McpCursorBinding = Readonly<{
  siteId: SiteId;
  actorId: string;
  query: string;
  offset: number;
}>;

export type McpCursorCodec = Readonly<{
  encode(binding: McpCursorBinding): Promise<string>;
  decode(cursor: string): Promise<McpCursorBinding>;
}>;

/**
 * How an MCP tool's invocation audit row is written.
 *
 * A tool with `joinedAudit` writes its row inside its own write. Every other
 * tool lets execute() write the row, and must say whether it changes stored
 * data. That choice matters when the request stops while run() is still
 * working: a write may then be committed, so it still gets a row (#452). A
 * read that is cut off changes nothing and gets no row.
 */
export type McpInvocationAuditChoice =
  | Readonly<{ joinedAudit: true; changesStoredData?: undefined }>
  | Readonly<{ joinedAudit?: false; changesStoredData: boolean }>;

/** What stopped a request: its deadline, or a cancel from the client. */
export type McpRequestInterruption = "deadline" | "cancelled";

export type McpFinishDurablyOptions = Readonly<{
  startAfterInterruption?: boolean;
}>;

export type McpExecutionContext = Readonly<{
  throwIfExpired(): void;
  /** What stopped the request, or null while it still runs. */
  interruption(): McpRequestInterruption | null;
  run<Result>(operation: () => Promise<Result>): Promise<Result>;
  /**
   * Finishes the operation even if the request stops while it runs. Without
   * `startAfterInterruption`, no operation starts after the request stopped.
   * With it, the operation starts anyway and finishes as deferred Worker work,
   * and the caller gets the interruption error.
   */
  finishDurably<Result>(
    operation: () => Promise<Result>,
    options?: McpFinishDurablyOptions,
  ): Promise<Result>;
}>;

export type McpReadErrorCode =
  | "AUTHENTICATION_REQUIRED"
  | "INSUFFICIENT_SCOPE"
  | "CONNECTION_REVOKED"
  | "OBJECT_NOT_FOUND"
  | "VALIDATION_FAILED"
  | "STALE_REVISION"
  | "IDEMPOTENCY_KEY_REUSED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_STALE"
  | "WRONG_ARTIFACT_KIND"
  | "PUBLICATION_BUSY"
  | "RESULT_UNKNOWN"
  | "TEMPORARILY_UNAVAILABLE";

/**
 * The reason stored on an MCP invocation audit row. It is an error code, or
 * one of two audit-only values for an admitted write whose run() threw after
 * the request stopped (#452). The write may or may not be committed, so the
 * row stays "allowed" and the reason says why the result is not known:
 * DEADLINE_EXCEEDED for the request deadline, CANCELLED for a client cancel.
 * Clients never receive these two values as error codes.
 */
export type McpAuditReason =
  | McpReadErrorCode
  | "DEADLINE_EXCEEDED"
  | "CANCELLED";

/**
 * The named reason, and its sentence, for a draft write refused because the
 * draft started from an older published site: the production base, schema or
 * renderer moved since the draft opened (#382). The code stays
 * `STALE_REVISION`; the words tell the agent to open a new draft. An ordinary
 * revision conflict inside the draft has no reason.
 */
export const mcpDraftBaseOutdatedReason = "draft_base_outdated";
export const mcpDraftBaseOutdatedMessage =
  "The site changed since this draft started. Open a new draft with foundry.workspace.open and make the change there.";

export class McpReadError extends Error {
  readonly code: McpReadErrorCode;
  readonly retryable: boolean;
  readonly invocationId: string | null;
  readonly observedAt: string | null;
  readonly requiredScopes: ReadonlyArray<string>;
  readonly latestRevision: number | null;
  readonly conflictResource: string | null;
  readonly replayed: boolean;
  readonly auditRecorded: boolean;
  /**
   * The named, machine-readable cause behind this refusal — for example
   * `campaign_sender_details_not_configured` — set only when application code
   * has already prepared one exact, vetted sentence for that named cause.
   * When set, the tool error's `message` is this error's own `message`
   * instead of the generic per-`code` sentence, because the reason and
   * message were written together and reviewed together, unlike an arbitrary
   * thrown error's message. `null` for every other refusal.
   */
  readonly reason: string | null;

  constructor(
    code: McpReadErrorCode,
    message: string,
    context: Readonly<{
      invocationId?: string;
      observedAt?: string;
      requiredScopes?: ReadonlyArray<string>;
      latestRevision?: number;
      conflictResource?: string;
      replayed?: boolean;
      auditRecorded?: boolean;
      reason?: string;
    }> | null = null,
  ) {
    super(message);
    this.name = "McpReadError";
    this.code = code;
    this.retryable = code === "TEMPORARILY_UNAVAILABLE";
    this.invocationId = context?.invocationId ?? null;
    this.observedAt = context?.observedAt ?? null;
    this.requiredScopes = context?.requiredScopes ?? [];
    this.latestRevision = context?.latestRevision ?? null;
    this.conflictResource = context?.conflictResource ?? null;
    this.replayed = context?.replayed ?? false;
    this.auditRecorded = context?.auditRecorded ?? false;
    this.reason = context?.reason ?? null;
  }
}

type McpSuccess<Result> = Readonly<{
  contractVersion: typeof mcpContractVersion;
  invocationId: string;
  result: Result;
  meta: Readonly<{
    replayed: boolean;
    observedAt: string;
  }>;
}>;

type PublishedContentKind = "page" | "post";

type PublishedContentSummary = Readonly<{
  kind: PublishedContentKind;
  contentId: string;
  title: string;
  revision: number | null;
  contentHash: string;
  liveGitSha: string | null;
  lastModified: string | null;
}>;

type PublishedContentDocument =
  | Readonly<{
      kind: "page";
      contentId: string;
      revision: null;
      contentHash: string;
      liveGitSha: string | null;
      lastModified: string | null;
      document: SiteDefinition["pages"][number];
    }>
  | Readonly<{
      kind: "post";
      contentId: string;
      revision: number;
      contentHash: string;
      liveGitSha: string | null;
      lastModified: string | null;
      document: SiteDefinition["blog"]["posts"][number];
    }>;

const allowedScopes = new Set<string>(mcpSupportedScopes);

/** How many texts one page or post still needs in one language. */
export type McpTranslationCounts = Readonly<{
  missing: number;
  outOfDate: number;
}>;

/**
 * The language a read names, or `null` when it names none. A language the
 * site does not have is refused with a named reason, so an agent can tell it
 * from a malformed request (issue #298).
 */
export function mcpReadLanguage(
  definition: SiteDefinition,
  language: string | undefined,
): string | null {
  if (language === undefined) return null;
  if (!definition.site.languages.available.includes(language)) {
    throw new McpReadError(
      "VALIDATION_FAILED",
      "This site has no such language. Read foundry://site for its languages.",
      { reason: "language_not_on_site" },
    );
  }
  return language;
}

/**
 * The count of missing and out-of-date texts of every page and post in one
 * language. It counts the items `foundry.translation.list` returns, through
 * the one shared count (`translationCounts`) that the page editor and the
 * page list read too.
 *
 * A post counts its own texts. A page counts its own texts and the texts of
 * the whole site. A post's texts are not in a page's count (issue #300).
 */
function translationCountsByContent(
  definition: SiteDefinition,
  language: string,
  pageComponents: PageComponentRegistry,
): (kind: PublishedContentKind, contentId: string) => McpTranslationCounts {
  const counts = translationCounts(definition, language, pageComponents);
  return (kind, contentId) =>
    kind === "post" ? counts.post(contentId) : counts.page(contentId);
}

/**
 * The `locale` `foundry://site` reports. An older client reads it as the
 * site's default language. The installation's locale (for example `en-CA`)
 * stays when it is a valid language tag and its language is the default
 * language, so a one-language site reports what it reported before
 * languages. Otherwise the default language tag is the locale.
 */
function defaultLocale(installationLocale: string, defaultLanguage: string): string {
  let canonical: string | undefined;
  try {
    [canonical] = Intl.getCanonicalLocales(installationLocale);
  } catch {
    // A locale that is not a valid language tag names no language.
    canonical = undefined;
  }
  const [language] = (canonical ?? "").split("-");
  return language === defaultLanguage.toLowerCase()
    ? installationLocale
    : defaultLanguage;
}

/** The definition one read shows: the language view, or the whole definition. */
function readView(
  definition: SiteDefinition,
  language: string | null,
  pageComponents: PageComponentRegistry,
): SiteDefinition {
  return language === null
    ? definition
    : languageView(definition, language, pageComponents).definition;
}

function contentSummaries(
  definition: SiteDefinition,
  liveRelease: Readonly<{
    gitSha: string;
    observedAt: string;
  }> | null,
): ReadonlyArray<PublishedContentSummary> {
  const summaries = [
    // Every page the site has, in the order the definition holds them, so an
    // agent can find a page it did not already know the id of. See ADR-0016.
    ...definition.pages.map((page) => ({
      kind: "page" as const,
      contentId: page.id,
      // The owner may leave the SEO title blank to ask for the fallback, so
      // this reads the resolved title rather than the raw field.
      title: resolvePageSeo(definition, page).title,
      revision: null,
      contentHash: "",
      liveGitSha: liveRelease?.gitSha ?? null,
      lastModified: liveRelease?.observedAt ?? null,
    })),
    ...definition.blog.posts.map((post) => ({
      kind: "post" as const,
      contentId: post.id,
      title: post.title,
      revision: post.revision,
      contentHash: "",
      liveGitSha: liveRelease?.gitSha ?? null,
      lastModified: liveRelease?.observedAt ?? null,
    })),
  ];
  return summaries;
}

function contentDocument(
  definition: SiteDefinition,
  kind: PublishedContentKind,
  contentId: string,
  liveRelease: Readonly<{
    gitSha: string;
    observedAt: string;
  }> | null,
): PublishedContentDocument | null {
  if (kind === "page") {
    const page = findPageById(definition, contentId);
    return page === undefined
      ? null
      : {
          kind,
          contentId,
          revision: null,
          contentHash: "",
          liveGitSha: liveRelease?.gitSha ?? null,
          lastModified: liveRelease?.observedAt ?? null,
          document: page,
        };
  }
  const post = definition.blog.posts.find((candidate) => candidate.id === contentId);
  return post === undefined
    ? null
    : {
        kind,
        contentId,
        revision: post.revision,
        contentHash: "",
        liveGitSha: liveRelease?.gitSha ?? null,
        lastModified: liveRelease?.observedAt ?? null,
        document: post,
      };
}

function isAuthenticConnection(
  current: McpConnectionGrant,
  principal: McpConnectionPrincipal,
): boolean {
  return (
    current.siteId === principal.siteId &&
    current.connectionId === principal.connectionId &&
    current.actorId === principal.actorId &&
    current.clientId === principal.clientId &&
    current.scopes.length > 0 &&
    current.scopes.every((scope) => allowedScopes.has(scope)) &&
    principal.scopes.length > 0 &&
    principal.scopes.every((scope) => current.scopes.includes(scope)) &&
    principal.scopes.every((scope) => allowedScopes.has(scope))
  );
}

/**
 * The section types a page can hold, as an agent needs to read them.
 *
 * Each one carries the words an owner reads for it, the section styles it
 * offers, and the text fields an agent may write with `foundry.content.patch`,
 * each with its path. A field that the Site Definition protects, such as a
 * built-in section's nested item list, and a field that is not text, such as
 * a photo, are left out, because naming them would invite an edit that is
 * always refused. See ADR-0035.
 */
function siteSectionTypes(registry: PageComponentRegistry) {
  return registry.allowedComponents.map((sectionType) => {
    const registration = registry.components[sectionType]!;
    const variant = Object.hasOwn(designContract.variants, sectionType)
      ? designContract.variants[
          sectionType as keyof typeof designContract.variants
        ]
      : null;
    return {
      sectionType,
      label: registration.label,
      variants:
        variant === null
          ? []
          : variant.options.map(({ value, label, description }) => ({
              value,
              label,
              description,
            })),
      // The same rule that gives a section's text its field paths, so every
      // path listed here is one `foundry.content.patch` accepts.
      fields: sectionTypeTextFields(registration),
    };
  });
}

/** What `reportUnexpectedFailure` gets. */
export type McpUnexpectedFailure = Readonly<{
  operation: string;
  errorName: string;
  errorMessage: string;
}>;

/**
 * The error class names that an unexpected MCP failure report may name
 * (#387): the built-in error classes, and the named error classes that the
 * MCP and custom Worker runtime code defines and can throw on the MCP path.
 * A name is code, not data, only when it is on this list. Every other name is
 * reported as `name_withheld`, because code can set `error.name` from data.
 */
export const reportableMcpErrorNames: ReadonlySet<string> = new Set([
  // Built-in error classes.
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "ReferenceError",
  "URIError",
  "EvalError",
  "AggregateError",
  // packages/application/src/index.ts
  "SiteNotFoundError",
  // packages/application/src/content-revisions.ts
  "ContentRevisionConflictError",
  "ContentRevisionIdempotencyError",
  "ContentRevisionValidationError",
  "ContentPageOperationError",
  "ContentLanguageSettingsError",
  "ContentRevisionConfigurationError",
  "ContentWorkspaceAccessError",
  "ContentRevisionStaleError",
  "ContentRevisionBookmarkError",
  // packages/application/src/content-publication.ts
  "ContentLanguageSettingsAuthorityError",
  // packages/application/src/media-assets.ts
  "MediaAssetReferencedError",
  "MediaSiteAccessError",
  "MediaOccurrenceConflictError",
  "MediaMutationInProgressError",
  "MediaValidationError",
  // packages/application/src/mcp-drafts.ts
  "McpMediaValidationError",
  // packages/site-definition/src
  "LanguageSettingsError",
  "TranslationRefusedError",
  "PageLifecycleError",
  "RichTextValidationError",
  "SiteMediaOccurrencePageError",
  // apps/reference-site/src/media-asset-environment-runtime.ts
  "MediaAssetConfigurationError",
  // apps/reference-site/src/mcp-http-support.ts
  "RequestDeadlineExceededError",
  "RequestCancelledError",
]);

/**
 * The 32-bit FNV-1a hash of a text, over its UTF-16 code units. The MCP
 * failure report compares messages by this hash, so the Worker bundle holds
 * no plaintext of a known message (#387).
 */
export function mcpErrorMessageHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Known diagnostic messages, as the `mcpErrorMessageHash` of their exact
 * text, and the fixed code reported for each (#387). Every other message is
 * reported as `message_withheld`, because a message can quote stored content.
 * Add an entry only for a fixed string that holds no data.
 *
 * The table keeps a hash, not the text, because `npm run
 * verify:worker-boundary` fails on a Worker bundle that holds the
 * server-only message. A test checks each hash against the real text.
 */
export const reportableMcpErrorMessageHashes: ReadonlyMap<number, string> =
  new Map([
    // node_modules/server-only/index.js, outside the react-server build.
    [0xbce591ef, "server_only_module_reached"],
  ]);

function reportedErrorName(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return reportableMcpErrorNames.has(name) ? name : "name_withheld";
}

function reportedErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "";
  return (
    reportableMcpErrorMessageHashes.get(mcpErrorMessageHash(error.message)) ??
    "message_withheld"
  );
}

export function createMcpReadApplication({
  site,
  siteMetadata,
  connections,
  cursors,
  pageComponents = foundationPageComponentRegistry,
  createInvocationId = () => crypto.randomUUID(),
  now = () => new Date().toISOString(),
  reportUnexpectedFailure = () => {},
}: {
  site: SiteApplication;
  siteMetadata: Readonly<{
    canonicalUrl: string;
    locale: string;
    timeZone: string;
    getLiveRelease(): Promise<{
      gitSha: string;
      releaseId: string;
      observedAt: string;
    } | null>;
  }>;
  connections: McpConnectionStore;
  cursors: McpCursorCodec;
  /**
   * The section types this installation registers. It defaults to the
   * foundation set; an installation that registers its own sections passes its
   * own registry, so `foundry.section.list` names exactly the sections this
   * site can hold.
   */
  pageComponents?: PageComponentRegistry;
  createInvocationId?: () => string;
  now?: () => string;
  /**
   * Told when an operation fails with an error the MCP contract does not
   * name, so the caller only sees TEMPORARILY_UNAVAILABLE. It gets the
   * operation name, the error's class name and a code for the error's
   * message, and nothing from the request (#387). An error message can quote
   * stored content: a JSON.parse SyntaxError quotes the text it read. So the
   * class name passes only when it is in `reportableMcpErrorNames`, and the
   * message is reported only as the fixed code that
   * `reportableMcpErrorMessageHashes` gives for its exact text. Anything else is
   * reported as `name_withheld` or `message_withheld`.
   */
  reportUnexpectedFailure?: (failure: McpUnexpectedFailure) => void;
}) {
  function reportUnexpectedFailureSafely(operation: string, error: unknown) {
    try {
      reportUnexpectedFailure({
        operation,
        errorName: reportedErrorName(error),
        errorMessage: reportedErrorMessage(error),
      });
    } catch {
      // A failing report must not change the answer the caller gets.
    }
  }

  const uninterruptedContext: McpExecutionContext = {
    throwIfExpired() {},
    interruption: () => null,
    run: (operation) => operation(),
    finishDurably: (operation) => operation(),
  };

  async function loadConnection(
    principal: McpConnectionPrincipal,
    context: McpExecutionContext = uninterruptedContext,
  ) {
    return context.run(() =>
      connections.findCurrentConnection({
        connectionId: principal.connectionId,
        siteId: principal.siteId,
      }),
    );
  }

  async function execute<Result>({
    principal,
    operation,
    auditInput,
    run,
    context,
    requiredScopes = [mcpInitialScope],
    successfulScopesEvaluated,
    joinedAudit = false,
    changesStoredData = false,
    recordJoinedFailure,
  }: {
    principal: McpConnectionPrincipal;
    operation: string;
    auditInput: unknown;
    run(
      context: McpExecutionContext,
      audit: McpReadAuditEvent,
    ): Promise<Result>;
    context: McpExecutionContext;
    requiredScopes?: ReadonlyArray<string>;
    successfulScopesEvaluated?: () => ReadonlyArray<string>;
    recordJoinedFailure?: (
      audit: McpReadAuditEvent,
      error: McpReadError,
    ) => Promise<McpReadError | void>;
  } & McpInvocationAuditChoice): Promise<McpSuccess<Result>> {
    const invocationId = createInvocationId();
    const observedAt = now();
    const inputHash = await context.run(() =>
      sha256CanonicalJson(auditInput),
    );
    let allowedAudit: McpReadAuditEvent | null = null;
    let completedAuditStarted = false;
    try {
      const current = await loadConnection(principal, context);
      if (current === null || !isAuthenticConnection(current, principal)) {
        throw new McpReadError(
          "AUTHENTICATION_REQUIRED",
          "The MCP connection is invalid or revoked.",
        );
      }
      if (current.status === "revoked") {
        throw new McpReadError(
          "CONNECTION_REVOKED",
          "The MCP connection has been revoked.",
        );
      }
      if (
        requiredScopes.some(
          (scope) =>
            !current.scopes.includes(scope) ||
            !principal.scopes.includes(scope),
        )
      ) {
        throw new McpReadError(
          "INSUFFICIENT_SCOPE",
          "The current connection does not grant the required scope.",
        );
      }
      allowedAudit = {
        invocationId,
        connectionId: principal.connectionId,
        actorId: principal.actorId,
        siteId: principal.siteId,
        operation,
        inputHash,
        protocolVersion: mcpProtocolVersion,
        scopesEvaluated: requiredScopes,
        outcome: "allowed",
        reason: null,
        occurredAt: observedAt,
        contractVersion: mcpContractVersion,
      };
      const result = await run(context, allowedAudit);
      if (!joinedAudit) {
        // When run() returns, the work is finished. The row is written even
        // if the deadline or a client cancel stopped the request meanwhile;
        // the client then still gets the interruption error (#452).
        const completedAudit = {
          ...allowedAudit,
          scopesEvaluated:
            successfulScopesEvaluated?.() ?? requiredScopes,
        };
        completedAuditStarted = true;
        await context.finishDurably(
          () => connections.recordInvocation(completedAudit),
          { startAfterInterruption: true },
        );
      }
      context.throwIfExpired();
      const replayed =
        typeof result === "object" &&
        result !== null &&
        "replayed" in result &&
        typeof result.replayed === "boolean"
          ? result.replayed
          : false;
      return {
        contractVersion: mcpContractVersion,
        invocationId,
        result,
        meta: {
          replayed,
          observedAt,
        },
      };
    } catch (error) {
      const interruption = context.interruption();
      // A write tool without joinedAudit whose run() threw after the request
      // stopped still gets a row (#452). Any other call that the request
      // stopped gets no row here.
      const stoppedWrite =
        interruption !== null &&
        !joinedAudit &&
        changesStoredData &&
        allowedAudit !== null &&
        !completedAuditStarted;
      if (!stoppedWrite) {
        context.throwIfExpired();
      }
      const safeError =
        error instanceof McpReadError
          ? error
          : error instanceof Error && error.name === "SiteNotFoundError"
            ? new McpReadError(
                "OBJECT_NOT_FOUND",
                "The requested object was not found.",
              )
          : isContentRevisionConflictError(error)
            ? new McpReadError(
                "STALE_REVISION",
                "The workspace revision changed.",
              )
          : isContentRevisionIdempotencyError(error)
            ? new McpReadError(
                "IDEMPOTENCY_KEY_REUSED",
                "The idempotency key was already used for different input.",
              )
          : error instanceof ContentRevisionStaleError
            ? new McpReadError(
                "STALE_REVISION",
                mcpDraftBaseOutdatedMessage,
                {
                  reason: mcpDraftBaseOutdatedReason,
                  ...(error.acknowledgedRevision === undefined
                    ? {}
                    : { latestRevision: error.acknowledgedRevision }),
                },
              )
          : isContentRevisionValidationError(error)
            ? new McpReadError(
                "VALIDATION_FAILED",
                "The draft command failed validation.",
              )
          : isContentWorkspaceAccessError(error)
            ? new McpReadError(
                "OBJECT_NOT_FOUND",
                "The requested object was not found.",
              )
          : new McpReadError(
              "TEMPORARILY_UNAVAILABLE",
              "The request could not be completed safely.",
            );
      const scopesEvaluated =
        safeError.requiredScopes.length > 0
          ? safeError.requiredScopes
          : requiredScopes;
      const deniedAudit: McpReadAuditEvent = {
        invocationId,
        connectionId: principal.connectionId,
        actorId: principal.actorId,
        siteId: principal.siteId,
        operation,
        inputHash,
        protocolVersion: mcpProtocolVersion,
        scopesEvaluated,
        outcome: "denied",
        reason: safeError.code,
        occurredAt: observedAt,
        contractVersion: mcpContractVersion,
      };
      if (stoppedWrite && allowedAudit !== null) {
        // The stop changes only whether the row can be written, never what a
        // known result says. A refusal with its own error code is a known
        // result: nothing changed, so the row is the "denied" row it gets
        // without a stop. Any other error leaves the result unknown: the
        // write may or may not be committed. The call was admitted, so the
        // outcome stays "allowed", and the reason says why the result is not
        // known. See #452.
        const knownRefusal =
          error instanceof McpReadError &&
          safeError.code !== "TEMPORARILY_UNAVAILABLE";
        const stoppedAudit: McpReadAuditEvent = knownRefusal
          ? deniedAudit
          : {
              ...allowedAudit,
              reason:
                interruption === "deadline"
                  ? "DEADLINE_EXCEEDED"
                  : "CANCELLED",
            };
        if (!(knownRefusal && safeError.auditRecorded)) {
          // finishDurably starts the write, hands it to deferred Worker
          // work, and throws the interruption error.
          await context.finishDurably(
            () => connections.recordInvocation(stoppedAudit),
            { startAfterInterruption: true },
          );
        }
        context.throwIfExpired();
      }
      if (
        !(error instanceof McpReadError) &&
        safeError.code === "TEMPORARILY_UNAVAILABLE"
      ) {
        reportUnexpectedFailureSafely(operation, error);
      }
      const contextualError = new McpReadError(
        safeError.code,
        safeError.message,
        {
          invocationId,
          observedAt:
            safeError.replayed && safeError.observedAt !== null
              ? safeError.observedAt
              : observedAt,
          requiredScopes:
            safeError.code === "INSUFFICIENT_SCOPE"
              ? scopesEvaluated
              : [],
          ...(safeError.latestRevision === null
            ? {}
            : { latestRevision: safeError.latestRevision }),
          ...(safeError.conflictResource === null
            ? {}
            : { conflictResource: safeError.conflictResource }),
          ...(safeError.reason === null ? {} : { reason: safeError.reason }),
          replayed: safeError.replayed,
          auditRecorded: safeError.auditRecorded,
        },
      );
      let reportedError = contextualError;
      let joinedFailureRecorded = safeError.auditRecorded;
      if (
        !joinedFailureRecorded &&
        allowedAudit !== null &&
        recordJoinedFailure !== undefined
      ) {
        // The admitted audit is the base, but this is a denial: record the
        // policy decision and safe error code rather than inheriting the
        // "allowed" outcome the admission check produced.
        const joinedFailureAudit = {
          ...allowedAudit,
          scopesEvaluated,
          outcome: "denied" as const,
          reason: safeError.code,
        };
        try {
          const authoritativeError = await context.finishDurably(() =>
            recordJoinedFailure(joinedFailureAudit, safeError),
          );
          if (authoritativeError instanceof McpReadError) {
            reportedError = authoritativeError;
          }
          joinedFailureRecorded = true;
        } catch {
          joinedFailureRecorded = false;
        }
      }
      if (!joinedFailureRecorded) {
        await context.finishDurably(() =>
          connections.recordInvocation(deniedAudit),
        );
      }
      throw new McpReadError(
        reportedError.code,
        reportedError.message,
        {
          invocationId,
          observedAt:
            reportedError.observedAt ??
            contextualError.observedAt ??
            undefined,
          requiredScopes:
            reportedError.code === "INSUFFICIENT_SCOPE" &&
            reportedError.requiredScopes.length === 0
              ? scopesEvaluated
              : reportedError.requiredScopes,
          latestRevision:
            reportedError.latestRevision ?? undefined,
          conflictResource:
            reportedError.conflictResource ?? undefined,
          reason: reportedError.reason ?? undefined,
          replayed: reportedError.replayed,
          auditRecorded: joinedFailureRecorded,
        },
      );
    }
  }

  return {
    executeScoped: execute,
    loadConnection,
    rejectInvalidInput(
      principal: McpConnectionPrincipal,
      operation: string,
      input: unknown,
      context: McpExecutionContext = uninterruptedContext,
      requiredScopes: ReadonlyArray<string> = [mcpInitialScope],
    ): Promise<unknown> {
      return execute({
        principal,
        operation,
        auditInput: input,
        context,
        changesStoredData: false,
        requiredScopes,
        async run(): Promise<never> {
          throw new McpReadError(
            "VALIDATION_FAILED",
            "The tool arguments are invalid.",
          );
        },
      });
    },
    getSite(
      principal: McpConnectionPrincipal,
      input: Readonly<{ language?: string }> = {},
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.site.get",
        auditInput: input,
        context,
        changesStoredData: false,
        async run(execution) {
          const definition = await execution.run(() =>
            site.queries.getPublishedSite(),
          );
          const liveRelease = await execution.run(() =>
            siteMetadata.getLiveRelease(),
          );
          const language = mcpReadLanguage(definition, input.language);
          const view = readView(definition, language, pageComponents);
          const { languages } = definition.site;
          const metadata = {
            siteId: site.siteId,
            displayName: view.site.name,
            canonicalUrl: siteMetadata.canonicalUrl,
            locale: defaultLocale(siteMetadata.locale, languages.default),
            timeZone: siteMetadata.timeZone,
            schemaVersion: definition.schemaVersion,
            liveRelease,
            languages: languages.available,
            defaultLanguage: languages.default,
            addressMode: languages.addressMode,
          };
          if (language === null) return metadata;
          const counts = translationCountsByContent(
            definition,
            language,
            pageComponents,
          );
          return {
            ...metadata,
            language,
            translationCounts: contentSummaries(view, liveRelease).map(
              ({ kind, contentId }) => ({
                kind,
                contentId,
                ...counts(kind, contentId),
              }),
            ),
          };
        },
      });
    },
    getContentSchema(
      principal: McpConnectionPrincipal,
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.schema.content.get",
        auditInput: {},
        context,
        changesStoredData: false,
        async run(execution) {
          const definition = await execution.run(() =>
            site.queries.getPublishedSite(),
          );
          const liveRelease = await execution.run(() =>
            siteMetadata.getLiveRelease(),
          );
          return {
            schemaVersion: definition.schemaVersion,
            schema: siteDefinitionSchema,
            contentHash: await execution.run(() =>
              sha256CanonicalJson(siteDefinitionSchema),
            ),
            lastModified: liveRelease?.observedAt ?? null,
          };
        },
      });
    },
    getDesignSchema(
      principal: McpConnectionPrincipal,
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.schema.design.get",
        auditInput: {},
        context,
        changesStoredData: false,
        async run(execution) {
          const definition = await execution.run(() =>
            site.queries.getPublishedSite(),
          );
          const liveRelease = await execution.run(() =>
            siteMetadata.getLiveRelease(),
          );
          const schema = {
            schemaVersion: definition.schemaVersion,
            design: siteDefinitionSchema.properties.design,
            contract: designContract,
          };
          return {
            ...schema,
            contentHash: await execution.run(() => sha256CanonicalJson(schema)),
            lastModified: liveRelease?.observedAt ?? null,
          };
        },
      });
    },
    listSectionTypes(
      principal: McpConnectionPrincipal,
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.section.list",
        auditInput: {},
        context,
        changesStoredData: false,
        async run() {
          return { sections: siteSectionTypes(pageComponents) };
        },
      });
    },
    listContent(
      principal: McpConnectionPrincipal,
      input: Readonly<{
        kind: PublishedContentKind | null;
        limit: number;
        cursor: string | null;
        language?: string;
      }>,
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.content.list",
        auditInput: input,
        context,
        changesStoredData: false,
        async run(execution) {
          if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
            throw new McpReadError(
              "VALIDATION_FAILED",
              "The page size must be between 1 and 100.",
            );
          }
          // A cursor is bound to its language, so a page of one language view
          // never continues in another.
          const query =
            input.language === undefined
              ? `content:${input.kind ?? "all"}`
              : `content:${input.kind ?? "all"}:${input.language}`;
          let offset = 0;
          if (input.cursor !== null) {
            const cursor = input.cursor;
            let binding: McpCursorBinding;
            try {
              binding = await execution.run(() => cursors.decode(cursor));
            } catch {
              throw new McpReadError(
                "VALIDATION_FAILED",
                "The pagination cursor is invalid.",
              );
            }
            if (
              binding.siteId !== principal.siteId ||
              binding.actorId !== principal.actorId ||
              binding.query !== query ||
              !Number.isInteger(binding.offset) ||
              binding.offset < 0
            ) {
              throw new McpReadError(
                "VALIDATION_FAILED",
                "The pagination cursor is invalid.",
              );
            }
            offset = binding.offset;
          }
          const definition = await execution.run(() =>
            site.queries.getPublishedSite(),
          );
          const liveRelease = await execution.run(() =>
            siteMetadata.getLiveRelease(),
          );
          const language = mcpReadLanguage(definition, input.language);
          const view = readView(definition, language, pageComponents);
          const counts =
            language === null
              ? null
              : translationCountsByContent(definition, language, pageComponents);
          const allItemsWithDocuments = contentSummaries(view, liveRelease);
          const allItems = await execution.run(() =>
            Promise.all(
              allItemsWithDocuments.map(async (item) => {
                const document =
                  item.kind === "page"
                    ? findPageById(view, item.contentId)
                    : view.blog.posts.find(
                        (post) => post.id === item.contentId,
                      );
                return {
                  ...item,
                  contentHash: await sha256CanonicalJson(document),
                  ...(counts === null
                    ? {}
                    : { translations: counts(item.kind, item.contentId) }),
                };
              }),
            ),
          );
          const filteredItems = allItems.filter(
            (item) => input.kind === null || item.kind === input.kind,
          );
          const items = filteredItems.slice(offset, offset + input.limit);
          const nextOffset = offset + items.length;
          return {
            items,
            nextCursor:
              nextOffset < filteredItems.length
                ? await execution.run(() =>
                    cursors.encode({
                      siteId: principal.siteId,
                      actorId: principal.actorId,
                      query,
                      offset: nextOffset,
                    }),
                  )
                : null,
          };
        },
      });
    },
    getContent(
      principal: McpConnectionPrincipal,
      input: Readonly<{
        kind: PublishedContentKind;
        contentId: string;
        language?: string;
      }>,
      context: McpExecutionContext = uninterruptedContext,
    ) {
      return execute({
        principal,
        operation: "foundry.content.get",
        auditInput: input,
        context,
        changesStoredData: false,
        async run(execution) {
          const definition = await execution.run(() =>
            site.queries.getPublishedSite(),
          );
          const liveRelease = await execution.run(() =>
            siteMetadata.getLiveRelease(),
          );
          const language = mcpReadLanguage(definition, input.language);
          // A page or post not shown in the language is not in its view, so
          // it is not found in that language.
          const document = contentDocument(
            readView(definition, language, pageComponents),
            input.kind,
            input.contentId,
            liveRelease,
          );
          if (document === null) {
            throw new McpReadError(
              "OBJECT_NOT_FOUND",
              "The requested object was not found.",
            );
          }
          return {
            ...document,
            contentHash: await execution.run(() =>
              sha256CanonicalJson(document.document),
            ),
            ...(language === null
              ? {}
              : {
                  translations: translationCountsByContent(
                    definition,
                    language,
                    pageComponents,
                  )(input.kind, input.contentId),
                }),
          };
        },
      });
    },
  };
}
