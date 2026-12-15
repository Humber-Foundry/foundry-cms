import "server-only";

import {
  AccessDeniedError,
  canonicalJson,
  createBlogPostRevisionId,
  createCampaignApplication,
  createCampaignBulkDeliveryApplication,
  createCampaignRevisionId,
  createCampaignTestDeliveryApplication,
  createInMemoryCampaignTestDeliveryStore,
  CampaignValidationError,
  createInMemoryCampaignBulkStateStore,
  createInMemoryCampaignScheduleProposalStore,
  createInMemoryCampaignStore,
  createInMemorySubscriberLedgerStore,
  createSubscriberLedgerAudienceResolver,
  sha256Text,
  type CampaignApplication,
  type CampaignBulkArtifactPublisher,
  type CampaignBulkDeliveryAdapter,
  type CampaignBulkDeliveryApplication,
  type CampaignBulkStateStore,
  type CampaignScheduleProposalApplication,
  type CampaignScheduleProposalStore,
  type SubscriberLedgerStore,
  type CampaignTestDeliveryApplication,
  type CampaignTestDeliveryStore,
  configuredCampaignChannel,
  type CampaignChannelConfigurationState,
  type CampaignRevision,
  type CampaignStore,
  type NewsletterDeliveryAdapter,
  type NewsletterDeliveryHealth,
  type NewsletterProviderOwnershipEvidence,
} from "@humber-foundry/application";
import {
  mediaAssetIdFromImageAddress,
  type BlogPost,
  type SiteId,
} from "@humber-foundry/site-definition";
import { upgradeInstalledSiteDefinition } from "../foundry/site-definition";
import { campaignStringsFor } from "./campaign-strings";

import { readProviderOwnershipEvidence } from "./campaign-provider-ownership";
import { createD1CampaignStore } from "./d1-campaign-store";
import { createD1CampaignBulkStateStore } from "./d1-campaign-bulk-state-store";
import { createD1CampaignScheduleProposalStore } from "./d1-campaign-schedule-proposal-store";
import { createCampaignScheduleRequests } from "./campaign-schedule-request-application";
import { createD1CampaignTestDeliveryStore } from "./d1-campaign-test-delivery-store";
import { createD1BrevoTestWebhookEvidenceStore } from "./d1-brevo-test-webhook-evidence-store";
import type { D1DatabaseBinding } from "./d1-human-access-store";
import { createD1SubscriberLedgerStore } from "./d1-subscriber-ledger-store";
import {
  authorizeAuthenticatedHumanIdentity,
  loadHumanIdentityRequestContext,
  type HumanAccessRequestContext,
} from "./human-access-runtime";
import { loadHumanAccessEnvironment } from "./human-access-environment";
import {
  readSubscriberIdentityKeySecret,
  type HumanAccessEnvironment,
} from "./human-access-configuration";
import { resolveCampaignChannel } from "./campaign-channel-configuration";
import { environmentWithStoredSenderDetails } from "./stored-sender-details";
import {
  campaignDeliverySettingNames,
  campaignDeliverySetupGuide,
  listMissingCampaignDeliverySettings,
  type CampaignDeliveryReadiness,
  type CampaignSenderReadiness,
} from "./campaign-delivery-readiness";
import { resolveContentReleaseInputs } from "./content-release-inputs";
import { installedSite } from "../foundry/site-definition.server";
import {
  createBrevoNewsletterDeliveryAdapter,
} from "./brevo-newsletter-delivery-adapter";
import {
  brevoBulkRecipientLimit,
  createBrevoCampaignBulkDeliveryAdapter,
} from "./brevo-campaign-bulk-delivery-adapter";
import {
  readBrevoCampaignDeliveryConfiguration,
} from "./brevo-campaign-delivery-configuration";
import { createCampaignBulkAudience } from "./campaign-bulk-audience";
import {
  createActiveOwnerCheck,
  createCampaignBulkSourceReader,
  createProviderSuppressionRecorder,
} from "./campaign-bulk-source";
import {
  createGitHubContentPublisher,
  GitHubContentPublisherConfigurationError,
  readGitHubContentPublisherConfiguration,
} from "./github-content-publisher";

