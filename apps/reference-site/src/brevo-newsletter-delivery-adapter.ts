import {
  hmacSha256CanonicalJson,
  sha256CanonicalJson,
  sha256Text,
  type NewsletterDeliveryAdapter,
  type NewsletterDeliveryCapabilities,
  type NewsletterTestOutcome,
  type NewsletterTestRequest,
} from "@humber-foundry/application";

import {
  brevoAcceptedMessageIds,
  brevoCampaignMessageBody,
  type BrevoCampaignEmail,
} from "./brevo-campaign-message-request";
import {
  brevoTestRecipientFingerprint,
  type BrevoTestWebhookEvidenceReader,
} from "./brevo-test-webhook-evidence";
import {
  brevoSenderConfigurationFingerprint,
  normalizedBrevoSender,
} from "./brevo-sender-fingerprint";

const defaultBaseUrl = "https://api.brevo.com/v3";
const fingerprintPattern = /^[a-f0-9]{64}$/u;

type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type BrevoSenderIdentity = Readonly<{
  id: number;
  email: string;
  name: string;
}>;

function headers(apiKey: string) {
  return {
    accept: "application/json",
    "api-key": apiKey,
    "content-type": "application/json",
  };
}

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function outcomeCouldBeAmbiguous(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

function expectedSender(
  request: NewsletterTestRequest,
  senders: Readonly<Record<string, BrevoSenderIdentity>>,
) {
  return normalizedBrevoSender(senders[request.senderIdentityId]);
}

function providerCorrelationId(executionId: string) {
  return `brevo-transactional-${executionId}`;
}

function providerMessageId(value: unknown): string | null {
  return typeof value === "string" &&
      value.length > 0 &&
      value.length <= 512
    ? value
    : null;
}

/** The email of each language the campaign has, the default language first. */
function campaignEmails(
  request: NewsletterTestRequest,
): ReadonlyArray<BrevoCampaignEmail> {
  return request.renderedCampaign.languages.map((email) => ({
    language: email.language,
    subject: email.subject,
    htmlContent: email.html.bytes,
    textContent: email.text.bytes,
  }));
}

/** One version per language, each to every test recipient. */
function testMessageVersions(request: NewsletterTestRequest) {
  const addresses = request.recipients.map(({ address }) => address);
  return request.renderedCampaign.languages.map(({ language }) => ({
    addresses,
    language,
  }));
}

/**
 * The provider message identity of one test: its one message id, or, for a
 * campaign in several languages, the id of each language's message, sorted
 * and joined by commas. A test recorded before #304 keeps its one id.
 */
function testMessageIdsKey(messageIds: ReadonlyArray<string>): string {
  return [...messageIds].sort().join(",");
}

function recipientAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized.includes("@") ? normalized : null;
}

