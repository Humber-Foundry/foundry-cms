import type {
  BlogPost,
  BlogPostId,
  RichTextDocument,
  SeoShareImage,
  SiteDefinition,
  SiteId,
} from "@humber-foundry/site-definition";

import type { CampaignChannelConfigurationState } from "./campaign-channel-state";
import type { ExternalHumanIdentity } from "./human-access";
import { brandErrorClass } from "./error-brand";

declare const campaignIdBrand: unique symbol;
declare const campaignRevisionIdBrand: unique symbol;
declare const sourcePostRevisionIdBrand: unique symbol;

export type CampaignId = string & {
  readonly [campaignIdBrand]: "campaign";
};
export type CampaignRevisionId = string & {
  readonly [campaignRevisionIdBrand]: "campaign_revision";
};
export type SourcePostRevisionId = string & {
  readonly [sourcePostRevisionIdBrand]: "source_post_revision";
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function brandedUuid<T extends string>(value: string, code: string): T {
  if (!uuidPattern.test(value)) {
    throw new TypeError(code);
  }
  return value as T;
}

export const createCampaignId = (value: string) =>
  brandedUuid<CampaignId>(value, "campaign_id_invalid");
export const createCampaignRevisionId = (value: string) =>
  brandedUuid<CampaignRevisionId>(value, "campaign_revision_id_invalid");
export const createSourcePostRevisionId = (value: string) =>
  brandedUuid<SourcePostRevisionId>(value, "source_post_revision_id_invalid");

export const campaignAudienceDefinition =
  Object.freeze({
    id: "canonical-consent-and-suppression",
    version: 1,
  }) satisfies CampaignAudienceDefinition;

export type CampaignAudienceDefinition = Readonly<{
  id: "canonical-consent-and-suppression";
  version: 1;
}>;

export type CampaignCallToAction = Readonly<{
  label: string;
  href: string;
}>;

/**
 * The owner-filled fields of one campaign.
 *
 * `subject` and `previewText` are the campaign's meta title and meta
 * description: the two lines an inbox shows before the message is opened.
 * `headerImage` is the picture at the top of the email; `shareImage` is the
 * thumbnail shown where the campaign is previewed or shared, and it defaults to
 * the header image. Both are the same address-and-alt shape a site page and a
 * blog post carry, so one drafting tool can fill every surface. Inline images
 * live inside `emailContent` as rich-text image blocks.
 *
 * Every campaign image address is stored as an absolute `https://` address. An
 * email client has no site to resolve a path against. When the owner picks a
 * gallery photo through the shared media picker, its `/api/media/<assetId>`
 * reference is made absolute against the site's canonical origin before it is
 * stored, so the email and the preview both load it. See ADR-0014.
 */
export type CampaignEditableInput = Readonly<{
  subject: string;
  previewText: string;
  headerImage: SeoShareImage | null;
  shareImage: SeoShareImage | null;
  callToAction: CampaignCallToAction;
  emailContent: RichTextDocument;
}>;

export type CampaignChannelConfiguration = Readonly<{
  senderIdentityId: string;
  complianceFooter: Readonly<{
    version: string;
    content: string;
    unsubscribePlaceholder: string;
  }>;
  audienceDefinition: CampaignAudienceDefinition;
}>;

export type CampaignAuthoringInput =
  CampaignEditableInput & CampaignChannelConfiguration;

export type CampaignLifecycleState = "draft";

export type Campaign = Readonly<{
  id: CampaignId;
  siteId: SiteId;
  lifecycleState: CampaignLifecycleState;
  currentRevisionId: CampaignRevisionId;
  version: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CampaignProvenance =
  | Readonly<{ kind: "standalone" }>
  | Readonly<{
      kind: "post_revision";
      postId: BlogPostId;
      postRevisionId: SourcePostRevisionId;
      postRevisionNumber: number;
    }>;

/**
 * A campaign field that holds text a reader reads, so it has a value per
 * language (spec #291 section 5.6, decision 9). The header image address and
 * the share image are shared by every language. The call-to-action address
 * is shared too, except that a campaign derived from a post links each
 * language to the post in that language (ADR-0071).
 */
export type CampaignTranslatableField =
  | "subject"
  | "previewText"
  | "headerImage.alt"
  | "callToAction.label"
  | "callToAction.href"
  | "emailContent";

/**
 * The text of one campaign field in one non-default language. It is the
 * same `{ value, basis? }` shape a post translation has: `basis` is a copy of
 * the default-language value when the translation was written.
 */
export type CampaignTranslation = Readonly<{
  value: string | RichTextDocument;
  basis?: string | RichTextDocument;
}>;

/** Keyed by language, then by field. */
export type CampaignTranslations = Readonly<
  Record<
    string,
    Readonly<Partial<Record<CampaignTranslatableField, CampaignTranslation>>>
  >
>;

/**
 * The languages one campaign revision is written for. It is copied from the
 * published Site Definition when the revision is written, so a revision
 * renders the same way later. A revision written before #304 has none, and
 * reads as one language, `en`.
 */
export type CampaignLanguages = Readonly<{
  default: string;
  available: ReadonlyArray<string>;
}>;

/**
 * The fixed words of the email footer in one language, from the product
 * string catalogue (ADR-0060). They are copied into the revision, so the
 * bytes of a revision never change when the catalogue changes.
 */
export type CampaignEmailStrings = Readonly<{
  unsubscribe: string;
}>;

/** The catalogue words a campaign reads when it is written. */
export type CampaignStrings = CampaignEmailStrings &
  Readonly<{
    /** The call-to-action label of a campaign derived from a post. */
    readMore: string;
  }>;

export type CampaignRevision = Readonly<
  CampaignAuthoringInput & {
    languages?: CampaignLanguages;
    translations?: CampaignTranslations;
    emailStrings?: Readonly<Record<string, CampaignEmailStrings>>;
    id: CampaignRevisionId;
    siteId: SiteId;
    campaignId: CampaignId;
    revisionNumber: number;
    provenance: CampaignProvenance;
    schemaVersion: SiteDefinition["schemaVersion"];
    rendererVersion: string;
    createdAt: string;
    createdByActorId: string;
  }
>;

export type CampaignActor = ExternalHumanIdentity;
export type CampaignAuthor = Readonly<{ id: string }>;

export type CampaignArtifact = Readonly<{
  channel: "html" | "text";
  bytes: string;
  fingerprint: string;
  schemaVersion: SiteDefinition["schemaVersion"];
  rendererVersion: string;
}>;

/** The email of one language: its inbox lines and its artifact pair. */
export type RenderedCampaignLanguage = Readonly<{
  language: string;
  subject: string;
  previewText: string;
  html: CampaignArtifact;
  text: CampaignArtifact;
}>;

/**
 * The artifacts of one revision: one pair per language (ADR-0071).
 *
 * `html` and `text` are the default-language pair. `languages` lists the
 * default language first, then each other language that is complete, in
 * the order of the revision's languages. A language that is not complete
 * has no email of its own: its readers get the default-language email, and
 * it is listed in `incompleteLanguages`.
 */
export type RenderedCampaign = Readonly<{
  campaignId: CampaignId;
  campaignRevisionId: CampaignRevisionId;
  revisionNumber: number;
  html: CampaignArtifact;
  text: CampaignArtifact;
  defaultLanguage: string;
  languages: ReadonlyArray<RenderedCampaignLanguage>;
  incompleteLanguages: ReadonlyArray<string>;
  campaignFingerprint: string;
  eligibleSubscriberCount: number;
  /**
   * How many eligible people get each language's email (ADR-0071). Only the
   * Owner's send review shows it. Set by the render query; absent elsewhere.
   */
  eligibleSubscriberCountByLanguage?: Readonly<Record<string, number>>;
}>;

/**
 * The eligible audience as counts: the total, and how many people hold each
 * stored language. `null` is a person with no stored language. It names no
 * one.
 */
export type CampaignAudienceCount = Readonly<{
  eligibleSubscriberCount: number;
  eligibleByPreferredLanguage?: ReadonlyArray<
    Readonly<{ preferredLanguage: string | null; count: number }>
  >;
}>;

export type CampaignAuditEvent = Readonly<{
  id: string;
  siteId: SiteId;
  actorId: string;
  targetId: string;
  revisionId: CampaignRevisionId | null;
  requestId: string;
  inputHash: string;
  action:
    | "campaign.create"
    | "campaign.edit"
    | "campaign.test"
    | "campaign.bulk";
  outcome: "accepted" | "rejected";
  reason: string | null;
  beforeState: string | null;
  afterState: string | null;
  occurredAt: string;
}>;

export type CampaignCommandName =
  | "campaign.create_standalone"
  | "campaign.create_from_post"
  | "campaign.edit"
  | "campaign.request_test"
  | "campaign.confirm_test_receipt"
  | "campaign.authorize_bulk"
  | "campaign.activate_bulk_schedule"
  | "campaign.cancel_bulk_schedule"
  | "campaign.send_bulk_now"
  | "campaign.retry_bulk_send";

export function isCampaignRequestId(value: string): boolean {
  return (
    value.length <= 200 &&
    /^[A-Za-z0-9][A-Za-z0-9:._-]*$/u.test(value)
  );
}

export type CampaignCommandReceipt =
  | Readonly<{
      siteId: SiteId;
      actorId: string;
      commandName: CampaignCommandName;
      requestId: string;
      inputHash: string;
      outcome: "accepted";
      campaign: Campaign;
      revision: CampaignRevision;
      reason: null;
      completedAt: string;
    }>
  | Readonly<{
      siteId: SiteId;
      actorId: string;
      commandName: CampaignCommandName;
      requestId: string;
      inputHash: string;
      outcome: "rejected";
      campaign: null;
      revision: null;
      reason: string;
      completedAt: string;
    }>;

export type CampaignCommandKey = Readonly<
  Pick<
    CampaignCommandReceipt,
    "siteId" | "actorId" | "commandName" | "requestId" | "inputHash"
  >
>;

export type CampaignCommandStoreResult = Readonly<{
  receipt: CampaignCommandReceipt;
  replayed: boolean;
}>;

export type CampaignTestReceiptConfirmationRecord = Readonly<{
  executionId: string;
  siteId: SiteId;
  ownerActorId: string;
  requestId: string;
  confirmedAt: string;
}>;

export interface CampaignStore {
  findCommandReceipt(input: Omit<CampaignCommandKey, "inputHash">):
    Promise<CampaignCommandReceipt | null>;
  create(input: {
    command: CampaignCommandKey;
    campaign: Campaign;
    revision: CampaignRevision;
    acceptedAudit: CampaignAuditEvent;
    rejectedAudit: CampaignAuditEvent;
  }): Promise<CampaignCommandStoreResult>;
  findCampaign(input: {
    siteId: SiteId;
    campaignId: CampaignId;
  }): Promise<Campaign | null>;
  findRevision(input: {
    siteId: SiteId;
    campaignId: CampaignId;
    revisionNumber: number;
  }): Promise<CampaignRevision | null>;
  listCampaigns(siteId: SiteId): Promise<ReadonlyArray<Campaign>>;
  appendRevision(input: {
    command: CampaignCommandKey;
    expectedVersion: number;
    campaign: Campaign;
    revision: CampaignRevision;
    acceptedAudit: CampaignAuditEvent;
    rejectedAudit: CampaignAuditEvent;
  }): Promise<CampaignCommandStoreResult>;
  rejectCommand(input: {
    command: CampaignCommandKey;
    audit: CampaignAuditEvent;
  }): Promise<CampaignCommandStoreResult>;
  acceptTestCommand(input: {
    command: CampaignCommandKey;
    campaign: Campaign;
    revision: CampaignRevision;
    audit: CampaignAuditEvent;
  }): Promise<CampaignCommandStoreResult>;
  acceptTestReceiptConfirmation(input: {
    command: CampaignCommandKey;
    campaign: Campaign;
    revision: CampaignRevision;
    audit: CampaignAuditEvent;
    conflictAudit: CampaignAuditEvent;
    staleAudit: CampaignAuditEvent;
    authorityAudit: CampaignAuditEvent;
    confirmation: CampaignTestReceiptConfirmationRecord;
  }): Promise<CampaignCommandStoreResult>;
  recordAudit(event: CampaignAuditEvent): Promise<void>;
}

export type CampaignApplication = Readonly<{
  commands: Readonly<{
    /**
     * `language`, when given, must be the default language: a new campaign
     * needs its default text first (`campaign_language_not_default`).
     */
    createStandalone(input: {
      actor: CampaignActor;
      requestId: string;
      input: CampaignEditableInput;
      language?: string;
    }): Promise<
      Readonly<{
        campaign: Campaign;
        revision: CampaignRevision;
        replayed: boolean;
      }>
    >;
    createFromPost(input: {
      actor: CampaignActor;
      requestId: string;
      sourcePostRevisionId: string;
    }): Promise<
      Readonly<{
        campaign: Campaign;
        revision: CampaignRevision;
        replayed: boolean;
      }>
    >;
    /**
     * Without `language`, or with the default language, the edit writes the
     * default text and keeps every translation. With another language, it
     * writes that language's text as translations; the fields every
     * language shares must stay as they are (`campaign_shared_field_changed`).
     */
    edit(input: {
      actor: CampaignActor;
      requestId: string;
      campaignId: CampaignId;
      expectedVersion: number;
      input: CampaignEditableInput;
      language?: string;
    }): Promise<
      Readonly<{
        campaign: Campaign;
        revision: CampaignRevision;
        replayed: boolean;
      }>
    >;
    recordRejectedCommand(input: {
      actor: CampaignActor;
      requestId: string;
      reason: string;
      command: unknown;
      targetId?: string;
      beforeState?: string | null;
      action?: CampaignAuditEvent["action"];
      commandName?: CampaignCommandName;
    }): Promise<void>;
    replayTestCommand(input: {
      actor: CampaignActor;
      requestId: string;
      command: unknown;
      targetId: string;
      commandName?:
        | "campaign.request_test"
        | "campaign.confirm_test_receipt";
    }): Promise<
      Readonly<{ campaign: Campaign; revision: CampaignRevision }> | null
    >;
    recordAcceptedTestCommand(input: {
      actor: CampaignActor;
      requestId: string;
      command: unknown;
      campaign: Campaign;
      revision: CampaignRevision;
      beforeState: string;
      afterState: string;
      targetId?: string;
      commandName?:
        | "campaign.request_test"
        | "campaign.confirm_test_receipt";
    }): Promise<void>;
    recordAcceptedTestReceiptConfirmation(input: {
      actor: CampaignActor;
      requestId: string;
      command: unknown;
      campaign: Campaign;
      revision: CampaignRevision;
      beforeState: string;
      afterState: string;
      targetId: string;
      confirmation: CampaignTestReceiptConfirmationRecord;
    }): Promise<void>;
  }>;
  queries: Readonly<{
    getCampaign(input: {
      actor: CampaignActor;
      campaignId: CampaignId;
    }): Promise<Campaign>;
    getRevision(input: {
      actor: CampaignActor;
      campaignId: CampaignId;
      revisionNumber: number;
    }): Promise<CampaignRevision>;
    render(input: {
      actor: CampaignActor;
      campaignId: CampaignId;
      revisionNumber?: number;
    }): Promise<RenderedCampaign>;
    listCampaigns(input: {
      actor: CampaignActor;
    }): Promise<
      ReadonlyArray<Readonly<{ campaign: Campaign; revision: CampaignRevision }>>
    >;
  }>;
}>;

export type CampaignApplicationDependencies = Readonly<{
  siteId: SiteId;
  store: CampaignStore;
  authorize(
    actor: CampaignActor,
    capability: "campaign.author",
  ): Promise<CampaignAuthor>;
  identifyActor(actor: CampaignActor): string;
  findPostRevision(
    siteId: SiteId,
    revisionId: string,
  ): Promise<BlogPost | null>;
  resolveAudience(
    definition: CampaignAudienceDefinition,
  ): Promise<CampaignAudienceCount>;
  /**
   * The published Site Definition. Its languages decide the languages a new
   * revision is written for, and a derived campaign reads its blog addresses.
   */
  readPublishedSite(): Promise<SiteDefinition>;
  /**
   * The fixed words of a campaign email in one language, from the product
   * string catalogue (ADR-0060).
   */
  campaignStrings(language: string): CampaignStrings;
  /**
   * The sender details and compliance footer this installation has set, or the
   * typed value that says they are absent. While they are absent, creating and
   * editing a campaign are refused; reading one still works.
   */
  channelConfiguration: CampaignChannelConfigurationState;
  /**
   * The site's public address, used to make a post share image absolute when a
   * campaign is derived from that post. Empty when the installation has not set
   * one, and a path share image is then dropped rather than sent broken.
   */
  siteCanonicalOrigin: string;
  rendererVersion: string;
  schemaVersion: SiteDefinition["schemaVersion"];
  clock?: () => Date;
  createId?: (kind: "campaign" | "campaign_revision" | "audit") => string;
}>;

export class CampaignNotFoundError extends Error {
  constructor() {
    super("campaign_not_found");
    this.name = "CampaignNotFoundError";
  }
}

export class CampaignConflictError extends Error {
  constructor() {
    super("campaign_revision_conflict");
    this.name = "CampaignConflictError";
  }
}

export class CampaignValidationError extends Error {
  constructor(code = "campaign_schema_invalid") {
    super(code);
    this.name = "CampaignValidationError";
  }
}

/** True for a CampaignValidationError from any module copy (ADR-0067). */
export const isCampaignValidationError = brandErrorClass(
  CampaignValidationError,
  "CampaignValidationError",
);

export class CampaignIdempotencyError extends Error {
  readonly code:
    | "campaign_idempotency_key_invalid"
    | "campaign_idempotency_key_reused";

  constructor(code: CampaignIdempotencyError["code"]) {
    super(code);
    this.name = "CampaignIdempotencyError";
    this.code = code;
  }
}

/** True for a CampaignIdempotencyError from any module copy (ADR-0067). */
export const isCampaignIdempotencyError = brandErrorClass(
  CampaignIdempotencyError,
  "CampaignIdempotencyError",
);

export type NewsletterUnsubscribeResolution = Readonly<{
  identityKey: string;
  providerEventId: string;
}>;

export interface NewsletterUnsubscribeAdapter {
  readonly unsubscribePlaceholder: string;
  createUnsubscribeUrl(input: {
    identityKey: string;
    expiresAt: string;
  }): Promise<string>;
  consumeUnsubscribeToken(token: string):
    Promise<NewsletterUnsubscribeResolution>;
}
