import { sha256CanonicalJson } from "./deterministic-hash";
import type { CampaignId, CampaignRevisionId } from "./campaign";
import {
  bulkSendEarlierAttemptNotRuledOutReason,
  bulkSendOwnerRevokedReason,
  bulkSendRevisionChangedReason,
  bulkSendOperationIsReplaceable,
  campaignDeliveryAttemptedEventTypes,
  CampaignBulkDeliveryError,
  type CampaignBulkAuthorization,
  type CampaignBulkSchedule,
  type CampaignBulkSendOperation,
  type CampaignBulkStateStore,
  type VerifiedCampaignDeliveryEvent,
} from "./campaign-bulk-delivery";

type Receipt<T> = Readonly<{ inputHash: string; value: T }>;

export function createInMemoryCampaignBulkStateStore({
  currentRevision,
  activeOwners,
  activeSubscribers,
  clock = () => new Date(),
}: {
  currentRevision(campaignId: CampaignId): CampaignRevisionId;
  activeOwners: Set<string>;
  activeSubscribers: Set<string>;
  /** The time the mirrored database triggers write. */
  clock?: () => Date;
}): CampaignBulkStateStore {
  const authorizations = new Map<string, CampaignBulkAuthorization>();
  const schedules = new Map<string, CampaignBulkSchedule>();
  // Every write to an operation goes through `set`. It gives a new
  // operation row version 0 and advances an existing one's by one, the same
  // rule migration 0044 holds the D1 store to. A claim compares the version
  // the caller read (#478).
  const operations = new (class extends Map<string, CampaignBulkSendOperation> {
    override set(id: string, next: CampaignBulkSendOperation) {
      const prior = super.get(id);
      return super.set(
        id,
        Object.freeze({
          ...next,
          rowVersion: prior === undefined ? 0 : prior.rowVersion + 1,
        }),
      );
    }
  })();
  const authorizationReceipts = new Map<
    string,
    Receipt<CampaignBulkAuthorization>
  >();
  const scheduleReceipts = new Map<string, Receipt<CampaignBulkSchedule>>();
  const sendReceipts = new Map<string, Receipt<CampaignBulkSendOperation>>();
  const events = new Map<string, VerifiedCampaignDeliveryEvent>();

  // The campaign's one send that can still run, other than `exceptId`. A
  // replaceable operation never counts (#440, migration 0044).
  function liveOperation(campaignId: CampaignId, exceptId?: string) {
    return (
      [...operations.values()].find(
        (existing) =>
          existing.campaignId === campaignId &&
          existing.id !== exceptId &&
          !bulkSendOperationIsReplaceable(existing),
      ) ?? null
    );
  }

  function replay<T>(
    receipts: Map<string, Receipt<T>>,
    key: string,
    inputHash: string,
  ) {
    const prior = receipts.get(key);
    if (prior === undefined) return null;
    if (prior.inputHash !== inputHash) {
      throw new CampaignBulkDeliveryError("bulk_idempotency_key_reused");
    }
    return Object.freeze({ value: prior.value, replayed: true });
  }

  // The revision each campaign had when this store last looked, so a change
  // is seen once, as the database trigger sees one update.
  const seenRevisions = new Map<CampaignId, CampaignRevisionId>();

  function revisionOf(campaignId: CampaignId) {
    try {
      return currentRevision(campaignId);
    } catch {
      return null;
    }
  }

  /**
   * Apply what migration 0023's triggers do in D1 when a campaign is saved
   * (`campaign_edit_invalidates_bulk_authority`) or an Owner loses access
   * (`campaign_owner_revocation_invalidates_bulk_authority`). D1 runs them
   * when the change is written. This store learns of a change only through
   * `currentRevision` and `activeOwners`, so it applies them before each
   * call. The store contract suite holds both stores to the same result.
   */
  function settle() {
    const now = clock().toISOString();
    const campaigns = new Set<CampaignId>([
      ...[...authorizations.values()].map(({ campaignId }) => campaignId),
      ...[...schedules.values()].map(({ campaignId }) => campaignId),
      ...[...operations.values()].map(({ campaignId }) => campaignId),
    ]);
    for (const campaignId of campaigns) {
      const current = revisionOf(campaignId);
      if (current === null) continue;
      const seen = seenRevisions.get(campaignId);
      seenRevisions.set(campaignId, current);
      if (seen === undefined || seen === current) continue;
      for (const row of authorizations.values()) {
        if (row.campaignId === campaignId && row.state === "active") {
          authorizations.set(
            row.id,
            Object.freeze({ ...row, state: "invalidated", invalidatedAt: now }),
          );
        }
      }
      for (const row of schedules.values()) {
        if (
          row.campaignId === campaignId &&
          (row.state === "active" || row.state === "claimed")
        ) {
          schedules.set(
            row.id,
            Object.freeze({ ...row, state: "blocked", updatedAt: now }),
          );
        }
      }
      for (const row of operations.values()) {
        if (row.campaignId === campaignId && row.state === "preparing") {
          operations.set(
            row.id,
            Object.freeze({
              ...row,
              state: "blocked",
              detail: bulkSendRevisionChangedReason,
              leaseToken: null,
              leaseExpiresAt: null,
              updatedAt: now,
            }),
          );
        }
      }
    }
    const revoked = new Set<string>();
    for (const row of authorizations.values()) {
      if (row.state === "active" && !activeOwners.has(row.ownerActorId)) {
        authorizations.set(
          row.id,
          Object.freeze({ ...row, state: "invalidated", invalidatedAt: now }),
        );
        revoked.add(row.id);
      }
    }
    for (const row of schedules.values()) {
      if (
        revoked.has(row.authorizationId) &&
        (row.state === "active" || row.state === "claimed")
      ) {
        schedules.set(
          row.id,
          Object.freeze({ ...row, state: "blocked", updatedAt: now }),
        );
      }
    }
    for (const row of operations.values()) {
      if (revoked.has(row.authorizationId) && row.state === "preparing") {
        operations.set(
          row.id,
          Object.freeze({
            ...row,
            state: "blocked",
            detail: bulkSendOwnerRevokedReason,
            leaseToken: null,
            leaseExpiresAt: null,
            updatedAt: now,
          }),
        );
      }
    }
  }

  const store: CampaignBulkStateStore = Object.freeze({
    async recordAudit() {},
    async findAuthorizationByRequest({ ownerActorId, requestId }) {
      return authorizationReceipts.get(`${ownerActorId}:${requestId}`) ?? null;
    },
    async findAuthorization({ authorizationId }) {
      return authorizations.get(authorizationId) ?? null;
    },
    async saveAuthorization({ requestId, inputHash, authorization }) {
      const receiptKey = `${authorization.ownerActorId}:${requestId}`;
      const prior = replay(authorizationReceipts, receiptKey, inputHash);
      if (prior !== null) return prior;
      if (
        currentRevision(authorization.campaignId) !==
          authorization.campaignRevisionId ||
        !activeOwners.has(authorization.ownerActorId)
      ) {
        throw new CampaignBulkDeliveryError("bulk_authorization_stale");
      }
      for (const existing of authorizations.values()) {
        if (
          existing.campaignId === authorization.campaignId &&
          existing.state === "active"
        ) {
          throw new CampaignBulkDeliveryError("bulk_authorization_exists");
        }
      }
      authorizations.set(authorization.id, authorization);
      authorizationReceipts.set(receiptKey, {
        inputHash,
        value: authorization,
      });
      return Object.freeze({ value: authorization, replayed: false });
    },
    async activateSchedule({ requestId, inputHash, schedule }) {
      const prior = replay(scheduleReceipts, requestId, inputHash);
      if (prior !== null) return prior;
      const authority = authorizations.get(schedule.authorizationId);
      if (
        authority === undefined ||
        authority.state !== "active" ||
        authority.campaignId !== schedule.campaignId ||
        authority.ownerActorId !== schedule.activatedBy ||
        currentRevision(schedule.campaignId) !== authority.campaignRevisionId ||
        !activeOwners.has(schedule.activatedBy)
      ) {
        throw new CampaignBulkDeliveryError("bulk_authorization_stale");
      }
      if (liveOperation(schedule.campaignId) !== null) {
        throw new CampaignBulkDeliveryError("bulk_send_already_exists");
      }
      for (const existing of schedules.values()) {
        if (
          existing.campaignId === schedule.campaignId &&
          existing.state === "active"
        ) {
          schedules.set(
            existing.id,
            Object.freeze({
              ...existing,
              state: "cancelled",
              updatedAt: schedule.createdAt,
            }),
          );
        }
      }
      schedules.set(schedule.id, schedule);
      scheduleReceipts.set(requestId, { inputHash, value: schedule });
      return Object.freeze({ value: schedule, replayed: false });
    },
    async cancelSchedule({ ownerActorId, scheduleId, now }) {
      const schedule = schedules.get(scheduleId);
      if (
        schedule === undefined ||
        schedule.activatedBy !== ownerActorId ||
        schedule.state !== "active" ||
        !activeOwners.has(ownerActorId)
      ) {
        throw new CampaignBulkDeliveryError("bulk_schedule_not_cancellable");
      }
      const cancelled: CampaignBulkSchedule = Object.freeze({
        ...schedule,
        state: "cancelled",
        updatedAt: now,
      });
      schedules.set(scheduleId, cancelled);
      return cancelled;
    },
    async createSendOperation({ requestId, inputHash, operation }) {
      const prior = replay(sendReceipts, requestId, inputHash);
      if (prior !== null) return prior;
      const authority = authorizations.get(operation.authorizationId);
      if (
        authority === undefined ||
        authority.state !== "active" ||
        authority.campaignRevisionId !== operation.campaignRevisionId ||
        currentRevision(operation.campaignId) !==
          operation.campaignRevisionId ||
        !activeOwners.has(authority.ownerActorId)
      ) {
        throw new CampaignBulkDeliveryError("bulk_authorization_stale");
      }
      if (liveOperation(operation.campaignId) !== null) {
        throw new CampaignBulkDeliveryError("bulk_send_already_exists");
      }
      for (const [scheduleId, schedule] of schedules) {
        if (
          schedule.authorizationId === operation.authorizationId &&
          schedule.state === "active"
        ) {
          schedules.set(
            scheduleId,
            Object.freeze({
              ...schedule,
              state: "cancelled",
              updatedAt: operation.createdAt,
            }),
          );
        }
      }
      operations.set(operation.id, operation);
      const created = operations.get(operation.id)!;
      sendReceipts.set(requestId, { inputHash, value: created });
      return Object.freeze({ value: created, replayed: false });
    },
    async claimDueSchedule({
      now,
      latenessCutoff,
      leaseToken,
      leaseExpiresAt,
      createOperationId,
    }) {
      for (let scanned = 0; scanned < 100; scanned += 1) {
        const due = [...schedules.values()]
          .filter(
            (schedule) =>
              schedule.state === "active" && schedule.executeAtUtc <= now,
          )
          .sort(
            (left, right) =>
              left.executeAtUtc.localeCompare(right.executeAtUtc) ||
              left.id.localeCompare(right.id),
          )[0];
        if (due === undefined) return null;
        const authority = authorizations.get(due.authorizationId);
        if (
          due.executeAtUtc < latenessCutoff ||
          authority === undefined ||
          authority.state !== "active" ||
          currentRevision(due.campaignId) !== authority.campaignRevisionId ||
          !activeOwners.has(authority.ownerActorId) ||
          liveOperation(due.campaignId) !== null
        ) {
          schedules.set(
            due.id,
            Object.freeze({
              ...due,
              state: due.executeAtUtc < latenessCutoff ? "missed" : "blocked",
              updatedAt: now,
            }),
          );
          continue;
        }
        const operationId = createOperationId();
        const stableSendKey = await sha256CanonicalJson({
          version: "foundry.campaign-bulk-send.v1",
          siteId: due.siteId,
          operationId,
          scheduleId: due.id,
          scheduledInstant: due.executeAtUtc,
        });
        const operation: CampaignBulkSendOperation = Object.freeze({
          id: operationId,
          siteId: due.siteId,
          campaignId: due.campaignId,
          campaignRevisionId: authority.campaignRevisionId,
          authorizationId: authority.id,
          scheduleId: due.id,
          scheduledInstant: due.executeAtUtc,
          stableSendKey,
          state: "preparing",
          attempt: 1,
          leaseToken,
          leaseExpiresAt,
          audienceSnapshot: null,
          sendArtifact: null,
          sendArtifactHash: null,
          sendArtifactCommitSha: null,
          providerCampaignId: null,
          providerMessageId: null,
          providerSendProof: null,
          providerVerification: null,
          providerAbsenceConfirmedAt: null,
          rowVersion: 0,
          detail: null,
          createdAt: now,
          updatedAt: now,
        });
        schedules.set(
          due.id,
          Object.freeze({
            ...due,
            state: "claimed",
            updatedAt: now,
          }),
        );
        operations.set(operation.id, operation);
        return operations.get(operation.id)!;
      }
      return null;
    },
    async findOperation({ operationId }) {
      return operations.get(operationId) ?? null;
    },
    async listReconciliationCandidates({ now, sentReportingCutoff, limit }) {
      return [...operations.values()]
        .filter(
          (operation) =>
            operation.state === "ambiguous" ||
            operation.state === "provider_queued" ||
            ((operation.state === "preparing" ||
              operation.state === "attempting") &&
              (operation.leaseExpiresAt === null ||
                operation.leaseExpiresAt <= now)) ||
            (operation.state === "sent" &&
              operation.updatedAt > sentReportingCutoff),
        )
        .sort(
          (left, right) =>
            left.updatedAt.localeCompare(right.updatedAt) ||
            left.id.localeCompare(right.id),
        )
        .slice(0, limit);
    },
    async claimOperation({
      operationId,
      expectedCampaignRevisionId,
      expectedOwnerActorId,
      expectedRowVersion,
      now,
      heldLeaseToken,
      leaseToken,
      leaseExpiresAt,
    }) {
      const operation = operations.get(operationId);
      if (operation === undefined) return null;
      // Only the row the caller read. Every write advances the row version,
      // so an executor that read it before any other write takes nothing
      // (#478).
      if (operation.rowVersion !== expectedRowVersion) return null;
      const authority = authorizations.get(operation.authorizationId);
      if (
        authority === undefined ||
        authority.state !== "active" ||
        authority.ownerActorId !== expectedOwnerActorId ||
        operation.campaignRevisionId !== expectedCampaignRevisionId ||
        currentRevision(operation.campaignId) !== expectedCampaignRevisionId ||
        !activeOwners.has(expectedOwnerActorId) ||
        // A live lease belongs to whoever holds it, and only a caller that can
        // present its token is that holder.
        (operation.leaseExpiresAt !== null &&
          operation.leaseExpiresAt > now &&
          operation.leaseToken !== heldLeaseToken)
      ) {
        return null;
      }
      if (
        operation.state !== "preparing" &&
        operation.state !== "attempting" &&
        operation.state !== "ambiguous" &&
        operation.state !== "failed" &&
        operation.state !== "blocked"
      ) {
        return null;
      }
      // A blocked operation the provider confirmed absent is never sent
      // again, and a replaceable one may run again only while no other send
      // of the campaign can run (#440).
      if (
        operation.state === "blocked" &&
        (operation.providerAbsenceConfirmedAt !== null ||
          liveOperation(operation.campaignId, operation.id) !== null)
      ) {
        return null;
      }
      const claimed = Object.freeze({
        ...operation,
        state:
          operation.state === "failed" || operation.state === "blocked"
            ? ("preparing" as const)
            : operation.state,
        attempt: operation.attempt + 1,
        leaseToken,
        leaseExpiresAt,
        updatedAt: now,
      });
      operations.set(operationId, claimed);
      return operations.get(operationId)!;
    },
    async saveAudienceSnapshot({
      operation,
      snapshot,
      sendArtifact,
      sendArtifactHash,
      now,
    }) {
      const current = operations.get(operation.id);
      if (
        current?.leaseToken !== operation.leaseToken ||
        current.leaseExpiresAt === null ||
        current.leaseExpiresAt <= now ||
        // Once a provider attempt has opened, the snapshot and artifact it was
        // built from are the immutable record of what was requested.
        (current.providerSendProof !== null &&
          (current.audienceSnapshot?.fingerprint !== snapshot.fingerprint ||
            current.sendArtifactHash !== sendArtifactHash))
      ) {
        return null;
      }
      const saved = Object.freeze({
        ...current,
        audienceSnapshot: snapshot,
        sendArtifact,
        sendArtifactHash,
        // A replacement artifact needs its own commit; the superseded commit
        // stays in Git history untouched.
        sendArtifactCommitSha:
          current.sendArtifactHash === sendArtifactHash
            ? current.sendArtifactCommitSha
            : null,
        updatedAt: now,
      });
      operations.set(operation.id, saved);
      return operations.get(operation.id)!;
    },
    async recordArtifactPublication({ operation, outcome, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        current.leaseToken !== operation.leaseToken
      ) {
        throw new CampaignBulkDeliveryError("bulk_execution_lease_lost");
      }
      const recorded = Object.freeze({
        ...current,
        state:
          outcome.outcome === "failed" ? ("blocked" as const) : current.state,
        sendArtifactCommitSha:
          outcome.outcome === "committed"
            ? outcome.commitSha
            : current.sendArtifactCommitSha,
        detail: "code" in outcome ? outcome.code : null,
        leaseToken: outcome.outcome === "committed" ? current.leaseToken : null,
        leaseExpiresAt:
          outcome.outcome === "committed" ? current.leaseExpiresAt : null,
        updatedAt: now,
      });
      operations.set(operation.id, recorded);
      return operations.get(operation.id)!;
    },
    async releaseLease({ operation, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        current.leaseToken !== operation.leaseToken ||
        current.providerSendProof !== null
      ) {
        return;
      }
      operations.set(
        operation.id,
        Object.freeze({
          ...current,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now,
        }),
      );
    },
    async recordPreparationRefusal({ operation, reason, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        operation.leaseToken === null ||
        current.leaseToken !== operation.leaseToken ||
        current.state !== "preparing" ||
        current.providerSendProof !== null
      ) {
        throw new CampaignBulkDeliveryError("bulk_execution_lease_lost");
      }
      const recorded = Object.freeze({
        ...current,
        state: "blocked" as const,
        detail: reason,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      operations.set(operation.id, recorded);
      return operations.get(operation.id)!;
    },
    async recordProviderAbsence({ operation, reason, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        (current.state !== "attempting" && current.state !== "ambiguous") ||
        current.providerSendProof === null ||
        current.providerAbsenceConfirmedAt !== null ||
        // The provider showed this attempt went out, so it was sent.
        current.providerVerification !== null ||
        current.updatedAt !== operation.updatedAt ||
        (current.leaseExpiresAt !== null && current.leaseExpiresAt > now)
      ) {
        return null;
      }
      const ended: CampaignBulkSendOperation = Object.freeze({
        ...current,
        state: "blocked",
        detail: reason,
        providerAbsenceConfirmedAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      operations.set(operation.id, ended);
      return operations.get(operation.id)!;
    },
    async recordEarlierAttemptNotRuledOut({ operation, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        operation.leaseToken === null ||
        current.leaseToken !== operation.leaseToken ||
        current.state !== "preparing" ||
        current.providerSendProof !== null
      ) {
        throw new CampaignBulkDeliveryError("bulk_execution_lease_lost");
      }
      const ended: CampaignBulkSendOperation = Object.freeze({
        ...current,
        state: "failed",
        detail: bulkSendEarlierAttemptNotRuledOutReason,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      operations.set(operation.id, ended);
      return operations.get(operation.id)!;
    },
    async listConfirmedAbsentOperations({ campaignId }) {
      return [...operations.values()]
        .filter(
          (existing) =>
            existing.campaignId === campaignId &&
            existing.providerAbsenceConfirmedAt !== null,
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) ||
            left.id.localeCompare(right.id),
        );
    },
    async beginProviderAttempt({
      operation,
      activeSubscriberIds: ids,
      providerCampaignId,
      providerSendProof,
      now,
    }) {
      const current = operations.get(operation.id);
      if (
        current?.leaseToken !== operation.leaseToken ||
        current.leaseExpiresAt === null ||
        current.leaseExpiresAt <= now ||
        // An attempt the provider showed went out is never sent again (#478).
        current.providerVerification !== null ||
        current.audienceSnapshot === null ||
        current.sendArtifactCommitSha === null ||
        (current.providerCampaignId !== null &&
          current.providerCampaignId !== providerCampaignId) ||
        (current.providerSendProof !== null &&
          current.providerSendProof !== providerSendProof) ||
        current.audienceSnapshot.subscriberIds.length !== ids.length ||
        ids.some(
          (id, index) =>
            id !== current.audienceSnapshot!.subscriberIds[index] ||
            !activeSubscribers.has(id),
        )
      ) {
        return null;
      }
      const attempting: CampaignBulkSendOperation = Object.freeze({
        ...current,
        state: "attempting",
        providerCampaignId,
        providerSendProof,
        updatedAt: now,
      });
      operations.set(operation.id, attempting);
      return operations.get(operation.id)!;
    },
    async recordProviderOutcome({ operation, outcome, now }) {
      const current = operations.get(operation.id);
      if (
        current === undefined ||
        current.leaseToken !== operation.leaseToken
      ) {
        throw new CampaignBulkDeliveryError("bulk_execution_lease_lost");
      }
      const state =
        outcome.outcome === "accepted"
          ? "provider_queued"
          : outcome.outcome === "verified"
            ? current.state === "provider_queued"
              ? "provider_queued"
              : "ambiguous"
            : outcome.outcome === "ambiguous"
              ? "ambiguous"
              : "failed";
      if (
        outcome.outcome === "verified" &&
        (outcome.providerMessageIds.length === 0 ||
          outcome.providerMessageIds.some(
            (id) => id.trim() === "" || id.length > 512,
          ) ||
          new Set(outcome.providerMessageIds).size !==
            outcome.providerMessageIds.length)
      ) {
        throw new CampaignBulkDeliveryError(
          "bulk_provider_evidence_invalid",
        );
      }
      if (
        outcome.outcome === "verified" &&
        current.providerVerification !== null &&
        JSON.stringify(current.providerVerification.providerMessageIds) !==
          JSON.stringify([...new Set(outcome.providerMessageIds)].sort())
      ) {
        throw new CampaignBulkDeliveryError("bulk_provider_evidence_invalid");
      }
      const recorded: CampaignBulkSendOperation = Object.freeze({
        ...current,
        state,
        providerCampaignId:
          "providerCampaignId" in outcome
            ? outcome.providerCampaignId
            : current.providerCampaignId,
        providerMessageId:
          outcome.outcome === "accepted"
            ? outcome.providerMessageId
            : outcome.outcome === "verified" &&
                outcome.providerMessageIds.length === 1
              ? outcome.providerMessageIds[0]!
              : current.providerMessageId,
        providerVerification:
          outcome.outcome === "verified"
            ? (current.providerVerification ??
              Object.freeze({
                providerMessageIds: Object.freeze(
                  [...new Set(outcome.providerMessageIds)].sort(),
                ),
                verifiedAt: now,
              }))
            : current.providerVerification,
        detail: "code" in outcome ? outcome.code : null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      operations.set(operation.id, recorded);
      return operations.get(operation.id)!;
    },
    async recordEvent(event) {
      const prior = events.get(event.eventId);
      if (prior !== undefined) {
        return prior.payloadFingerprint === event.payloadFingerprint
          ? "duplicate"
          : "conflict";
      }
      const operation = operations.get(event.operationId);
      if (
        operation === undefined ||
        operation.providerCampaignId !== event.providerCampaignId ||
        operation.audienceSnapshot === null ||
        (event.source === "webhook" &&
          operation.providerSendProof !== event.providerSendProof) ||
        (event.source === "poll" && event.providerSendProof !== null) ||
        !operation.audienceSnapshot.recipients.some(
          ({ identityKey }) => identityKey === event.recipientIdentityKey,
        )
      ) {
        throw new CampaignBulkDeliveryError("bulk_delivery_event_unmatched");
      }
      events.set(event.eventId, event);
      return "recorded";
    },
    async findCampaignBulkState({ campaignId }) {
      const forCampaign = <T extends { campaignId: CampaignId }>(
        rows: Map<string, T>,
        keep: (row: T) => boolean,
      ) =>
        [...rows.values()].find(
          (row) => row.campaignId === campaignId && keep(row),
        ) ?? null;
      return Object.freeze({
        authorization: forCampaign(
          authorizations,
          ({ state }) => state === "active",
        ),
        schedule: forCampaign(schedules, ({ state }) => state === "active"),
        operation:
          liveOperation(campaignId) ??
          [...operations.values()]
            .filter((row) => row.campaignId === campaignId)
            .sort(
              (left, right) =>
                right.createdAt.localeCompare(left.createdAt) ||
                right.id.localeCompare(left.id),
            )[0] ??
          null,
      });
    },
    async confirmProviderAcceptance({
      operationId,
      providerCampaignId,
      providerMessageIds,
      now,
    }) {
      const operation = operations.get(operationId);
      if (
        operation === undefined ||
        operation.providerCampaignId !== providerCampaignId ||
        operation.audienceSnapshot === null ||
        operation.providerSendProof === null ||
        operation.providerVerification === null
      ) {
        return null;
      }
      const normalizedProviderMessageIds = [
        ...new Set(providerMessageIds),
      ].sort();
      if (
        JSON.stringify(normalizedProviderMessageIds) !==
        JSON.stringify(operation.providerVerification.providerMessageIds)
      ) {
        return null;
      }
      const expectedIdentities = new Set(
        operation.audienceSnapshot.recipients.map(
          ({ identityKey }) => identityKey,
        ),
      );
      const expectedMessages = new Set(normalizedProviderMessageIds);
      const authenticated = [...events.values()].filter(
        (event) =>
          event.operationId === operationId &&
          event.source === "webhook" &&
          event.providerCampaignId === providerCampaignId &&
          event.providerSendProof === operation.providerSendProof &&
          // Only an event proving the provider attempted the message can be
          // evidence that this recipient was reached.
          campaignDeliveryAttemptedEventTypes.has(event.type) &&
          event.providerMessageId !== null &&
          expectedMessages.has(event.providerMessageId),
      );
      const observedIdentities = new Set(
        authenticated.map(({ recipientIdentityKey }) => recipientIdentityKey),
      );
      const observedMessages = new Set(
        authenticated.map(({ providerMessageId }) => providerMessageId!),
      );
      const unexpectedAuthenticated = [...events.values()].some(
        (event) =>
          event.operationId === operationId &&
          event.source === "webhook" &&
          event.providerCampaignId === providerCampaignId &&
          event.providerSendProof === operation.providerSendProof &&
          campaignDeliveryAttemptedEventTypes.has(event.type) &&
          (event.providerMessageId === null ||
            !expectedMessages.has(event.providerMessageId)),
      );
      if (
        unexpectedAuthenticated ||
        observedIdentities.size !== expectedIdentities.size ||
        [...expectedIdentities].some(
          (identity) => !observedIdentities.has(identity),
        ) ||
        observedMessages.size !== expectedMessages.size ||
        [...expectedMessages].some((message) => !observedMessages.has(message))
      ) {
        return null;
      }
      const sent = Object.freeze({
        ...operation,
        state: "sent" as const,
        updatedAt: now,
      });
      operations.set(operationId, sent);
      const authority = authorizations.get(operation.authorizationId);
      if (authority !== undefined && authority.state === "active") {
        authorizations.set(
          authority.id,
          Object.freeze({
            ...authority,
            state: "consumed",
          }),
        );
      }
      if (operation.scheduleId !== null) {
        const schedule = schedules.get(operation.scheduleId);
        if (schedule !== undefined && schedule.state === "claimed") {
          schedules.set(
            schedule.id,
            Object.freeze({
              ...schedule,
              state: "completed",
              updatedAt: now,
            }),
          );
        }
      }
      return operations.get(operationId)!;
    },
  });

  return Object.freeze(
    Object.fromEntries(
      Object.entries(store).map(([name, method]) => [
        name,
        (...args: unknown[]) => {
          settle();
          return (method as (...input: unknown[]) => unknown)(...args);
        },
      ]),
    ),
  ) as CampaignBulkStateStore;
}
