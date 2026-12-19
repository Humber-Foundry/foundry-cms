import type { SiteId } from "@humber-foundry/site-definition";

import {
  hmacSha256CanonicalJson,
  sha256CanonicalJson,
} from "./deterministic-hash";
import { AccessDeniedError } from "./human-access";
import {
  campaignLinkCannotOpenReason,
  campaignRevisionHasLinkThatCannotOpen,
  renderCampaignRevision,
} from "./campaign-renderer";
import {
  campaignSenderDetailsNotConfiguredReason,
  refuseCommandsExcept,
  type CampaignChannelConfigurationState,
} from "./campaign-channel-state";
import {
  CampaignIdempotencyError,
  isCampaignIdempotencyError,
  CampaignNotFoundError,
  CampaignValidationError,
  isCampaignValidationError,
  isCampaignRequestId,
  type Campaign,
  type CampaignActor,
  type CampaignAuthor,
  type CampaignId,
  type CampaignRevision,
  type CampaignRevisionId,
  type CampaignStore,
  type CampaignTestReceiptConfirmationRecord,
  type RenderedCampaign,
} from "./campaign-types";

const fingerprintPattern = /^[a-f0-9]{64}$/u;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export type NewsletterDeliveryCapabilities = Readonly<{
  provider: string;
  configurationFingerprint: string;
  senderConfigurationFingerprints: Readonly<Record<string, string>>;
  apiTestDelivery: "supported" | "unsupported";
  explicitRecipients: "supported" | "unsupported";
  ambiguousOutcomeReconciliation: "supported" | "unsupported";
  plainTextArtifact: "supported" | "unsupported";
}>;

export type NewsletterDeliveryHealth = Readonly<{
  state: "healthy" | "degraded" | "unavailable";
  credential: "verified" | "invalid" | "unknown";
  senderIdentity: "verified" | "invalid" | "unknown";
}>;

export type NewsletterTestRecipient = Readonly<{
  id: string;
  address: string;
}>;

export type CampaignTestDeliveryBinding = Readonly<{
  campaignId: CampaignId;
  campaignRevisionId: CampaignRevisionId;
  campaignFingerprint: string;
  htmlFingerprint: string;
  textFingerprint: string;
  senderFingerprint: string;
  audienceDefinitionFingerprint: string;
  complianceFingerprint: string;
  providerConfigurationFingerprint: string;
  recipientSetFingerprint: string;
}>;

export type NewsletterTestRequest = Readonly<{
  executionId: string;
  providerCampaignId: string | null;
  foundrySendProof: string | null;
  renderedCampaign: RenderedCampaign;
  subject: string;
  previewText: string;
  senderIdentityId: string;
  recipients: ReadonlyArray<NewsletterTestRecipient>;
  binding: CampaignTestDeliveryBinding;
}>;

export type NewsletterTestAmbiguityCode = "provider_rate_limited";

export type NewsletterTestRejectionCode =
  | "foundry_send_proof_invalid"
  | "provider_campaign_create_rejected"
  | "provider_campaign_fingerprint_mismatch"
  | "provider_campaign_not_found"
  | "provider_sender_unmapped"
  | "provider_test_definitively_not_delivered"
  | "provider_test_rejected"
  | "provider_unavailable";

export type CampaignTestDeliveryFailureCode =
  | NewsletterTestAmbiguityCode
  | NewsletterTestRejectionCode
  | "campaign_revision_changed"
  | "provider_test_daily_recipient_limit"
  | "test_recipient_binding_changed"
  | "test_recipient_forbidden";

export type NewsletterTestOutcome =
  | Readonly<{
      outcome: "accepted";
      providerCampaignId: string;
      providerMessageId: string;
      foundrySendProof: string;
      providerReceipt: Readonly<{
        version: "foundry.newsletter-test-provider-receipt.v1";
        provider: string;
        messageId: string;
      }>;
    }>
  | Readonly<{
      outcome: "ambiguous";
      providerCampaignId?: string;
      foundrySendProof?: string;
      code?: NewsletterTestAmbiguityCode;
    }>
  | Readonly<{ outcome: "rejected"; code: NewsletterTestRejectionCode }>;

export type NewsletterTestReconciliation =
  | NewsletterTestOutcome
  | Readonly<{ outcome: "not_sent"; providerCampaignId: string }>
  | Readonly<{ outcome: "not_found" }>;

export type NewsletterTestPreparation =
  | Readonly<{
      outcome: "prepared";
      providerCampaignId: string;
      foundrySendProof: string;
    }>
  | Readonly<{
      outcome: "ambiguous";
      providerCampaignId?: string;
      code?: NewsletterTestAmbiguityCode;
    }>
  | Readonly<{ outcome: "rejected"; code: NewsletterTestRejectionCode }>;

export interface NewsletterDeliveryAdapter {
  capabilities(): Promise<NewsletterDeliveryCapabilities>;
  health(): Promise<NewsletterDeliveryHealth>;
  prepareTest(
    input: NewsletterTestRequest,
  ): Promise<NewsletterTestPreparation>;
  sendTest(input: NewsletterTestRequest): Promise<NewsletterTestOutcome>;
  reconcileTest(input: {
    request: NewsletterTestRequest;
    providerCampaignId: string | null;
  }): Promise<NewsletterTestReconciliation>;
}

export type CampaignTestDeliveryEvidence =
  CampaignTestDeliveryBinding &
  Readonly<{
    executionId: string;
    providerCampaignId: string;
    providerMessageId: string;
    providerReceiptHash: string;
    acceptedAt: string;
  }>;

export type CampaignTestReceiptConfirmation =
  CampaignTestReceiptConfirmationRecord;

export type NewsletterProviderOwnershipEvidence = Readonly<{
  classification: "evaluation" | "client_owned";
  evidenceId: string;
  accountScopeFingerprint: string;
  verifiedAt: string;
}>;

export type CampaignTestDeliveryOperation = Readonly<{
  executionId: string;
  siteId: SiteId;
  actorId: string;
  requestId: string;
  campaignId: CampaignId;
  campaignRevisionId: CampaignRevisionId;
  binding: CampaignTestDeliveryBinding;
  recipientIds: ReadonlyArray<string>;
  state:
    | "pending"
    | "attempting"
    | "ambiguous"
    | "accepted"
    | "failed"
    | "cancelled";
  attemptNumber: number;
  attemptLeaseUntil: string | null;
  providerCampaignId: string | null;
  providerMessageId: string | null;
  foundrySendProof: string | null;
  failureCode: CampaignTestDeliveryFailureCode | null;
  evidence: CampaignTestDeliveryEvidence | null;
  createdAt: string;
  updatedAt: string;
}>;

export interface CampaignTestDeliveryStore {
  findByRequest(input: {
    siteId: SiteId;
    actorId: string;
    requestId: string;
  }): Promise<CampaignTestDeliveryOperation | null>;
  findByExecution(input: {
    siteId: SiteId;
    executionId: string;
  }): Promise<CampaignTestDeliveryOperation | null>;
  claim(operation: CampaignTestDeliveryOperation):
    Promise<CampaignTestDeliveryOperation>;
  beginAttempt(input: {
    operation: CampaignTestDeliveryOperation;
    now: string;
    leaseUntil: string;
  }): Promise<CampaignTestDeliveryOperation | null>;
  renewAttemptLease(input: {
    operation: CampaignTestDeliveryOperation;
    now: string;
    leaseUntil: string;
  }): Promise<CampaignTestDeliveryOperation | null>;
  record(operation: CampaignTestDeliveryOperation):
    Promise<CampaignTestDeliveryOperation>;
  findLatestAccepted(input: {
    siteId: SiteId;
    campaignId: CampaignId;
  }): Promise<CampaignTestDeliveryOperation | null>;
  findReceiptConfirmation(input: {
    siteId: SiteId;
    executionId: string;
  }): Promise<CampaignTestReceiptConfirmation | null>;
  reserveDailyRecipientBudget(input: {
    accountScopeFingerprint: string;
    executionId: string;
    attemptNumber: number;
    recipientCount: number;
    budgetDay: string;
    reservedAt: string;
  }): Promise<boolean>;
  cancelForCampaignEdit(input: {
    siteId: SiteId;
    campaignId: CampaignId;
    retainedRevisionId: CampaignRevisionId;
    cancelledAt: string;
  }): Promise<boolean>;
}