export function createBrevoNewsletterDeliveryAdapter({
  apiKey,
  configurationFingerprint,
  accountScopeFingerprint,
  installationProofKey,
  senders,
  webhookEvidence = {
    async listVerified() {
      return [];
    },
  },
  fetcher = fetch,
  baseUrl = defaultBaseUrl,
}: {
  apiKey: string;
  configurationFingerprint: string;
  accountScopeFingerprint: string;
  installationProofKey: string;
  senders: Readonly<Record<string, BrevoSenderIdentity>>;
  webhookEvidence?: BrevoTestWebhookEvidenceReader;
  fetcher?: Fetcher;
  baseUrl?: string;
}): NewsletterDeliveryAdapter {
  if (apiKey.trim() === "") throw new Error("brevo_api_key_missing");
  if (!fingerprintPattern.test(configurationFingerprint)) {
    throw new Error("brevo_configuration_fingerprint_invalid");
  }
  if (!fingerprintPattern.test(accountScopeFingerprint)) {
    throw new Error("brevo_account_scope_fingerprint_invalid");
  }
  if (installationProofKey.length < 32) {
    throw new Error("brevo_installation_proof_key_invalid");
  }
  const endpoint = baseUrl.replace(/\/+$/u, "");
  const capabilities = Promise.all(
    Object.entries(senders).map(async ([logicalId, sender]) => {
      return [
        logicalId,
        await brevoSenderConfigurationFingerprint(logicalId, sender),
      ] as const;
    }),
  ).then(
    (senderConfigurationFingerprints) =>
      Object.freeze({
        provider: "brevo",
        configurationFingerprint,
        senderConfigurationFingerprints: Object.freeze(
          Object.fromEntries(senderConfigurationFingerprints),
        ),
        apiTestDelivery: "supported",
        explicitRecipients: "supported",
        ambiguousOutcomeReconciliation: "supported",
        // A test sends the text part too, the same as a bulk send (ADR-0071).
        plainTextArtifact: "supported",
      }) satisfies NewsletterDeliveryCapabilities,
  );

  function foundrySendProof(
    request: NewsletterTestRequest,
    providerCampaignId: string,
  ) {
    return hmacSha256CanonicalJson(installationProofKey, {
      domain: "foundry.brevo-transactional-test-send-proof",
      version: 2,
      executionId: request.executionId,
      providerCampaignId,
      subject: request.subject,
      senderIdentityId: request.senderIdentityId,
      binding: request.binding,
    });
  }

  function accepted(
    request: NewsletterTestRequest,
    messageId: string,
  ): NewsletterTestOutcome {
    return {
      outcome: "accepted",
      providerCampaignId: providerCorrelationId(request.executionId),
      providerMessageId: messageId,
      foundrySendProof: request.foundrySendProof!,
      providerReceipt: Object.freeze({
        version: "foundry.newsletter-test-provider-receipt.v1" as const,
        provider: "brevo",
        messageId,
      }),
    };
  }

  const adapter: NewsletterDeliveryAdapter = {
    async capabilities() {
      return capabilities;
    },
    async health() {
      try {
        const [account, senderResponse] = await Promise.all([
          fetcher(`${endpoint}/account`, {
            method: "GET",
            headers: headers(apiKey),
          }),
          fetcher(`${endpoint}/senders`, {
            method: "GET",
            headers: headers(apiKey),
          }),
        ]);
        if (!account.ok || !senderResponse.ok) {
          return {
            state: "unavailable",
            credential: account.status === 401 ? "invalid" : "unknown",
            senderIdentity: "unknown",
          } as const;
        }
        const accountBody = await json(account) as {
          email?: unknown;
        } | null;
        const accountEmail =
          typeof accountBody?.email === "string"
            ? accountBody.email.trim().toLowerCase()
            : "";
        const observedAccountScopeFingerprint =
          accountEmail === ""
            ? null
            : await sha256Text(
                `foundry.brevo-account-scope.v1:${accountEmail}`,
              );
        if (observedAccountScopeFingerprint !== accountScopeFingerprint) {
          return {
            state: "degraded",
            credential: "invalid",
            senderIdentity: "unknown",
          } as const;
        }
        const senderBody = await json(senderResponse) as {
          senders?: ReadonlyArray<{
            id?: unknown;
            email?: unknown;
            name?: unknown;
            active?: unknown;
          }>;
        } | null;
        const configuredSenders =
          Object.values(senders).map(normalizedBrevoSender);
        const allVerified =
          configuredSenders.length > 0 &&
          configuredSenders.every(
            (expected) =>
              expected !== null &&
              (senderBody?.senders ?? []).some(
                (sender) =>
                  sender.id === expected.id &&
                  sender.active === true &&
                  recipientAddress(sender.email) === expected.email &&
                  sender.name === expected.name,
              ),
          );
        return {
          state: allVerified ? "healthy" : "degraded",
          credential: "verified",
          senderIdentity: allVerified ? "verified" : "invalid",
        } as const;
      } catch {
        return {
          state: "unavailable",
          credential: "unknown",
          senderIdentity: "unknown",
        } as const;
      }
    },
    async prepareTest(request) {
      if (expectedSender(request, senders) === null) {
        return { outcome: "rejected", code: "provider_sender_unmapped" };
      }
      const correlationId = providerCorrelationId(request.executionId);
      if (
        request.providerCampaignId !== null &&
        request.providerCampaignId !== correlationId
      ) {
        return {
          outcome: "rejected",
          code: "provider_campaign_fingerprint_mismatch",
        };
      }
      return {
        outcome: "prepared",
        providerCampaignId: correlationId,
        foundrySendProof: await foundrySendProof(request, correlationId),
      };
    },
    async sendTest(request) {
      const sender = expectedSender(request, senders);
      const correlationId = providerCorrelationId(request.executionId);
      const sendProof = request.foundrySendProof;
      if (sender === null) {
        return { outcome: "rejected", code: "provider_sender_unmapped" };
      }
      if (
        request.providerCampaignId !== correlationId ||
        sendProof === null ||
        sendProof !== await foundrySendProof(request, correlationId)
      ) {
        return {
          outcome: "rejected",
          code: "foundry_send_proof_invalid",
        };
      }
      try {
        // The same builder as a bulk send (ADR-0071). A test sends one
        // version per language, each to every test recipient, so the Owner
        // reads each language exactly as Brevo sends it.
        const versions = testMessageVersions(request);
        const sent = await fetcher(`${endpoint}/smtp/email`, {
          method: "POST",
          headers: headers(apiKey),
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify(
            brevoCampaignMessageBody({
              sender,
              emails: campaignEmails(request),
              versions,
              tag: request.executionId,
              idempotencyKey: request.executionId,
              custom:
                `foundry_execution:${request.executionId}` +
                `|foundry_proof:${sendProof}`,
            }),
          ),
        });
        if (sent.status !== 201) {
          if (sent.ok || outcomeCouldBeAmbiguous(sent.status)) {
            return {
              outcome: "ambiguous",
              providerCampaignId: correlationId,
              foundrySendProof: sendProof,
              ...(sent.status === 429
                ? { code: "provider_rate_limited" }
                : {}),
            } as const;
          }
          return {
            outcome: "rejected",
            code: "provider_test_rejected",
          } as const;
        }
        const messageIds = brevoAcceptedMessageIds(
          await json(sent),
          versions.length,
        );
        if (messageIds === null) {
          return {
            outcome: "ambiguous",
            providerCampaignId: correlationId,
            foundrySendProof: sendProof,
          } as const;
        }
        return accepted(request, testMessageIdsKey(messageIds));
      } catch {
        return {
          outcome: "ambiguous",
          providerCampaignId: correlationId,
          foundrySendProof: sendProof,
        };
      }
    },
    async reconcileTest({ request, providerCampaignId }) {
      const correlationId = providerCorrelationId(request.executionId);
      if (
        providerCampaignId !== null &&
        providerCampaignId !== correlationId
      ) {
        return {
          outcome: "rejected",
          code: "provider_campaign_fingerprint_mismatch",
        };
      }
      const sender = expectedSender(request, senders);
      if (sender === null) {
        return { outcome: "rejected", code: "provider_sender_unmapped" };
      }
      if (
        request.foundrySendProof === null ||
        request.foundrySendProof !==
          await foundrySendProof(request, correlationId)
      ) {
        return {
          outcome: "ambiguous",
          ...(providerCampaignId === null ? {} : { providerCampaignId }),
        };
      }
      try {
        const eventsResponse = await fetcher(
          `${endpoint}/smtp/statistics/events?` +
            `tags=${encodeURIComponent(JSON.stringify([
              request.executionId,
            ]))}&limit=5000&sort=desc`,
          {
            method: "GET",
            headers: headers(apiKey),
            signal: AbortSignal.timeout(30_000),
          },
        );
        if (!eventsResponse.ok) {
          return {
            outcome: "ambiguous",
            providerCampaignId: correlationId,
            foundrySendProof: request.foundrySendProof,
            ...(eventsResponse.status === 429
              ? { code: "provider_rate_limited" }
              : {}),
          } as const;
        }
        const eventsBody = await json(eventsResponse) as {
          events?: ReadonlyArray<{
            email?: unknown;
            event?: unknown;
            messageId?: unknown;
            from?: unknown;
            tag?: unknown;
          }>;
        } | null;
        const senderEmail = recipientAddress(sender.email);
        // One message per language, each to every test recipient.
        const expectedEmails = campaignEmails(request);
        const events = (eventsBody?.events ?? []).filter(
          (event) => event.tag === request.executionId,
        );
        if (events.length === 0) {
          return {
            outcome: "ambiguous",
            providerCampaignId: correlationId,
            foundrySendProof: request.foundrySendProof,
          };
        }
        const expectedRecipients = new Set(
          request.recipients.map((recipient) =>
            recipient.address.trim().toLowerCase()
          ),
        );
        const eventRecipients = new Set(
          events.map((event) => recipientAddress(event.email)),
        );
        const messageIds = new Set(
          events.map((event) => providerMessageId(event.messageId)),
        );
        const observedMessageIds = new Set(
          [...messageIds].filter(
            (messageId): messageId is string => messageId !== null,
          ),
        );
        const eventSenders = new Set(
          events.map((event) => recipientAddress(event.from)),
        );
        const conflictingEvents =
          [...eventRecipients].some(
            (address) =>
              address !== null && !expectedRecipients.has(address),
          ) ||
          observedMessageIds.size > expectedEmails.length ||
          [...eventSenders].some(
            (address) => address !== null && address !== senderEmail,
          );
        if (conflictingEvents) {
          return {
            outcome: "rejected",
            code: "provider_campaign_fingerprint_mismatch",
          };
        }
        if (
          senderEmail === null ||
          eventRecipients.has(null) ||
          eventSenders.has(null) ||
          eventRecipients.size !== expectedRecipients.size ||
          eventSenders.size !== 1
        ) {
          return {
            outcome: "ambiguous",
            providerCampaignId: correlationId,
            foundrySendProof: request.foundrySendProof,
          };
        }
        const terminalNonDeliveryEvents = new Set([
          "blocked",
          "error",
          "hardBounces",
          "invalid",
        ]);
        const deliveryEvidenceEvents = new Set([
          "clicks",
          "delivered",
          "loadedByProxy",
          "opened",
          "spam",
          "unique_opened",
          "unsubscribed",
        ]);
        const everyRecipientDefinitelyNotDelivered =
          [...expectedRecipients].every((address) =>
            events.some(
              (event) =>
                recipientAddress(event.email) === address &&
                typeof event.event === "string" &&
                terminalNonDeliveryEvents.has(event.event),
            )
          );
        const anyRecipientDelivered = events.some(
          (event) =>
            typeof event.event === "string" &&
            deliveryEvidenceEvents.has(event.event),
        );
        if (
          everyRecipientDefinitelyNotDelivered &&
          !anyRecipientDelivered
        ) {
          return {
            outcome: "rejected",
            code: "provider_test_definitively_not_delivered",
          };
        }
        if (
          messageIds.has(null) ||
          observedMessageIds.size !== expectedEmails.length
        ) {
          return {
            outcome: "ambiguous",
            providerCampaignId: correlationId,
            foundrySendProof: request.foundrySendProof,
          };
        }
        const ambiguous = {
          outcome: "ambiguous",
          providerCampaignId: correlationId,
          foundrySendProof: request.foundrySendProof,
        } as const;
        const mismatch = {
          outcome: "rejected",
          code: "provider_campaign_fingerprint_mismatch",
        } as const;
        // Each message must be exactly one language's email, and each
        // language's email exactly one message.
        const matchedLanguages = new Set<string>();
        for (const messageId of observedMessageIds) {
          const verdict = await verifyTestMessage(messageId);
          if (verdict.outcome !== "matched") {
            return verdict.outcome === "mismatch"
              ? mismatch
              : {
                  ...ambiguous,
                  ...(verdict.rateLimited
                    ? { code: "provider_rate_limited" as const }
                    : {}),
                };
          }
          if (matchedLanguages.has(verdict.language)) return mismatch;
          matchedLanguages.add(verdict.language);
        }
        const expectedWebhookRecipients = new Set(
          await Promise.all(
            request.recipients.map((recipient) =>
              brevoTestRecipientFingerprint(
                installationProofKey,
                recipient.address,
              )
            ),
          ),
        );
        const proofBearingEvidence = await webhookEvidence.listVerified({
          executionId: request.executionId,
          foundrySendProof: request.foundrySendProof,
        });
        const conflictingWebhookEvidence =
          proofBearingEvidence.some(
            (event) =>
              !observedMessageIds.has(event.providerMessageId) ||
              !expectedWebhookRecipients.has(event.recipientFingerprint),
          );
        if (conflictingWebhookEvidence) return mismatch;
        // Every test recipient's copy of every language's message has
        // authenticated webhook proof.
        const covered = new Set(
          proofBearingEvidence.map(
            (event) =>
              `${event.providerMessageId}\u0000${event.recipientFingerprint}`,
          ),
        );
        if (
          [...observedMessageIds].some((messageId) =>
            [...expectedWebhookRecipients].some(
              (fingerprint) => !covered.has(`${messageId}\u0000${fingerprint}`),
            ),
          )
        ) {
          return ambiguous;
        }
        return accepted(request, testMessageIdsKey([...observedMessageIds]));

        /**
         * Read one sent message back from Brevo: its rows and the content of
         * each row. It matches when every test recipient got it, and its
         * subject and body are exactly one language's email.
         */
        async function verifyTestMessage(
          messageId: string,
        ): Promise<
          | Readonly<{ outcome: "matched"; language: string }>
          | Readonly<{ outcome: "mismatch" }>
          | Readonly<{ outcome: "ambiguous"; rateLimited: boolean }>
        > {
          const emailListResponse = await fetcher(
            `${endpoint}/smtp/emails?messageId=${encodeURIComponent(messageId)}`,
            {
              method: "GET",
              headers: headers(apiKey),
              signal: AbortSignal.timeout(30_000),
            },
          );
          if (!emailListResponse.ok) {
            return {
              outcome: "ambiguous",
              rateLimited: emailListResponse.status === 429,
            };
          }
          const emailList = await json(emailListResponse) as {
            transactionalEmails?: ReadonlyArray<{
              email?: unknown;
              messageId?: unknown;
              subject?: unknown;
              uuid?: unknown;
            }>;
          } | null;
          const rows = emailList?.transactionalEmails ?? [];
          const listedRecipients = new Set(
            rows.map((row) => recipientAddress(row.email)),
          );
          const subjects = new Set(
            expectedEmails.map((email) => email.subject),
          );
          const conflictingRows =
            [...listedRecipients].some(
              (address) =>
                address !== null && !expectedRecipients.has(address),
            ) ||
            rows.some(
              (row) =>
                (row.messageId !== undefined &&
                  row.messageId !== null &&
                  row.messageId !== messageId) ||
                (row.subject !== undefined &&
                  row.subject !== null &&
                  (typeof row.subject !== "string" ||
                    !subjects.has(row.subject))),
            );
          if (conflictingRows) return { outcome: "mismatch" };
          const subject = rows[0]?.subject;
          if (
            rows.length !== expectedRecipients.size ||
            listedRecipients.has(null) ||
            listedRecipients.size !== expectedRecipients.size ||
            typeof subject !== "string" ||
            rows.some(
              (row) =>
                row.messageId !== messageId ||
                row.subject !== subject ||
                typeof row.uuid !== "string" ||
                row.uuid.length === 0,
            )
          ) {
            return { outcome: "ambiguous", rateLimited: false };
          }
          const contentResponses = await Promise.all(
            rows.map((row) =>
              fetcher(
                `${endpoint}/smtp/emails/${encodeURIComponent(
                  row.uuid as string,
                )}`,
                {
                  method: "GET",
                  headers: headers(apiKey),
                  signal: AbortSignal.timeout(30_000),
                },
              )
            ),
          );
          if (contentResponses.some((response) => !response.ok)) {
            return {
              outcome: "ambiguous",
              rateLimited: contentResponses.some(
                (response) => response.status === 429,
              ),
            };
          }
          const contents = await Promise.all(
            contentResponses.map((response) => json(response)),
          ) as ReadonlyArray<{
            email?: unknown;
            subject?: unknown;
            body?: unknown;
          } | null>;
          const candidates = expectedEmails.filter(
            (email) => email.subject === subject,
          );
          const contentRecipients = new Set(
            contents.map((content) =>
              recipientAddress(content?.email)
            ),
          );
          const conflictingContents =
            [...contentRecipients].some(
              (address) =>
                address !== null && !expectedRecipients.has(address),
            ) ||
            contents.some(
              (content) =>
                content !== null &&
                ((content.subject !== undefined &&
                  content.subject !== null &&
                  content.subject !== subject) ||
                  (content.body !== undefined &&
                    content.body !== null &&
                    !candidates.some(
                      (email) => email.htmlContent === content.body,
                    ))),
            );
          if (conflictingContents) return { outcome: "mismatch" };
          const body = contents[0]?.body;
          const language = candidates.find(
            (email) => email.htmlContent === body,
          )?.language;
          if (
            language === undefined ||
            contentRecipients.has(null) ||
            contentRecipients.size !== expectedRecipients.size ||
            contents.some(
              (content) =>
                content === null ||
                content.subject !== subject ||
                content.body !== body,
            )
          ) {
            return { outcome: "ambiguous", rateLimited: false };
          }
          return { outcome: "matched", language };
        }
      } catch {
        return {
          outcome: "ambiguous",
          providerCampaignId: correlationId,
          foundrySendProof: request.foundrySendProof,
        };
      }
    },
  };
  return Object.freeze(adapter);
}