/**
 * Everything a development installation keeps in memory instead of in D1.
 *
 * A real installation has one database, so a dashboard page and the campaigns
 * route read the same campaigns. Next builds the page graph and the
 * route-handler graph as separate module instances, so plain module constants
 * would give each of them its own store: an email written through the route
 * would then be missing from the list a page renders. The stores are held on
 * `globalThis` so both read one store, the same way `media-asset-runtime.ts`
 * holds the local media stores.
 */
function createLocalCampaignState() {
  const testDeliveryStore = createInMemoryCampaignTestDeliveryStore();
  const campaignStore = createInMemoryCampaignStore({
    cancelOpenTestDeliveries: (input) =>
      testDeliveryStore.cancelForCampaignEdit(input),
    persistTestReceiptConfirmation: async (confirmation) => {
      await testDeliveryStore.persistReceiptConfirmation(confirmation);
    },
  });
  const bulkCurrentRevisions = new Map<string, string>();
  const bulkActiveOwners = new Set(["membership-local-owner"]);
  const bulkActiveSubscribers = new Set<string>();
  return {
    testDeliveryStore,
    campaignStore,
    subscriberStore: createInMemorySubscriberLedgerStore(),
    bulkCurrentRevisions,
    bulkActiveOwners,
    bulkActiveSubscribers,
    // A development installation keeps its schedule requests in memory too,
    // and admits the same local owner the local bulk state store admits.
    scheduleProposalStore: createInMemoryCampaignScheduleProposalStore({
      humanAuthorities: bulkActiveOwners,
    }),
    bulkStateStore: createInMemoryCampaignBulkStateStore({
      currentRevision: (campaignId) => {
        const revisionId = bulkCurrentRevisions.get(campaignId);
        if (revisionId === undefined) {
          throw new Error("campaign_not_found");
        }
        return revisionId as ReturnType<typeof createCampaignRevisionId>;
      },
      activeOwners: bulkActiveOwners,
      activeSubscribers: bulkActiveSubscribers,
    }),
  };
}

const localRuntime = globalThis as typeof globalThis & {
  __foundryLocalCampaignState?: ReturnType<typeof createLocalCampaignState>;
};
localRuntime.__foundryLocalCampaignState ??= createLocalCampaignState();

const {
  testDeliveryStore: localCampaignTestDeliveryStore,
  campaignStore: localCampaignStore,
  subscriberStore: localSubscriberStore,
  bulkCurrentRevisions: localBulkCurrentRevisions,
  bulkActiveOwners: localBulkActiveOwners,
  bulkActiveSubscribers: localBulkActiveSubscribers,
  scheduleProposalStore: localScheduleProposalStore,
  bulkStateStore: localBulkStateStore,
} = localRuntime.__foundryLocalCampaignState;

/** Every gallery asset one campaign revision's images reference. */
function collectCampaignImageAssetIds(
  revision: CampaignRevision,
  into: Set<string>,
): void {
  for (const image of [revision.headerImage, revision.shareImage]) {
    if (image === null || image === undefined) continue;
    const assetId = mediaAssetIdFromImageAddress(image.url);
    if (assetId !== null) into.add(assetId);
  }
  for (const block of revision.emailContent.children) {
    if (block.type !== "image") continue;
    const assetId = mediaAssetIdFromImageAddress(block.src);
    if (assetId !== null) into.add(assetId);
  }
}

/**
 * The gallery assets every stored campaign references through its header image,
 * share image or an inline body image. A campaign image is meant to be seen by
 * every recipient, so the public media route serves these assets alongside the
 * assets the published site references. This reads the same campaign store the
 * authoring runtime uses, without a human capability, because it exposes only
 * which assets are referenced, never any campaign content. See ADR-0014.
 */
export async function listCampaignReferencedMediaAssetIds(): Promise<
  ReadonlySet<string>