export const maximumCampaignTestRecipients = 5;

/**
 * The most messages one test may send. A test sends every language's email
 * to each test recipient, so this counts recipients × languages. It is the
 * same number as the recipient limit, so a campaign in one language tests
 * exactly as before (ADR-0071). The stored budget row counts messages.
 */
export const maximumCampaignTestMessages = maximumCampaignTestRecipients;

/** How many people one test can go to when the email has `languageCount` languages. */
export function campaignTestRecipientLimit(languageCount: number): number {
  return Math.floor(maximumCampaignTestMessages / Math.max(1, languageCount));
}
export const maximumCampaignTestsPerRevisionWindow = 5;
export const campaignTestRateLimitWindowMs = 60 * 60 * 1_000;
export const maximumProviderTestRecipientsPerDay = 50;

export type CampaignTestDeliveryApplication = Readonly<{
  commands: Readonly<{
    requestTest(input: {
      actor: CampaignActor;
      requestId: string;
      campaignId: CampaignId;
      testRecipientIds: ReadonlyArray<string>;
    }): Promise<CampaignTestDeliveryOperation>;
    confirmReceipt(input: {
      actor: CampaignActor;
      requestId: string;
      executionId: string;
    }): Promise<CampaignTestReceiptConfirmation>;
  }>;
  queries: Readonly<{
    currentEvidence(input: {
      actor: CampaignActor;
      campaignId: CampaignId;
    }): Promise<CampaignTestDeliveryEvidence | null>;
    readiness(input: {
      actor: CampaignActor;
      campaignId: CampaignId;
    }): Promise<
      Readonly<{
        state:
          | "evaluation_only"
          | "provider_unhealthy"
          | "live_test_required"
          | "owner_confirmation_required"
          | "ready";
        testDeliveryReady: boolean;
        provider: string;
        configurationFingerprint: string;
        acceptedAt?: string;
        ownershipEvidenceId: string;
      }>
    >;
  }>;
}>;

function assertCapabilities(
  capabilities: NewsletterDeliveryCapabilities,
): void {
  if (!fingerprintPattern.test(capabilities.configurationFingerprint)) {
    throw new CampaignValidationError(
      "provider_configuration_fingerprint_invalid",
    );
  }
  if (capabilities.apiTestDelivery !== "supported") {
    throw new CampaignValidationError("provider_test_delivery_unsupported");
  }
  if (capabilities.explicitRecipients !== "supported") {
    throw new CampaignValidationError("provider_test_recipients_unsupported");
  }
  if (capabilities.ambiguousOutcomeReconciliation !== "supported") {
    throw new CampaignValidationError(
      "provider_test_reconciliation_unsupported",
    );
  }
}

function assertRecipientIds(ids: ReadonlyArray<string>): void {
  if (
    ids.length === 0 ||
    ids.length > maximumCampaignTestRecipients ||
    new Set(ids).size !== ids.length ||
    ids.some(
      (id) =>
        id.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9:._-]*$/u.test(id),
    )
  ) {
    throw new CampaignValidationError("test_recipient_forbidden");
  }
}

function assertResolvedRecipients(
  requestedIds: ReadonlyArray<string>,
  recipients: ReadonlyArray<NewsletterTestRecipient>,
): void {
  if (
    recipients.length !== requestedIds.length ||
    recipients.some(
      (recipient, index) =>
        recipient.id !== requestedIds[index] ||
        typeof recipient.address !== "string" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(recipient.address),
    )
  ) {
    throw new CampaignValidationError("test_recipient_forbidden");
  }
  const normalizedAddresses = recipients.map((recipient) =>
    recipient.address.trim().toLowerCase()
  );
  if (new Set(normalizedAddresses).size !== normalizedAddresses.length) {
    throw new CampaignValidationError("test_recipient_forbidden");
  }
}

async function bindingFor({
  revision,
  rendered,
  providerConfigurationFingerprint,
  senderConfigurationFingerprint,
  recipientFingerprintKey,
  recipients,
}: {
  revision: CampaignRevision;
  rendered: RenderedCampaign;
  providerConfigurationFingerprint: string;
  senderConfigurationFingerprint: string;
  recipientFingerprintKey: string;
  recipients: ReadonlyArray<NewsletterTestRecipient>;
}): Promise<CampaignTestDeliveryBinding> {
  const [
    senderFingerprint,
    audienceDefinitionFingerprint,
    complianceFingerprint,
    recipientSetFingerprint,
  ] = await Promise.all([
    sha256CanonicalJson({
      version: "foundry.campaign-test-sender.v2",
      senderIdentityId: revision.senderIdentityId,
      senderConfigurationFingerprint,
    }),
    sha256CanonicalJson({
      version: "foundry.campaign-test-audience.v1",
      audienceDefinition: revision.audienceDefinition,
    }),
    sha256CanonicalJson({
      version: "foundry.campaign-test-compliance.v1",
      complianceFooter: revision.complianceFooter,
    }),
    hmacSha256CanonicalJson(recipientFingerprintKey, {
      version: "foundry.campaign-test-recipients.v3",
      recipients: recipients.map((recipient) => ({
        id: recipient.id,
        address: recipient.address.trim().toLowerCase(),
      })),
    }),
  ]);
  return Object.freeze({
    campaignId: revision.campaignId,
    campaignRevisionId: revision.id,
    campaignFingerprint: rendered.campaignFingerprint,
    htmlFingerprint: rendered.html.fingerprint,
    textFingerprint: rendered.text.fingerprint,
    senderFingerprint,
    audienceDefinitionFingerprint,
    complianceFingerprint,
    providerConfigurationFingerprint,
    recipientSetFingerprint,
  });
}

function sameBinding(
  left: CampaignTestDeliveryBinding,
  right: CampaignTestDeliveryBinding,
): boolean {
  return Object.keys(left).every(
    (key) =>
      left[key as keyof CampaignTestDeliveryBinding] ===
      right[key as keyof CampaignTestDeliveryBinding],
  );
}

function testRejectionAuditState(reason: string) {
  if (reason === "capability_not_authorized") {
    return JSON.stringify({
      current: { authorization: "denied" },
      required: { capability: "campaign.author" },
    });
  }
  if (reason === "provider_unhealthy") {
    return JSON.stringify({
      current: { providerReadiness: "not_healthy" },
      required: {
        providerHealth: "healthy",
        credential: "verified",
        senderIdentity: "verified",
      },
    });
  }
  if (
    reason.startsWith("provider_test_") ||
    reason.startsWith("provider_configuration_")
  ) {
    return JSON.stringify({
      current: { providerCapabilities: "unsupported_or_mismatched" },
      required: {
        apiTestDelivery: "supported",
        explicitRecipients: "supported",
        ambiguousOutcomeReconciliation: "supported",
      },
    });
  }
  if (reason.startsWith("provider_")) {
    return JSON.stringify({
      current: { providerDelivery: reason },
      required: { providerDelivery: "accepted_or_safely_reconciled" },
    });
  }
  if (reason === "test_recipient_forbidden") {
    return JSON.stringify({
      current: { recipientConfiguration: "not_allowed" },
      required: { recipientConfiguration: "configured_identity" },
    });
  }
  if (reason === "campaign_not_found") {
    return JSON.stringify({
      current: { campaign: "not_found" },
      required: { campaign: "current_revision_exists" },
    });
  }
  if (reason.startsWith("campaign_idempotency_")) {
    return JSON.stringify({
      current: { requestIdentity: "invalid_or_conflicting" },
      required: { requestIdentity: "valid_and_unique" },
    });
  }
  return JSON.stringify({
    current: { testDelivery: "rejected", reason },
    required: { testDelivery: "eligible" },
  });
}

function validateProviderText(value: string, code: string): string {
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 500 ||
    !/^[A-Za-z0-9:._-]+$/u.test(normalized)
  ) {
    throw new CampaignValidationError(code);
  }
  return normalized;
}

function validateProviderMessageId(value: string): string {
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 512 ||
    !/^[\x21-\x7e]+$/u.test(normalized)
  ) {
    throw new CampaignValidationError("provider_message_id_invalid");
  }
  return normalized;
}

function validateFingerprint(value: string, code: string): string {
  if (!fingerprintPattern.test(value)) {
    throw new CampaignValidationError(code);
  }
  return value;
}

async function acceptedOperation(
  operation: CampaignTestDeliveryOperation,
  outcome: Extract<NewsletterTestOutcome, { outcome: "accepted" }>,
  timestamp: string,
): Promise<CampaignTestDeliveryOperation> {
  const providerCampaignId = validateProviderText(
    outcome.providerCampaignId,
    "provider_campaign_id_invalid",
  );
  const foundrySendProof = validateFingerprint(
    outcome.foundrySendProof,
    "foundry_send_proof_invalid",
  );
  const providerMessageId =
    validateProviderMessageId(outcome.providerMessageId);
  const receiptProvider = validateProviderText(
    outcome.providerReceipt.provider,
    "provider_receipt_invalid",
  );
  if (
    operation.providerCampaignId !== providerCampaignId ||
    operation.foundrySendProof !== foundrySendProof ||
    outcome.providerReceipt.version !==
      "foundry.newsletter-test-provider-receipt.v1" ||
    outcome.providerReceipt.messageId !== providerMessageId
  ) {
    throw new CampaignValidationError(
      "provider_test_acceptance_binding_mismatch",
    );
  }
  const providerReceiptHash = await sha256CanonicalJson({
    version: "foundry.newsletter-test-provider-receipt.v1",
    provider: receiptProvider,
    messageId: providerMessageId,
  });
  const evidence = Object.freeze({
    ...operation.binding,
    executionId: operation.executionId,
    providerCampaignId,
    providerMessageId,
    providerReceiptHash,
    acceptedAt: timestamp,
  });
  return Object.freeze({
    ...operation,
    state: "accepted" as const,
    attemptLeaseUntil: null,
    providerCampaignId,
    providerMessageId,
    failureCode: null,
    evidence,
    updatedAt: timestamp,
  });
}

function matchesPreparedAcceptance(
  operation: CampaignTestDeliveryOperation,
  outcome: Extract<NewsletterTestOutcome, { outcome: "accepted" }>,
) {
  return (
    operation.providerCampaignId !== null &&
    operation.foundrySendProof !== null &&
    outcome.providerCampaignId.trim() === operation.providerCampaignId &&
    outcome.foundrySendProof === operation.foundrySendProof
  );
}

/**
 * The test-delivery commands that still work while the installation has not
 * set its sender details and compliance footer.
 *
 * The list is empty. A test is a real email and confirming a test receipt
 * records that one arrived, so neither can be honest while the footer cannot
 * be built. The list is written out anyway, for the same reason as the bulk
 * one: it names what stays, so a command added later is refused until someone
 * allows it here deliberately.
 *
 * The `queries` are untouched. Reading grants nothing, and the Newsletter
 * screen needs them to explain where a campaign has got to.
 */
const testCommandsAllowedWithoutSenderDetails = Object.freeze(
  [] as const,
) satisfies ReadonlyArray<keyof CampaignTestDeliveryApplication["commands"]>;

/**
 * Refuse every test-delivery command with one named reason.
 *
 * The `queries` are untouched. Reading grants nothing, and the Newsletter
 * screen needs them to explain where a campaign has got to.
 */
function withoutSenderDetails(
  application: CampaignTestDeliveryApplication,
): CampaignTestDeliveryApplication {
  return Object.freeze({
    commands: refuseCommandsExcept(
      application.commands,
      testCommandsAllowedWithoutSenderDetails,
      () =>
        new CampaignValidationError(campaignSenderDetailsNotConfiguredReason),
    ),
    queries: application.queries,
  });
}