> {
  const siteId = installedSite.application.siteId;
  let store: CampaignStore = localCampaignStore;
  if (process.env.NODE_ENV !== "development") {
    const environment = await loadHumanAccessEnvironment();
    if (environment.FOUNDRY_DB === undefined) {
      throw new Error("campaign_database_unavailable");
    }
    store = createD1CampaignStore(environment.FOUNDRY_DB);
  }
  const campaigns = await store.listCampaigns(siteId);
  const ids = new Set<string>();
  for (const campaign of campaigns) {
    const revision = await store.findRevision({
      siteId,
      campaignId: campaign.id,
      revisionNumber: campaign.version,
    });
    if (revision !== null) collectCampaignImageAssetIds(revision, ids);
  }
  return ids;
}

const developmentRendererCommit = "0000000000000000000000000000000000000000";
const developmentProviderOwnershipEvidence:
  NewsletterProviderOwnershipEvidence = Object.freeze({
    classification: "evaluation",
    evidenceId: "local-evaluation",
    accountScopeFingerprint: "0".repeat(64),
    verifiedAt: "1970-01-01T00:00:00.000Z",
  });
/**
 * The channel used only when the site runs in local development.
 *
 * This is the one place a footer is not built from an installation's own
 * settings, and it is confined to local development. It announces itself:
 * the name reads "Foundry local development" and the address reads "Local
 * development only", so nobody could mistake it for a real legal name or a
 * real postal address.
 *
 * Nothing it writes can reach a person. In local development the campaign
 * store is the in-memory one above, every provider adapter is the fail-closed
 * one, and delivery readiness reports `local_development`, so a test and a
 * bulk send are both refused before any provider is called.
 *
 * Outside local development there is no default footer and no placeholder.
 * The settings are read, and the work is refused while they are absent.
 */
const developmentChannelConfiguration: CampaignChannelConfigurationState =
  configuredCampaignChannel(
    Object.freeze({
      senderIdentityId: "sender_primary",
      complianceFooter: Object.freeze({
        version: "local-footer-v1",
        content:
          "Foundry local development · Local development only · " +
          "Contact: https://example.test/contact · Newsletter preferences",
        unsubscribePlaceholder:
          "https://example.test/newsletter/unsubscribe" +
          "?token={{foundry.unsubscribe.token}}",
      }),
      audienceDefinition: Object.freeze({
        id: "canonical-consent-and-suppression" as const,
        version: 1 as const,
      }),
    }),
  );

/**
 * The verified test address on file for one membership, or null.
 *
 * Who may receive a test and who may be offered one must never disagree, so
 * both the send path and the screen's list read this one function. It returns
 * the address to the caller that sends; no caller may put it on screen.
 */
function verifiedTestAddress(
  recipients: Readonly<Record<string, string>>,
  membershipId: string,
): string | null {
  const address = recipients[membershipId];
  return typeof address === "string" && address.trim() !== ""
    ? address.trim()
    : null;
}

/**
 * The send-artifact publisher used when delivery is not configured. It fails
 * rather than reporting a commit. The local development publisher reports a
 * fake commit, which must never stand in for a real one outside development.
 */
const notConfiguredArtifactPublisher: CampaignBulkArtifactPublisher =
  Object.freeze({
    async publish() {
      return {
        outcome: "failed" as const,
        code: "newsletter_delivery_not_configured",
      };
    },
    async reconcile() {
      return { outcome: "not_found" as const };
    },
  });

async function localPostRevision(
  siteId: SiteId,
  revisionId: string,
): Promise<BlogPost | null> {
  const definition =
    await installedSite.application.queries.getPublishedSite();
  for (const post of definition.blog.posts) {
    const contentHash = await sha256Text(canonicalJson(post));
    const candidate = await createBlogPostRevisionId(
      siteId,
      post.id,
      post.revision,
      contentHash,
    );
    if (candidate === revisionId) return post;
  }
  return null;
}