export function createCampaignTestDeliveryApplication({
  siteId,
  campaignStore,
  store,
  adapter,
  channelConfiguration,
  authorize,
  identifyActor,
  resolveAudience,
  resolveTestRecipients,
  providerOwnershipEvidence,
  recipientFingerprintKey,
  activeRendererVersion,
  replayTestCommand,
  recordAcceptedTestCommand,
  recordAcceptedTestReceiptConfirmation,
  recordRejectedCommand,
  clock = () => new Date(),
  createExecutionId = () => crypto.randomUUID(),
}: {
  siteId: SiteId;
  campaignStore: CampaignStore;
  store: CampaignTestDeliveryStore;
  adapter: NewsletterDeliveryAdapter;
  /**
   * The sender details and compliance footer this installation has set, or the
   * typed value that says they are absent. A test is a real email, so while
   * they are absent every test request is refused with one named reason.
   */
  channelConfiguration: CampaignChannelConfigurationState;
  authorize(
    actor: CampaignActor,
    capability: "campaign.author" | "campaign.test.confirm",
  ): Promise<CampaignAuthor>;
  identifyActor(actor: CampaignActor): string;
  resolveAudience(
    definition: CampaignRevision["audienceDefinition"],
  ): Promise<Readonly<{ eligibleSubscriberCount: number }>>;
  resolveTestRecipients(
    recipientIds: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<NewsletterTestRecipient>>;
  providerOwnershipEvidence: NewsletterProviderOwnershipEvidence;
  recipientFingerprintKey: string;
  activeRendererVersion(): string;
  replayTestCommand?(input: {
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
  recordAcceptedTestCommand?(input: {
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
    confirmation: CampaignTestReceiptConfirmation;
  }): Promise<void>;
  recordRejectedCommand?(input: {
    actor: CampaignActor;
    requestId: string;
    reason: string;
    command: unknown;
    targetId: string;
    beforeState: string;
    commandName?:
      | "campaign.request_test"
      | "campaign.confirm_test_receipt";
  }): Promise<void>;
  clock?: () => Date;
  createExecutionId?: () => string;
}): CampaignTestDeliveryApplication {
  if (recipientFingerprintKey.length < 32) {
    throw new CampaignValidationError("recipient_fingerprint_key_invalid");
  }
  if (
    !fingerprintPattern.test(
      providerOwnershipEvidence.accountScopeFingerprint,
    ) ||
    providerOwnershipEvidence.evidenceId.length === 0 ||
    providerOwnershipEvidence.evidenceId.length > 200 ||
    !/^[A-Za-z0-9:._-]+$/u.test(providerOwnershipEvidence.evidenceId) ||
    Number.isNaN(Date.parse(providerOwnershipEvidence.verifiedAt))
  ) {
    throw new CampaignValidationError("provider_ownership_evidence_invalid");
  }
  async function currentCampaignRevision(campaignId: CampaignId) {
    const campaign = await campaignStore.findCampaign({ siteId, campaignId });
    if (campaign === null) throw new CampaignNotFoundError();
    const revision = await campaignStore.findRevision({
      siteId,
      campaignId,
      revisionNumber: campaign.version,
    });
    if (revision === null) throw new CampaignNotFoundError();
    const rendererVersion = activeRendererVersion();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(rendererVersion)) {
      throw new CampaignValidationError("campaign_renderer_commit_invalid");
    }
    if (revision.rendererVersion !== rendererVersion) {
      throw new CampaignValidationError("campaign_renderer_mismatch");
    }
    return { campaign, revision };
  }

  async function recordOperation(
    operation: CampaignTestDeliveryOperation,
  ): Promise<CampaignTestDeliveryOperation> {
    try {
      return await store.record(operation);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/^(campaign_)?test_delivery_state_conflict$/u.test(error.message)
      ) {
        throw error;
      }
      const current = await store.findByRequest({
        siteId: operation.siteId,
        actorId: operation.actorId,
        requestId: operation.requestId,
      });
      if (
        current !== null &&
        (current.state === "accepted" ||
          current.state === "failed" ||
          current.state === "cancelled" ||
          current.attemptNumber !== operation.attemptNumber ||
          current.updatedAt !== operation.updatedAt)
      ) {
        return current;
      }
      throw error;
    }
  }

  async function executeRequestTest(
    {
      actor,
      requestId,
      campaignId,
      testRecipientIds,
    }: {
      actor: CampaignActor;
      requestId: string;
      campaignId: CampaignId;
      testRecipientIds: ReadonlyArray<string>;
    },
    commandState: { accepted: boolean },
  ) {
    await authorize(actor, "campaign.author");
    if (!isCampaignRequestId(requestId)) {
      throw new CampaignIdempotencyError("campaign_idempotency_key_invalid");
    }
    assertRecipientIds(testRecipientIds);
    const actorId = identifyActor(actor);
    const command = {
      action: "request_test",
      campaignId,
      testRecipientIds,
    } as const;
    const replayedCommand = (
      await replayTestCommand?.({
        actor,
        requestId,
        command,
        targetId: campaignId,
      })
    ) ?? null;
    commandState.accepted = replayedCommand !== null;
    const existing = await store.findByRequest({
      siteId,
      actorId,
      requestId,
    });
    if (
      replayedCommand !== null &&
      (existing?.state === "accepted" ||
        existing?.state === "failed" ||
        existing?.state === "cancelled")
    ) {
      return existing;
    }
    const current = await currentCampaignRevision(campaignId);
    if (
      existing !== null &&
      existing.campaignRevisionId !== current.revision.id
    ) {
      commandState.accepted = replayedCommand !== null;
      return recordOperation(
        Object.freeze({
          ...existing,
          state: "cancelled" as const,
          attemptLeaseUntil: null,
          failureCode: "campaign_revision_changed",
          updatedAt: clock().toISOString(),
        }),
      );
    }
    const { campaign, revision } = current;
    // A revision saved before #304 can hold a link that starts with `/`. It
    // cannot open in an email (ADR-0071). A new test is refused before
    // anything is stored, reserved or sent. A test that started before this
    // check still reconciles below, and is refused only before a new
    // provider request.
    const linkCannotOpen = campaignRevisionHasLinkThatCannotOpen(revision);
    if (linkCannotOpen && existing === null) {
      throw new CampaignValidationError(campaignLinkCannotOpenReason);
    }
    const capabilities = await adapter.capabilities();
    assertCapabilities(capabilities);
    const senderConfigurationFingerprint =
      capabilities.senderConfigurationFingerprints[
        revision.senderIdentityId
      ];
    if (
      senderConfigurationFingerprint === undefined ||
      !fingerprintPattern.test(senderConfigurationFingerprint)
    ) {
      throw new CampaignValidationError(
        "provider_sender_configuration_invalid",
      );
    }
    const health = await adapter.health();
    if (
      health.state !== "healthy" ||
      health.credential !== "verified" ||
      health.senderIdentity !== "verified"
    ) {
      throw new CampaignValidationError("provider_unhealthy");
    }
    const audience = await resolveAudience(revision.audienceDefinition);
    const rendered = await renderCampaignRevision(
      revision,
      audience.eligibleSubscriberCount,
    );
    // Every language goes to each test recipient. A test that does not fit
    // is refused whole, before anything is reserved or sent.
    if (
      testRecipientIds.length >
        campaignTestRecipientLimit(rendered.languages.length)
    ) {
      throw new CampaignValidationError("test_recipient_language_limit");
    }
    let configuredRecipients =
      await resolveTestRecipients(testRecipientIds);
    assertResolvedRecipients(testRecipientIds, configuredRecipients);
    const binding = await bindingFor({
      revision,
      rendered,
      providerConfigurationFingerprint:
        capabilities.configurationFingerprint,
      senderConfigurationFingerprint,
      recipientFingerprintKey,
      recipients: configuredRecipients,
    });
    let operation: CampaignTestDeliveryOperation;
    let newlyClaimed = false;
    if (existing === null) {
      const executionId = createExecutionId();
      if (!uuidPattern.test(executionId)) {
        throw new CampaignValidationError("test_execution_id_invalid");
      }
      const timestamp = clock().toISOString();
      operation = await store.claim(
        Object.freeze({
          executionId,
          siteId,
          actorId,
          requestId,
          campaignId,
          campaignRevisionId: revision.id,
          binding,
          recipientIds: Object.freeze([...testRecipientIds]),
          state: "pending" as const,
          attemptNumber: 0,
          attemptLeaseUntil: null,
          providerCampaignId: null,
          providerMessageId: null,
          foundrySendProof: null,
          failureCode: null,
          evidence: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      );
      newlyClaimed = operation.executionId === executionId;
    } else {
      operation = existing;
    }
    if (
      operation.campaignId !== campaignId ||
      !sameBinding(operation.binding, binding)
    ) {
      throw new CampaignIdempotencyError(
        "campaign_idempotency_key_reused",
      );
    }
    await recordAcceptedTestCommand?.({
      actor,
      requestId,
      command,
      campaign,
      revision,
      beforeState: JSON.stringify({
        current: {
          testDelivery:
            existing === null ? "not_started" : existing.state,
        },
        required: { testDelivery: "eligible" },
      }),
      afterState: JSON.stringify({
        executionId: operation.executionId,
        campaignRevisionId: operation.campaignRevisionId,
        state: operation.state,
        campaignFingerprint: operation.binding.campaignFingerprint,
        providerConfigurationFingerprint:
          operation.binding.providerConfigurationFingerprint,
        recipientSetFingerprint:
          operation.binding.recipientSetFingerprint,
      }),
    });
    commandState.accepted = true;
    if (
      operation.state === "accepted" ||
      operation.state === "failed" ||
      operation.state === "cancelled"
    ) {
      return operation;
    }
    const now = clock().toISOString();
    const attemptExpired =
      operation.state === "attempting" &&
      operation.attemptLeaseUntil !== null &&
      operation.attemptLeaseUntil <= now;
    const safelyRestartablePreWriteState =
      (attemptExpired || operation.state === "ambiguous") &&
      operation.providerCampaignId === null &&
      operation.foundrySendProof === null;
    if (
      !newlyClaimed &&
      (operation.state === "ambiguous" || attemptExpired) &&
      !safelyRestartablePreWriteState
    ) {
      const reconciled = await adapter.reconcileTest({
        request: {
          executionId: operation.executionId,
          providerCampaignId: operation.providerCampaignId,
          foundrySendProof: operation.foundrySendProof,
          renderedCampaign: rendered,
          subject: revision.subject,
          previewText: revision.previewText,
          senderIdentityId: revision.senderIdentityId,
          recipients: configuredRecipients,
          binding: operation.binding,
        },
        providerCampaignId: operation.providerCampaignId,
      });
      const postReconcileOperation = await store.findByRequest({
        siteId,
        actorId,
        requestId,
      });
      if (
        postReconcileOperation !== null &&
        (postReconcileOperation.state === "accepted" ||
          postReconcileOperation.state === "failed" ||
          postReconcileOperation.state === "cancelled" ||
          postReconcileOperation.updatedAt !== operation.updatedAt)
      ) {
        return postReconcileOperation;
      }
      if (reconciled.outcome === "accepted") {
        if (!matchesPreparedAcceptance(operation, reconciled)) {
          return recordOperation(
            Object.freeze({
              ...operation,
              state: "ambiguous" as const,
              attemptLeaseUntil: null,
              failureCode: null,
              updatedAt: clock().toISOString(),
            }),
          );
        }
        return recordOperation(
          await acceptedOperation(
            operation,
            reconciled,
            clock().toISOString(),
          ),
        );
      }
      if (reconciled.outcome === "rejected") {
        const reconciledAt = clock();
        const definitivelyNotDelivered =
          reconciled.code ===
            "provider_test_definitively_not_delivered";
        return recordOperation(
          Object.freeze({
            ...operation,
            state: definitivelyNotDelivered
              ? ("failed" as const)
              : ("ambiguous" as const),
            attemptLeaseUntil: definitivelyNotDelivered
              ? null
              : attemptExpired
                ? new Date(
                    reconciledAt.getTime() + 60_000,
                  ).toISOString()
                : null,
            failureCode: reconciled.code,
            updatedAt: reconciledAt.toISOString(),
          }),
        );
      }
      if (attemptExpired) {
        const recoveryStartedAt = clock();
        return recordOperation(
          Object.freeze({
            ...operation,
            state: "ambiguous" as const,
            attemptLeaseUntil: new Date(
              recoveryStartedAt.getTime() + 60_000,
            ).toISOString(),
            providerCampaignId:
              operation.foundrySendProof !== null
                ? operation.providerCampaignId
                : reconciled.outcome === "not_found"
                ? operation.providerCampaignId
                : reconciled.outcome === "not_sent"
                  ? reconciled.providerCampaignId
                  : reconciled.outcome === "ambiguous" &&
                      reconciled.providerCampaignId !== undefined
                    ? validateProviderText(
                        reconciled.providerCampaignId,
                        "provider_campaign_id_invalid",
                      )
                    : operation.providerCampaignId,
            failureCode:
              reconciled.outcome === "ambiguous"
                ? (reconciled.code ?? operation.failureCode)
                : operation.failureCode,
            updatedAt: recoveryStartedAt.toISOString(),
          }),
        );
      }
      if (
        operation.state === "ambiguous" &&
        operation.attemptLeaseUntil !== null &&
        operation.attemptLeaseUntil > now
      ) {
        return operation;
      }
      if (reconciled.outcome === "ambiguous") {
        if (
          reconciled.code === undefined ||
          reconciled.code === operation.failureCode
        ) {
          return operation;
        }
        return recordOperation(
          Object.freeze({
            ...operation,
            failureCode: reconciled.code,
            updatedAt: clock().toISOString(),
          }),
        );
      }
      if (
        reconciled.outcome === "not_sent" &&
        operation.foundrySendProof !== null
      ) {
        return operation;
      }
      if (reconciled.outcome === "not_sent") {
        operation = await recordOperation(
          Object.freeze({
            ...operation,
            state: "ambiguous" as const,
            providerCampaignId: reconciled.providerCampaignId,
            attemptLeaseUntil: null,
            failureCode: null,
            updatedAt: clock().toISOString(),
          }),
        );
      }
      if (
        reconciled.outcome === "not_found" &&
        operation.providerCampaignId !== null
      ) {
        return operation;
      }
    }
    if (operation.state === "attempting" && !attemptExpired) {
      return operation;
    }
    if (linkCannotOpen) {
      throw new CampaignValidationError(campaignLinkCannotOpenReason);
    }
    const attemptStartedAt = clock();
    const attempt = await store.beginAttempt({
      operation,
      now: attemptStartedAt.toISOString(),
      leaseUntil: new Date(
        attemptStartedAt.getTime() + 60_000,
      ).toISOString(),
    });
    if (attempt === null) {
      return (
        await store.findByRequest({ siteId, actorId, requestId })
      )!;
    }
    operation = attempt;
    const latest = await currentCampaignRevision(campaignId);
    if (latest.revision.id !== operation.campaignRevisionId) {
      return recordOperation(
        Object.freeze({
          ...operation,
          state: "cancelled" as const,
          attemptLeaseUntil: null,
          failureCode: "campaign_revision_changed",
          updatedAt: clock().toISOString(),
        }),
      );
    }
    const budgetReserved = await store.reserveDailyRecipientBudget({
      accountScopeFingerprint:
        providerOwnershipEvidence.accountScopeFingerprint,
      executionId: operation.executionId,
      attemptNumber: operation.attemptNumber,
      recipientCount: configuredRecipients.length * rendered.languages.length,
      budgetDay: attemptStartedAt.toISOString().slice(0, 10),
      reservedAt: attemptStartedAt.toISOString(),
    });
    if (!budgetReserved) {
      return recordOperation(
        Object.freeze({
          ...operation,
          state: "failed" as const,
          attemptLeaseUntil: null,
          failureCode: "provider_test_daily_recipient_limit",
          updatedAt: clock().toISOString(),
        }),
      );
    }
    if (
      operation.providerCampaignId === null ||
      operation.foundrySendProof === null
    ) {
      let preparation: NewsletterTestPreparation;
      try {
        preparation = await adapter.prepareTest({
          executionId: operation.executionId,
          providerCampaignId: operation.providerCampaignId,
          foundrySendProof: operation.foundrySendProof,
          renderedCampaign: rendered,
          subject: revision.subject,
          previewText: revision.previewText,
          senderIdentityId: revision.senderIdentityId,
          recipients: configuredRecipients,
          binding: operation.binding,
        });
      } catch {
        preparation = { outcome: "ambiguous" };
      }
      const preparationTimestamp = clock().toISOString();
      if (preparation.outcome === "rejected") {
        return recordOperation(
          Object.freeze({
            ...operation,
            state: "failed" as const,
            attemptLeaseUntil: null,
            failureCode: preparation.code,
            updatedAt: preparationTimestamp,
          }),
        );
      }
      if (preparation.outcome === "ambiguous") {
        return recordOperation(
          Object.freeze({
            ...operation,
            state: "ambiguous" as const,
            attemptLeaseUntil: null,
            providerCampaignId:
              preparation.providerCampaignId === undefined
                ? operation.providerCampaignId
                : validateProviderText(
                    preparation.providerCampaignId,
                    "provider_campaign_id_invalid",
                  ),
            failureCode: preparation.code ?? null,
            updatedAt: preparationTimestamp,
          }),
        );
      }
      operation = await recordOperation(
        Object.freeze({
          ...operation,
          providerCampaignId: validateProviderText(
            preparation.providerCampaignId,
            "provider_campaign_id_invalid",
          ),
          foundrySendProof: validateFingerprint(
            preparation.foundrySendProof,
            "foundry_send_proof_invalid",
          ),
          updatedAt: preparationTimestamp,
        }),
      );
      if (operation.state !== "attempting") return operation;
    }
    const preWriteOperation = await store.findByRequest({
      siteId,
      actorId,
      requestId,
    });
    if (
      preWriteOperation === null ||
      preWriteOperation.state !== "attempting" ||
      preWriteOperation.updatedAt !== operation.updatedAt
    ) {
      return preWriteOperation ?? operation;
    }
    const preWriteRevision = await currentCampaignRevision(campaignId);
    if (preWriteRevision.revision.id !== operation.campaignRevisionId) {
      return recordOperation(
        Object.freeze({
          ...operation,
          state: "cancelled" as const,
          attemptLeaseUntil: null,
          failureCode: "campaign_revision_changed",
          updatedAt: clock().toISOString(),
        }),
      );
    }
    let preWriteRecipients: ReadonlyArray<NewsletterTestRecipient>;
    try {
      preWriteRecipients =
        await resolveTestRecipients(operation.recipientIds);
      assertResolvedRecipients(
        operation.recipientIds,
        preWriteRecipients,
      );
    } catch (error) {
      if (
        isCampaignValidationError(error) &&
        error.message === "test_recipient_forbidden"
      ) {
        return recordOperation(
          Object.freeze({
            ...operation,
            state: "failed" as const,
            attemptLeaseUntil: null,
            failureCode: "test_recipient_forbidden",
            updatedAt: clock().toISOString(),
          }),
        );
      }
      throw error;
    }
    const preWriteBinding = await bindingFor({
      revision: preWriteRevision.revision,
      rendered,
      providerConfigurationFingerprint:
        capabilities.configurationFingerprint,
      senderConfigurationFingerprint,
      recipientFingerprintKey,
      recipients: preWriteRecipients,
    });
    if (!sameBinding(operation.binding, preWriteBinding)) {
      return recordOperation(
        Object.freeze({
          ...operation,
          state: "failed" as const,
          attemptLeaseUntil: null,
          failureCode: "test_recipient_binding_changed",
          updatedAt: clock().toISOString(),
        }),
      );
    }
    configuredRecipients = preWriteRecipients;
    const renewedAt = clock();
    const renewed = await store.renewAttemptLease({
      operation,
      now: renewedAt.toISOString(),
      leaseUntil: new Date(
        renewedAt.getTime() + 60_000,
      ).toISOString(),
    });
    if (renewed === null) {
      return (
        await store.findByRequest({ siteId, actorId, requestId })
      ) ?? operation;
    }
    operation = renewed;
    let outcome: NewsletterTestOutcome;
    try {
      outcome = await adapter.sendTest({
        executionId: operation.executionId,
        providerCampaignId: operation.providerCampaignId,
        foundrySendProof: operation.foundrySendProof,
        renderedCampaign: rendered,
        subject: revision.subject,
        previewText: revision.previewText,
        senderIdentityId: revision.senderIdentityId,
        recipients: configuredRecipients,
        binding: operation.binding,
      });
    } catch {
      outcome = { outcome: "ambiguous" };
    }
    const postWriteOperation = await store.findByRequest({
      siteId,
      actorId,
      requestId,
    });
    if (postWriteOperation?.state === "cancelled") {
      return postWriteOperation;
    }
    const timestamp = clock().toISOString();
    if (outcome.outcome === "accepted") {
      if (!matchesPreparedAcceptance(operation, outcome)) {
        return recordOperation(
          Object.freeze({
            ...operation,
            state: "ambiguous" as const,
            attemptLeaseUntil: null,
            failureCode: null,
            updatedAt: timestamp,
          }),
        );
      }
      return recordOperation(
        await acceptedOperation(operation, outcome, timestamp),
      );
    }
    if (outcome.outcome === "rejected") {
      return recordOperation(
        Object.freeze({
          ...operation,
          state: "failed" as const,
          attemptLeaseUntil: null,
          failureCode: outcome.code,
          updatedAt: timestamp,
        }),
      );
    }
    return recordOperation(
      Object.freeze({
        ...operation,
        state: "ambiguous" as const,
        attemptLeaseUntil: null,
        providerCampaignId:
          operation.providerCampaignId,
        foundrySendProof: operation.foundrySendProof,
        failureCode: outcome.code ?? null,
        updatedAt: timestamp,
      }),
    );
  }

  async function requestTest(
    input: Parameters<typeof executeRequestTest>[0],
  ) {
    const commandState = { accepted: false };
    try {
      return await executeRequestTest(input, commandState);
    } catch (error) {
      if (
        recordRejectedCommand !== undefined &&
        !commandState.accepted &&
        isCampaignRequestId(input.requestId) &&
        (isCampaignValidationError(error) ||
          isCampaignIdempotencyError(error) ||
          error instanceof CampaignNotFoundError ||
          error instanceof AccessDeniedError)
      ) {
        await recordRejectedCommand({
          actor: input.actor,
          requestId: input.requestId,
          reason: error.message,
          command: {
            action: "request_test",
            campaignId: input.campaignId,
            testRecipientIds: input.testRecipientIds,
          },
          targetId: input.campaignId,
          beforeState: testRejectionAuditState(error.message),
        });
      }
      throw error;
    }
  }

  async function currentEvidenceFor(campaignId: CampaignId) {
    const operation = await store.findLatestAccepted({
      siteId,
      campaignId,
    });
    if (
      operation === null ||
      operation.evidence === null ||
      operation.providerCampaignId === null ||
      operation.providerMessageId === null ||
      operation.evidence.providerCampaignId !==
        operation.providerCampaignId ||
      operation.evidence.providerMessageId !==
        operation.providerMessageId ||
      operation.foundrySendProof === null
    ) {
      return null;
    }
    const capabilities = await adapter.capabilities();
    assertCapabilities(capabilities);
    const { revision } = await currentCampaignRevision(campaignId);
    const audience = await resolveAudience(revision.audienceDefinition);
    const rendered = await renderCampaignRevision(
      revision,
      audience.eligibleSubscriberCount,
    );
    let configuredRecipients: ReadonlyArray<NewsletterTestRecipient>;
    try {
      configuredRecipients =
        await resolveTestRecipients(operation.recipientIds);
      assertResolvedRecipients(operation.recipientIds, configuredRecipients);
    } catch (error) {
      if (
        isCampaignValidationError(error) &&
        error.message === "test_recipient_forbidden"
      ) {
        return null;
      }
      throw error;
    }
    const senderConfigurationFingerprint =
      capabilities.senderConfigurationFingerprints[
        revision.senderIdentityId
      ];
    if (
      senderConfigurationFingerprint === undefined ||
      !fingerprintPattern.test(senderConfigurationFingerprint)
    ) {
      return null;
    }
    const currentBinding = await bindingFor({
      revision,
      rendered,
      providerConfigurationFingerprint:
        capabilities.configurationFingerprint,
      senderConfigurationFingerprint,
      recipientFingerprintKey,
      recipients: configuredRecipients,
    });
    return sameBinding(operation.binding, currentBinding)
      ? operation.evidence
      : null;
  }

  async function confirmReceipt({
    actor,
    requestId,
    executionId,
  }: {
    actor: CampaignActor;
    requestId: string;
    executionId: string;
  }) {
    const command = {
      action: "confirm_test_receipt",
      executionId,
    } as const;
    let accepted = false;
    try {
      const owner = await authorize(actor, "campaign.test.confirm");
      if (!isCampaignRequestId(requestId)) {
        throw new CampaignIdempotencyError("campaign_idempotency_key_invalid");
      }
      if (!uuidPattern.test(executionId)) {
        throw new CampaignValidationError("test_execution_id_invalid");
      }
      const replayed = (
        await replayTestCommand?.({
          actor,
          requestId,
          command,
          targetId: executionId,
          commandName: "campaign.confirm_test_receipt",
        })
      ) ?? null;
      if (replayed !== null) {
        const confirmation = await store.findReceiptConfirmation({
          siteId,
          executionId,
        });
        if (confirmation === null) {
          throw new CampaignValidationError(
            "test_receipt_confirmation_missing",
          );
        }
        return confirmation;
      }
      const operation = await store.findByExecution({ siteId, executionId });
      if (
        operation?.state !== "accepted" ||
        operation.evidence === null ||
        operation.providerCampaignId === null ||
        operation.providerMessageId === null ||
        operation.evidence.providerCampaignId !==
          operation.providerCampaignId ||
        operation.evidence.providerMessageId !==
          operation.providerMessageId ||
        operation.foundrySendProof === null
      ) {
        throw new CampaignValidationError("test_delivery_not_accepted");
      }
      if (!operation.recipientIds.includes(owner.id)) {
        throw new CampaignValidationError(
          "test_confirmation_owner_not_recipient",
        );
      }
      const current = await currentCampaignRevision(operation.campaignId);
      if (current.revision.id !== operation.campaignRevisionId) {
        throw new CampaignValidationError("test_delivery_not_current");
      }
      const existing = await store.findReceiptConfirmation({
        siteId,
        executionId,
      });
      if (existing !== null && existing.requestId !== requestId) {
        throw new CampaignValidationError(
          "test_receipt_already_confirmed",
        );
      }
      const confirmation = Object.freeze({
        executionId,
        siteId,
        ownerActorId: owner.id,
        requestId,
        confirmedAt: clock().toISOString(),
      });
      await recordAcceptedTestReceiptConfirmation({
        actor,
        requestId,
        command,
        campaign: current.campaign,
        revision: current.revision,
        beforeState: JSON.stringify({
          current: { ownerReceiptConfirmation: "unconfirmed" },
          required: { ownerReceiptConfirmation: "confirmed" },
        }),
        afterState: JSON.stringify({
          executionId,
          ownerReceiptConfirmation: "confirmed",
        }),
        targetId: executionId,
        confirmation,
      });
      accepted = true;
      const storedConfirmation = await store.findReceiptConfirmation({
        siteId,
        executionId,
      });
      if (storedConfirmation === null) {
        throw new CampaignValidationError(
          "test_receipt_confirmation_missing",
        );
      }
      return storedConfirmation;
    } catch (error) {
      if (
        recordRejectedCommand !== undefined &&
        !accepted &&
        isCampaignRequestId(requestId) &&
        (isCampaignValidationError(error) ||
          isCampaignIdempotencyError(error) ||
          error instanceof CampaignNotFoundError ||
          error instanceof AccessDeniedError)
      ) {
        await recordRejectedCommand({
          actor,
          requestId,
          reason: error.message,
          command,
          targetId: executionId,
          beforeState: JSON.stringify({
            current: { ownerReceiptConfirmation: "not_accepted" },
            required: { ownerReceiptConfirmation: "accepted_test" },
          }),
          commandName: "campaign.confirm_test_receipt",
        });
      }
      throw error;
    }
  }

  const application = Object.freeze({
    commands: Object.freeze({ requestTest, confirmReceipt }),
    queries: Object.freeze({
      async currentEvidence({
        actor,
        campaignId,
      }: {
        actor: CampaignActor;
        campaignId: CampaignId;
      }) {
        await authorize(actor, "campaign.author");
        return currentEvidenceFor(campaignId);
      },
      async readiness({
        actor,
        campaignId,
      }: {
        actor: CampaignActor;
        campaignId: CampaignId;
      }) {
        await authorize(actor, "campaign.author");
        const capabilities = await adapter.capabilities();
        const health = await adapter.health();
        const base = {
          provider: capabilities.provider,
          configurationFingerprint:
            capabilities.configurationFingerprint,
          ownershipEvidenceId: providerOwnershipEvidence.evidenceId,
        };
        if (providerOwnershipEvidence.classification !== "client_owned") {
          return Object.freeze({
            ...base,
            state: "evaluation_only" as const,
            testDeliveryReady: false,
          });
        }
        if (
          health.state !== "healthy" ||
          health.credential !== "verified" ||
          health.senderIdentity !== "verified"
        ) {
          return Object.freeze({
            ...base,
            state: "provider_unhealthy" as const,
            testDeliveryReady: false,
          });
        }
        const evidence = await currentEvidenceFor(campaignId);
        if (evidence === null) {
          return Object.freeze({
            ...base,
            state: "live_test_required" as const,
            testDeliveryReady: false,
          });
        }
        const confirmation = await store.findReceiptConfirmation({
          siteId,
          executionId: evidence.executionId,
        });
        if (confirmation === null) {
          return Object.freeze({
            ...base,
            state: "owner_confirmation_required" as const,
            testDeliveryReady: false,
          });
        }
        return Object.freeze({
          ...base,
          state: "ready" as const,
          testDeliveryReady: true,
          acceptedAt: evidence.acceptedAt,
        });
      },
    }),
  });
  return channelConfiguration.state === "configured"
    ? application
    : withoutSenderDetails(application);
}

export function createInMemoryCampaignTestDeliveryStore():
  CampaignTestDeliveryStore & {
    list(): ReadonlyArray<CampaignTestDeliveryOperation>;
    /** Every daily budget reservation, for a test to read. */
    listBudgetReservations(): ReadonlyArray<number>;
    persistReceiptConfirmation(
      confirmation: CampaignTestReceiptConfirmation,
    ): Promise<CampaignTestReceiptConfirmation>;
  } {
  const operations = new Map<string, CampaignTestDeliveryOperation>();
  const confirmations = new Map<string, CampaignTestReceiptConfirmation>();
  const confirmationRequests = new Map<string, string>();
  const dailyRecipientReservations = new Map<string, number>();
  const requestKey = (operation: {
    siteId: SiteId;
    actorId: string;
    requestId: string;
  }) => `${operation.siteId}:${operation.actorId}:${operation.requestId}`;
  const store: CampaignTestDeliveryStore & {
    list(): ReadonlyArray<CampaignTestDeliveryOperation>;
    /** Every daily budget reservation, for a test to read. */
    listBudgetReservations(): ReadonlyArray<number>;
    persistReceiptConfirmation(
      confirmation: CampaignTestReceiptConfirmation,
    ): Promise<CampaignTestReceiptConfirmation>;
  } = {
    async findByRequest(input) {
      return operations.get(requestKey(input)) ?? null;
    },
    async findByExecution({ siteId: requestedSiteId, executionId }) {
      return (
        [...operations.values()].find(
          (operation) =>
            operation.siteId === requestedSiteId &&
            operation.executionId === executionId,
        ) ?? null
      );
    },
    async claim(operation) {
      const key = requestKey(operation);
      const existing = operations.get(key);
      if (existing !== undefined) return existing;
      if (
        [...operations.values()].some(
          (current) =>
            current.siteId === operation.siteId &&
            current.campaignRevisionId === operation.campaignRevisionId &&
            (current.state === "pending" ||
              current.state === "attempting" ||
              current.state === "ambiguous"),
        )
      ) {
        throw new CampaignValidationError("test_delivery_in_progress");
      }
      const windowStart = new Date(
        new Date(operation.createdAt).getTime() -
          campaignTestRateLimitWindowMs,
      ).toISOString();
      if (
        [...operations.values()].filter(
          (current) =>
            current.siteId === operation.siteId &&
            current.campaignRevisionId === operation.campaignRevisionId &&
            current.createdAt >= windowStart,
        ).length >= maximumCampaignTestsPerRevisionWindow
      ) {
        throw new CampaignValidationError("test_delivery_rate_limited");
      }
      operations.set(key, operation);
      return operation;
    },
    async beginAttempt({ operation, now, leaseUntil }) {
      const key = requestKey(operation);
      const current = operations.get(key);
      if (
        current === undefined ||
        current.executionId !== operation.executionId ||
        current.updatedAt !== operation.updatedAt ||
        !(
          current.state === "pending" ||
          (current.state === "ambiguous" &&
            (current.attemptLeaseUntil === null ||
              current.attemptLeaseUntil <= now)) ||
          (current.state === "attempting" &&
            current.attemptLeaseUntil !== null &&
            current.attemptLeaseUntil <= now &&
            current.providerCampaignId === null &&
            current.foundrySendProof === null)
        )
      ) {
        return null;
      }
      const attempting = Object.freeze({
        ...current,
        state: "attempting" as const,
        attemptNumber: current.attemptNumber + 1,
        attemptLeaseUntil: leaseUntil,
        failureCode: null,
        updatedAt: now,
      });
      operations.set(key, attempting);
      return attempting;
    },
    async renewAttemptLease({ operation, now, leaseUntil }) {
      const key = requestKey(operation);
      const current = operations.get(key);
      if (
        current === undefined ||
        current.executionId !== operation.executionId ||
        current.attemptNumber !== operation.attemptNumber ||
        current.updatedAt !== operation.updatedAt ||
        current.state !== "attempting" ||
        current.attemptLeaseUntil === null ||
        current.attemptLeaseUntil <= now
      ) {
        return null;
      }
      const renewed = Object.freeze({
        ...current,
        attemptLeaseUntil: leaseUntil,
        updatedAt: now,
      });
      operations.set(key, renewed);
      return renewed;
    },
    async record(operation) {
      if (
        operation.state === "accepted" &&
        (operation.evidence === null ||
          operation.providerCampaignId === null ||
          operation.providerMessageId === null ||
          operation.evidence.providerCampaignId !==
            operation.providerCampaignId ||
          operation.evidence.providerMessageId !==
            operation.providerMessageId ||
          operation.foundrySendProof === null)
      ) {
        throw new CampaignValidationError(
          "campaign_test_delivery_evidence_invalid",
        );
      }
      const key = requestKey(operation);
      const current = operations.get(key);
      if (
        current === undefined ||
        current.executionId !== operation.executionId ||
        current.attemptNumber !== operation.attemptNumber ||
        current.state === "accepted" ||
        current.state === "failed" ||
        current.state === "cancelled"
      ) {
        throw new CampaignValidationError("test_delivery_state_conflict");
      }
      operations.set(key, operation);
      return operation;
    },
    async findLatestAccepted({ siteId: requestedSiteId, campaignId }) {
      return (
        [...operations.values()]
          .filter(
            (operation) =>
              operation.siteId === requestedSiteId &&
              operation.campaignId === campaignId &&
              operation.state === "accepted" &&
              operation.evidence !== null &&
              operation.providerCampaignId !== null &&
              operation.providerMessageId !== null &&
              operation.foundrySendProof !== null,
          )
          .sort((left, right) =>
            right.updatedAt.localeCompare(left.updatedAt),
          )[0] ?? null
      );
    },
    async persistReceiptConfirmation(confirmation) {
      const key = `${confirmation.siteId}:${confirmation.executionId}`;
      const requestKey =
        `${confirmation.siteId}:${confirmation.ownerActorId}:` +
        confirmation.requestId;
      const requestExecution = confirmationRequests.get(requestKey);
      if (
        requestExecution !== undefined &&
        requestExecution !== confirmation.executionId
      ) {
        throw new CampaignIdempotencyError(
          "campaign_idempotency_key_reused",
        );
      }
      const existing = confirmations.get(key);
      if (existing !== undefined) {
        if (
          existing.requestId !== confirmation.requestId ||
          existing.ownerActorId !== confirmation.ownerActorId
        ) {
          throw new CampaignValidationError(
            "test_receipt_already_confirmed",
          );
        }
        return existing;
      }
      const operation = [...operations.values()].find(
        (candidate) =>
          candidate.siteId === confirmation.siteId &&
          candidate.executionId === confirmation.executionId,
      );
      if (
        operation?.state !== "accepted" ||
        operation.evidence === null ||
        operation.providerCampaignId === null ||
        operation.foundrySendProof === null
      ) {
        throw new CampaignValidationError("test_delivery_not_accepted");
      }
      confirmations.set(key, confirmation);
      confirmationRequests.set(requestKey, confirmation.executionId);
      return confirmation;
    },
    async findReceiptConfirmation({ siteId: requestedSiteId, executionId }) {
      return confirmations.get(`${requestedSiteId}:${executionId}`) ?? null;
    },
    async reserveDailyRecipientBudget(input) {
      const reservationKey =
        `${input.accountScopeFingerprint}:${input.budgetDay}:` +
        `${input.executionId}:${input.attemptNumber}`;
      if (dailyRecipientReservations.has(reservationKey)) return true;
      const budgetPrefix =
        `${input.accountScopeFingerprint}:${input.budgetDay}:`;
      const used = [...dailyRecipientReservations.entries()]
        .filter(([key]) => key.startsWith(budgetPrefix))
        .reduce((total, [, count]) => total + count, 0);
      if (
        input.recipientCount < 1 ||
        input.recipientCount > maximumCampaignTestRecipients ||
        used + input.recipientCount > maximumProviderTestRecipientsPerDay
      ) {
        return false;
      }
      dailyRecipientReservations.set(reservationKey, input.recipientCount);
      return true;
    },
    async cancelForCampaignEdit({
      siteId: requestedSiteId,
      campaignId,
      retainedRevisionId,
      cancelledAt,
    }) {
      if (
        [...operations.values()].some(
          (operation) =>
            operation.siteId === requestedSiteId &&
            operation.campaignId === campaignId &&
            operation.state === "attempting" &&
            operation.attemptLeaseUntil !== null &&
            operation.attemptLeaseUntil > cancelledAt,
        )
      ) {
        return false;
      }
      for (const [key, operation] of operations) {
        if (
          operation.siteId === requestedSiteId &&
          operation.campaignId === campaignId &&
          operation.campaignRevisionId !== retainedRevisionId &&
          (operation.state === "pending" ||
            operation.state === "attempting" ||
            operation.state === "ambiguous")
        ) {
          operations.set(
            key,
            Object.freeze({
              ...operation,
              state: "cancelled" as const,
              attemptLeaseUntil: null,
              failureCode: "campaign_revision_changed",
              updatedAt: cancelledAt,
            }),
          );
        }
      }
      return true;
    },
    list() {
      return [...operations.values()];
    },
    listBudgetReservations() {
      return [...dailyRecipientReservations.values()];
    },
  };
  return Object.freeze(store);
}