async function d1PostRevision(
  database: D1DatabaseBinding,
  siteId: SiteId,
  revisionId: string,
): Promise<BlogPost | null> {
  const row = await database
    .prepare(
      `SELECT cr.definition_json, bra.post_id, bra.post_revision
       FROM blog_post_render_artifacts bra
       JOIN content_revisions cr
         ON cr.workspace_id = bra.workspace_id
        AND cr.revision = bra.content_revision
       JOIN content_workspaces cw ON cw.workspace_id = cr.workspace_id
       WHERE cw.site_id = ?1 AND bra.post_revision_id = ?2
       ORDER BY bra.created_at DESC LIMIT 1`,
    )
    .bind(siteId, revisionId)
    .first<{
      definition_json: string;
      post_id: string;
      post_revision: number;
    }>();
  if (row === null) return null;
  const definition = upgradeInstalledSiteDefinition(JSON.parse(row.definition_json));
  return definition.blog.posts.find(
    (post) =>
      post.id === row.post_id && post.revision === row.post_revision,
  ) ?? null;
}

/**
 * What a caller needs to report delivery readiness: the settings-level answer,
 * and a way to ask the provider about its own health.
 */
export type CampaignDeliveryContext = Readonly<{
  /**
   * Whether email delivery is connected for this installation, and the names
   * of the settings it still needs. It never carries a setting's value.
   */
  delivery: CampaignDeliveryReadiness;
  /**
   * Whether this installation has set the sender identity and the legal
   * footer that must appear at the bottom of every email. Reported separately
   * from the delivery secrets, because they are separate settings with
   * separate consequences: without the footer nothing may be written or sent
   * at all, even when the provider is reachable.
   */
  senderDetails: CampaignSenderReadiness;
  /** What the delivery provider reports about its own credential and sender. */
  readDeliveryHealth: () => Promise<NewsletterDeliveryHealth>;
}>;

export type CampaignRequestContext = Readonly<CampaignDeliveryContext & {
  identity: HumanAccessRequestContext["identity"];
  membershipId: string;
  application: CampaignApplication;
  testDelivery: CampaignTestDeliveryApplication;
  bulkDelivery: CampaignBulkDeliveryApplication;
  /**
   * The campaign schedule requests an app has made, and a person's decline.
   * A request is a proposal only: it creates no schedule and sends nothing.
   * See ADR-0039.
   */
  scheduleProposals: CampaignScheduleProposalApplication;
  /**
   * The test recipients this installation has verified, by membership id only.
   * A test address is a person's own mailbox, so it is never returned, logged
   * or shown. `yours` names the signed-in person's own id when they are one of
   * them, which lets the screen offer "send a test to your own address" without
   * ever naming an address.
   */
  listTestRecipients(): Promise<
    Readonly<{ ids: ReadonlyArray<string>; yours: string | null }>
  >;
  /**
   * Who an email under one sender identity comes from: the sending name and
   * address a reader sees in their inbox.
   *
   * This is the installation's own sending identity, which every recipient
   * already reads, so a screen may show it. It is never a subscriber's
   * address, and this never reads a provider key. It answers null when this
   * installation holds no sender under that id, which is what local
   * development does.
   */
  readSenderIdentity(
    senderIdentityId: string,
  ): Readonly<{ name: string; email: string }> | null;
}>;

/**
 * The campaign context for a dashboard API request.
 *
 * The person is loaded from the Cloudflare Access assertion, as in every other
 * dashboard API route. The Worker gives the verified dashboard identity header
 * only to requests under /dash, so an /api request never has it (#413). A
 * page under /dash uses `loadDashboardCampaignRequestContext` instead.
 */
export async function loadCampaignRequestContext(
  requestHeaders: Headers,
): Promise<CampaignRequestContext> {
  return campaignRequestContextFor(
    await authorizeAuthenticatedHumanIdentity(
      await loadHumanIdentityRequestContext(requestHeaders),
    ),
  );
}

/**
 * The campaign context for a person the caller has already loaded and
 * authorized. It loads no person itself.
 */
export async function campaignRequestContextFor(
  human: HumanAccessRequestContext,
): Promise<CampaignRequestContext> {
  if (human.state !== "authorized") {
    throw new AccessDeniedError("capability_not_authorized");
  }
  let store: CampaignStore = localCampaignStore;
  let subscriberStore: SubscriberLedgerStore = localSubscriberStore;
  let bulkStateStore: CampaignBulkStateStore = localBulkStateStore;
  let scheduleProposalStore: CampaignScheduleProposalStore =
    localScheduleProposalStore;
  let resolveAudience = createSubscriberLedgerAudienceResolver({
    siteId: installedSite.application.siteId,
    store: localSubscriberStore,
  });
  let findPostRevision = localPostRevision;
  let rendererCommit = developmentRendererCommit;
  let channelConfiguration = developmentChannelConfiguration;
  let testDeliveryStore: CampaignTestDeliveryStore =
    localCampaignTestDeliveryStore;
  let recipientFingerprintKey =
    "foundry-development-recipient-fingerprint-key-v1";
  let testRecipients: Readonly<Record<string, string>> = {};
  let bulkFingerprintKey =
    "foundry-development-campaign-bulk-fingerprint-key-v1";
  let bulkProviderConfigurationFingerprint = "0".repeat(64);
  let bulkSenderFingerprints: Readonly<Record<string, string>> = {};
  let bulkSenders: Readonly<
    Record<string, { id: number; email: string; name: string }>
  > = {};
  let bulkAdapter: CampaignBulkDeliveryAdapter = {
    providerCampaignIdFor: (operationId) => `local-bulk-${operationId}`,
    async sendBulk() {
      return { outcome: "rejected", code: "provider_unavailable" };
    },
    async reconcileBulk() {
      return {
        outcome: "ambiguous",
        providerCampaignId: null,
        code: "provider_unavailable",
      };
    },
  };
  let bulkArtifactPublisher: CampaignBulkArtifactPublisher = {
    async publish() {
      return { outcome: "committed" as const, commitSha: "0".repeat(40) };
    },
    async reconcile() {
      return { outcome: "not_found" as const };
    },
  };
  let durableDatabase: D1DatabaseBinding | null = null;
  let subscriberIdentityKeySecret =
    "local-development-subscriber-identity-secret";
  let testAdapter: NewsletterDeliveryAdapter = {
    async capabilities() {
      return {
        provider: "brevo",
        configurationFingerprint: "0".repeat(64),
        senderConfigurationFingerprints: {},
        apiTestDelivery: "supported" as const,
        explicitRecipients: "supported" as const,
        ambiguousOutcomeReconciliation: "supported" as const,
        plainTextArtifact: "unsupported" as const,
      };
    },
    async health() {
      return {
        state: "unavailable" as const,
        credential: "unknown" as const,
        senderIdentity: "unknown" as const,
      };
    },
    async prepareTest() {
      return { outcome: "rejected" as const, code: "provider_unavailable" };
    },
    async sendTest() {
      return { outcome: "rejected" as const, code: "provider_unavailable" };
    },
    async reconcileTest() {
      return { outcome: "not_found" as const };
    },
  };
  let providerOwnershipEvidence = developmentProviderOwnershipEvidence;
  let delivery: CampaignDeliveryReadiness = Object.freeze({
    state: "local_development" as const,
    // Local development holds none of the delivery settings and uses stub
    // adapters, so every one of them is absent. Naming them all lets the
    // Newsletter steps list, behind a disclosure, the settings a real site
    // needs.
    missingSettings: campaignDeliverySettingNames,
    providerHealth: null,
    setupGuide: campaignDeliverySetupGuide,
  });
  let senderDetails: CampaignSenderReadiness = Object.freeze({
    state: "local_development" as const,
    missingSettings: Object.freeze([]),
    setupGuide: campaignDeliverySetupGuide,
  });
  if (process.env.NODE_ENV !== "development") {
    const environment = await loadHumanAccessEnvironment();
    // A missing database is a fault, not a missing delivery setting. Nothing
    // in the newsletter works without it, so it still stops the request.
    if (environment.FOUNDRY_DB === undefined) {
      throw new Error("campaign_database_unavailable");
    }
    const missingSettings = listMissingCampaignDeliverySettings(environment);
    delivery = Object.freeze({
      state:
        missingSettings.length === 0
          ? ("connected" as const)
          : ("not_configured" as const),
      missingSettings,
      providerHealth: null,
      setupGuide: campaignDeliverySetupGuide,
    });
    rendererCommit = resolveContentReleaseInputs(environment).rendererVersion;
    store = createD1CampaignStore(environment.FOUNDRY_DB);
    durableDatabase = environment.FOUNDRY_DB;
    bulkStateStore = createD1CampaignBulkStateStore(environment.FOUNDRY_DB);
    scheduleProposalStore = createD1CampaignScheduleProposalStore(
      environment.FOUNDRY_DB,
    );
    testDeliveryStore = createD1CampaignTestDeliveryStore(
      environment.FOUNDRY_DB,
    );
    subscriberStore = createD1SubscriberLedgerStore(environment.FOUNDRY_DB);
    resolveAudience = createSubscriberLedgerAudienceResolver({
      siteId: installedSite.application.siteId,
      store: subscriberStore,
    });
    findPostRevision = (siteId, revisionId) =>
      d1PostRevision(environment.FOUNDRY_DB!, siteId, revisionId);
    // The sender details are separate settings from the delivery secrets, so
    // they are reported under their own heading. The page loads either way,
    // and the screen names exactly the settings the application refused on.
    //
    // An Owner edits these five values on Settings' Email tab. A stored value
    // wins over the environment variable of the same name, and a value that
    // was never stored still reads the environment variable, so an
    // installation that stored nothing behaves exactly as it did before
    // (ADR-0048).
    const senderSettings = resolveCampaignChannel(
      await environmentWithStoredSenderDetails(
        environment,
        installedSite.application.siteId,
      ),
    );
    channelConfiguration = senderSettings.channel;
    senderDetails = senderSettings.readiness;
    if (delivery.state !== "connected") {
      // Delivery is not configured. Writing and saving a campaign still work,
      // so the Newsletter page renders. Every provider adapter stays the
      // fail-closed one declared above, and the send-artifact publisher fails
      // rather than reporting a commit, so nothing can be sent from here.
      bulkArtifactPublisher = notConfiguredArtifactPublisher;
    } else {
      subscriberIdentityKeySecret =
        readSubscriberIdentityKeySecret(environment);
      const apiKey = environment.FOUNDRY_BREVO_API_KEY?.trim() ?? "";
      const installationProofKey =
        environment.FOUNDRY_CAMPAIGN_TEST_PROOF_KEY?.trim() ?? "";
      recipientFingerprintKey = installationProofKey;
      bulkFingerprintKey = installationProofKey;
      const accountScopeFingerprint =
        environment.FOUNDRY_BREVO_ACCOUNT_SCOPE_FINGERPRINT?.trim() ?? "";
      providerOwnershipEvidence = readProviderOwnershipEvidence(
        environment.FOUNDRY_BREVO_PROVISIONING_EVIDENCE_JSON,
        accountScopeFingerprint,
      );
      const senders = JSON.parse(
        environment.FOUNDRY_BREVO_SENDERS_JSON ?? "{}",
      ) as Record<string, { id: number; email: string; name: string }>;
      bulkSenders = senders;
      testRecipients = JSON.parse(
        environment.FOUNDRY_CAMPAIGN_TEST_RECIPIENTS_JSON ?? "{}",
      ) as Record<string, string>;
      const bulkConfiguration = await readBrevoCampaignDeliveryConfiguration(
        environment,
        senders,
      );
      bulkProviderConfigurationFingerprint =
        bulkConfiguration.providerConfigurationFingerprint;
      bulkSenderFingerprints = bulkConfiguration.senderFingerprints;
      testAdapter = createBrevoNewsletterDeliveryAdapter({
        apiKey,
        configurationFingerprint: bulkProviderConfigurationFingerprint,
        accountScopeFingerprint,
        installationProofKey,
        senders,
        webhookEvidence: createD1BrevoTestWebhookEvidenceStore({
          database: environment.FOUNDRY_DB,
          siteId: installedSite.application.siteId,
        }),
      });
      bulkAdapter = createBrevoCampaignBulkDeliveryAdapter({
        apiKey,
        providerConfigurationFingerprint: bulkProviderConfigurationFingerprint,
        senders,
      });
      // Git publishing is configured separately from delivery. Without it a
      // send cannot commit its artifact, so the publisher fails rather than
      // stopping the Newsletter page from loading. Ticket #165 reports
      // publishing readiness on screen.
      try {
        bulkArtifactPublisher = createGitHubContentPublisher({
          configuration: readGitHubContentPublisherConfiguration(environment),
        });
      } catch (error) {
        if (!(error instanceof GitHubContentPublisherConfigurationError)) {
          throw error;
        }
        bulkArtifactPublisher = notConfiguredArtifactPublisher;
      }
    }
  }
  const application = createCampaignApplication({
    siteId: installedSite.application.siteId,
    store,
    authorize: (actor, capability) =>
      human.application.queries.requireCapability({
        actor,
        capability:
          capability === "campaign.author"
            ? "content.write"
            : capability,
      }),
    identifyActor: () => human.membership.id,
    findPostRevision,
    resolveAudience,
    readPublishedSite: () =>
      installedSite.application.queries.getPublishedSite(),
    campaignStrings: campaignStringsFor,
    channelConfiguration,
    siteCanonicalOrigin: installedSite.definition.site.canonicalOrigin,
    rendererVersion: rendererCommit,
    schemaVersion: "1.8.0",
  });
  const audience = createCampaignBulkAudience({
    siteId: installedSite.application.siteId,
    store: subscriberStore,
  });
  const isActiveOwner = createActiveOwnerCheck({
    siteId: installedSite.application.siteId,
    database: () => durableDatabase,
  });
  const loadBulkSource = createCampaignBulkSourceReader({
    siteId: installedSite.application.siteId,
    campaignStore: store,
    testStore: testDeliveryStore,
    senders: () => bulkSenders,
    senderFingerprints: () => bulkSenderFingerprints,
    providerConfigurationFingerprint: () =>
      bulkProviderConfigurationFingerprint,
    onResolved: ({ campaignId, revisionId }) => {
      if (durableDatabase === null) {
        localBulkCurrentRevisions.set(campaignId, revisionId);
      }
    },
  });
  const bulkDelivery = createCampaignBulkDeliveryApplication({
    siteId: installedSite.application.siteId,
    store: bulkStateStore,
    loadSource: loadBulkSource,
    authorizeOwner: (actor) =>
      human.application.queries.requireCapability({
        actor,
        capability: "campaign.bulk.authorize",
      }),
    // An Editor writes campaigns, so an Editor may read where a campaign has
    // got to. Reading grants nothing; only `authorizeOwner` above admits the
    // Owner commands.
    authorizeRead: (actor) =>
      human.application.queries.requireCapability({
        actor,
        capability: "content.write",
      }),
    identifyActor: () => human.membership.id,
    validateOwnerAuthority: async (ownerActorId) =>
      (await isActiveOwner(ownerActorId)) ??
      localBulkActiveOwners.has(ownerActorId),
    resolveAudience: async (revision) => {
      const recipients = await audience.resolve(revision);
      if (durableDatabase === null) {
        localBulkActiveSubscribers.clear();
        for (const recipient of recipients) {
          localBulkActiveSubscribers.add(recipient.subscriberId);
        }
      }
      return recipients;
    },
    resolveAudienceByIds: audience.resolveByIds,
    // A suppression is written under the installation's subscriber identity
    // secret. Without that secret the fingerprint would not match the same
    // subscriber later, so this refuses rather than writing one that cannot be
    // matched.
    applyProviderSuppression:
      delivery.state === "not_configured"
        ? async () => {
            throw new Error("newsletter_delivery_not_configured");
          }
        : createProviderSuppressionRecorder({
            siteId: installedSite.application.siteId,
            store: subscriberStore,
            identityKeySecret: subscriberIdentityKeySecret,
          }),
    artifactPublisher: bulkArtifactPublisher,
    adapter: bulkAdapter,
    channelConfiguration,
    fingerprintKey: bulkFingerprintKey,
    maximumAudienceRecipients: brevoBulkRecipientLimit,
  });
  const scheduleProposals = createCampaignScheduleRequests({
    siteId: installedSite.application.siteId,
    campaigns: store,
    bulkState: bulkStateStore,
    proposals: scheduleProposalStore,
  });
  return {
    identity: human.identity,
    // The signed-in person's own membership id. A command that acts as a
    // person, rather than through the campaign actor, names it.
    membershipId: human.membership.id,
    application,
    delivery,
    senderDetails,
    readDeliveryHealth: () => testAdapter.health(),
    readSenderIdentity: (senderIdentityId) => {
      const sender = bulkSenders[senderIdentityId];
      return sender === undefined
        ? null
        : Object.freeze({ name: sender.name, email: sender.email });
    },
    bulkDelivery,
    scheduleProposals,
    listTestRecipients: async () => {
      const ownerIds =
        await human.application.queries.listActiveOwnerIdsForTestDelivery({
          actor: human.identity,
        });
      // An owner without a configured address cannot receive a test, so
      // offering them would promise a send that always fails.
      const ids = ownerIds.filter(
        (id) => verifiedTestAddress(testRecipients, id) !== null,
      );
      return Object.freeze({
        ids: Object.freeze(ids),
        yours: ids.includes(human.membership.id) ? human.membership.id : null,
      });
    },
    testDelivery: createCampaignTestDeliveryApplication({
      siteId: installedSite.application.siteId,
      campaignStore: store,
      store: testDeliveryStore,
      adapter: testAdapter,
      channelConfiguration,
      authorize: (actor, capability) =>
        human.application.queries.requireCapability({
          actor,
          capability:
            capability === "campaign.author"
              ? "content.write"
              : capability,
        }),
      identifyActor: () => human.membership.id,
      resolveAudience,
      activeRendererVersion: () => rendererCommit,
      resolveTestRecipients: async (recipientIds) => {
        const activeOwnerIds = new Set<string>(
          (
            await human.application.queries
              .listActiveOwnerIdsForTestDelivery({
                actor: human.identity,
              })
          ),
        );
        return recipientIds.map((id) => {
          const address = activeOwnerIds.has(id)
            ? verifiedTestAddress(testRecipients, id)
            : null;
          if (address === null) {
            throw new CampaignValidationError("test_recipient_forbidden");
          }
          return { id, address };
        });
      },
      providerOwnershipEvidence,
      recipientFingerprintKey,
      replayTestCommand: ({
        actor,
        requestId,
        command,
        targetId,
        commandName,
      }) =>
        application.commands.replayTestCommand({
          actor,
          requestId,
          command,
          targetId,
          commandName,
        }),
      recordAcceptedTestCommand: ({
        actor,
        requestId,
        command,
        campaign,
        revision,
        beforeState,
        afterState,
        targetId,
        commandName,
      }) =>
        application.commands.recordAcceptedTestCommand({
          actor,
          requestId,
          command,
          campaign,
          revision,
          beforeState,
          afterState,
          targetId,
          commandName,
        }),
      recordAcceptedTestReceiptConfirmation: (input) =>
        application.commands.recordAcceptedTestReceiptConfirmation(input),
      recordRejectedCommand: ({
        actor,
        requestId,
        reason,
        command,
        targetId,
        beforeState,
        commandName,
      }) =>
        application.commands.recordRejectedCommand({
          actor,
          requestId,
          reason,
          command,
          targetId,
          beforeState,
          action: "campaign.test",
          commandName: commandName ?? "campaign.request_test",
        }),
    }),
  };
}

/**
 * Whether email delivery is connected for this installation.
 *
 * This is a read-only report for the dashboard and for an agent. It names the
 * settings that are still missing and never returns a setting's value, a
 * provider token or a personal email address. When every setting is installed
 * it also reports what the provider says about its own credential and sender
 * identity; a provider that cannot be reached is reported as unavailable
 * rather than failing the whole request.
 */
export async function readCampaignDeliveryReadiness(
  context: CampaignDeliveryContext,
): Promise<CampaignDeliveryReadiness> {
  if (context.delivery.state !== "connected") return context.delivery;
  let providerHealth: NewsletterDeliveryHealth;
  try {
    providerHealth = await context.readDeliveryHealth();
  } catch {
    providerHealth = Object.freeze({
      state: "unavailable" as const,
      credential: "unknown" as const,
      senderIdentity: "unknown" as const,
    });
  }
  return Object.freeze({ ...context.delivery, providerHealth });
}
