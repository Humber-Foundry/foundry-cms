import { describe, expect, it } from "vitest";

import {
  ContentPublicationIdempotencyError,
  createContentActorId,
  createContentApprovalFingerprint,
  createContentApprovalId,
  createContentPublicationId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createHumanMembershipId,
  createInMemoryContentPublicationStore,
  createInMemoryContentRevisionStore,
  type ContentApproval,
  type ContentPublication,
  type ContentPublicationStore,
  type ContentRevisionStore,
  type ContentWorkspaceId,
} from "@humber-foundry/application";
import { referenceSiteDefinition } from "@humber-foundry/site-definition";

import { createD1ContentPublicationStore } from "../d1-content-publication-store";
import { createD1ContentRevisionStore } from "../d1-content-revision-store";
import { useMigratedTestDatabase } from "../test-support/migrated-test-database";

// One case list for the content publication store. Every case runs against
// the in-memory store and the D1 store, so the two cannot drift apart (#429).
//
// The D1 store also reads the content revision tables: a later save makes an
// approval stale, and a stale approval blocks a claim. The in-memory
// publication store is not linked to an in-memory revision store, so those
// cases stay in d1-content-publication-store.test.ts.

const { database } = useMigratedTestDatabase(
  [
    "0001_human_access.sql",
    "0005_content_revisions.sql",
    "0007_content_publication.sql",
    "0008_media_assets.sql",
    "0009_content_publication_history_evidence.sql",
    "0010_content_publication_restore_identity.sql",
    "0011_blog_post_transition_audit.sql",
    "0012_content_approval_revision_hash.sql",
    "0013_blog_post_verified_state.sql",
    "0014_blog_post_artifact_fingerprints.sql",
    "0015_blog_post_render_artifacts.sql",
    "0017_mcp_readonly_connections.sql",
    "0018_mcp_draft_scopes.sql",
    "0019_mcp_preview_artifacts.sql",
    "0020_mcp_mutation_receipts.sql",
    "0022_blog_post_scheduling_archive.sql",
    "0024_mcp_publication_scopes.sql",
    "0040_content_workspace_media_references.sql",
  ],
  { compatibilityDate: "2026-07-26" },
);

const workspaceId = createContentWorkspaceId("workspace_publish");
const actorId = createContentActorId("membership-editor");
const membershipId = createHumanMembershipId("membership-editor");

type PublicationStoreFactory = Readonly<{
  name: string;
  /**
   * Make the site's editor membership, then return a publication store and
   * the revision store of the workspace it publishes.
   */
  begin: () => Promise<
    Readonly<{
      store: ContentPublicationStore;
      revisionStore: ContentRevisionStore;
    }>
  >;
}>;

const storeFactories: ReadonlyArray<PublicationStoreFactory> = [
  {
    name: "in-memory",
    async begin() {
      return {
        store: createInMemoryContentPublicationStore(),
        revisionStore: createInMemoryContentRevisionStore(),
      };
    },
  },
  {
    name: "D1",
    async begin() {
      await database.batch([
        database
          .prepare(
            `INSERT INTO human_users (id, email, created_at)
             VALUES ('user-editor', 'editor@example.test', ?1)`,
          )
          .bind("2026-07-27T09:59:00.000Z"),
        database
          .prepare(
            `INSERT INTO human_memberships (
               id, site_id, user_id, email, identity_issuer, identity_subject,
               role, status, created_at, updated_at
             ) VALUES (
               ?1, ?2, 'user-editor', 'editor@example.test',
               'https://access.example', 'editor', 'editor', 'active', ?3, ?3
             )`,
          )
          .bind(
            membershipId,
            referenceSiteDefinition.site.id,
            "2026-07-27T09:59:00.000Z",
          ),
      ]);
      return {
        store: createD1ContentPublicationStore(database),
        revisionStore: createD1ContentRevisionStore(
          database,
          referenceSiteDefinition.site.id,
          workspaceId,
        ),
      };
    },
  },
];

describe.each(storeFactories)("content publication store ($name)", (factory) => {
  async function begin() {
    const { store, revisionStore } = await factory.begin();
    const revisionApplication = createContentRevisionApplication({
      siteDefinition: referenceSiteDefinition,
      store: revisionStore,
      workspaceId,
      actorId,
      rendererVersion: "renderer-v1",
      productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
      now: () => "2026-07-27T10:00:00.000Z",
    });
    await revisionApplication.commands.create({
      actorId,
      workspaceId,
      idempotencyKey: "create-publication-store-1",
    });
    const revision = await revisionApplication.queries.getCurrent();
    const approval: ContentApproval = {
      id: createContentApprovalId(`approval_${"1".repeat(32)}`),
      workspaceId,
      revision: 0,
      fingerprint: await createContentApprovalFingerprint(
        revision,
        "channel-a",
      ),
      approvedBy: membershipId,
      approvedAt: "2026-07-27T10:01:00.000Z",
      invalidatedAt: null,
    };

    function publication(
      id: string,
      key: string,
      status: ContentPublication["status"] = "requested",
      targetWorkspaceId: ContentWorkspaceId = workspaceId,
    ): ContentPublication {
      return {
        id: createContentPublicationId(`publish_${id.repeat(32)}`),
        workspaceId: targetWorkspaceId,
        revision: 0,
        approvalId: approval.id,
        fingerprint: approval.fingerprint.value,
        idempotencyKey: key,
        requestedBy: membershipId,
        contributors: [actorId],
        expectedHead: "a".repeat(40),
        status,
        commitSha: null,
        deploymentId: null,
        deploymentRequestedAt: null,
        detail: null,
        leaseToken: `lease-${id}`,
        leaseExpiresAt: `2026-07-27T10:1${id}:00.000Z`,
        requestedAt: `2026-07-27T10:0${id}:00.000Z`,
        updatedAt: `2026-07-27T10:0${id}:00.000Z`,
      };
    }

    return { store, approval, publication };
  }

  // Moved from d1-content-publication-store.test.ts:140. The stored column
  // and the immutability trigger stay there.
  it("persists immutable approval evidence and supersedes it with an invalidation record", async () => {
    const { store, approval } = await begin();
    await store.saveApproval(approval);
    const next = {
      ...approval,
      id: createContentApprovalId(`approval_${"2".repeat(32)}`),
      fingerprint: {
        ...approval.fingerprint,
        value: "f".repeat(64),
      },
      approvedAt: "2026-07-27T10:02:00.000Z",
    };
    await store.saveApproval(next);

    await expect(store.findApproval(approval.id)).resolves.toEqual(
      expect.objectContaining({
        invalidatedAt: "2026-07-27T10:02:00.000Z",
      }),
    );
    await expect(store.findApproval(next.id)).resolves.toEqual(next);
  });

  // Moved from d1-content-publication-store.test.ts:643. The invalidation
  // reason row stays there.
  it("durably invalidates an approval when production changes", async () => {
    const { store, approval } = await begin();
    await store.saveApproval(approval);

    await expect(
      store.invalidateApproval({
        approvalId: approval.id,
        invalidatedAt: "2026-07-27T10:02:00.000Z",
        reason: "production_changed",
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: approval.id,
        invalidatedAt: "2026-07-27T10:02:00.000Z",
      }),
    );
    await expect(store.findApproval(approval.id)).resolves.toEqual(
      expect.objectContaining({
        invalidatedAt: "2026-07-27T10:02:00.000Z",
      }),
    );
  });

  // Moved from d1-content-publication-store.test.ts:688.
  it("claims one active publication globally and records a blocked contender", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const first = publication("1", "publish-d1-first-0001");
    const second = publication("2", "publish-d1-second-001");

    await expect(store.claimPublication(first)).resolves.toEqual({
      state: "claimed",
      publication: first,
    });
    await expect(store.findActivePublication()).resolves.toEqual(first);
    await expect(store.claimPublication(second)).resolves.toEqual({
      state: "blocked",
      publication: expect.objectContaining({
        id: second.id,
        status: "blocked",
        detail: "publication_in_progress",
      }),
    });
  });

  // Moved from d1-content-publication-store.test.ts:915. The publication row
  // count stays there.
  it("replays a publication idempotency key without another operation", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const first = publication("1", "publish-d1-replay-0001");
    await store.claimPublication(first);

    await expect(
      store.claimPublication({
        ...publication("2", "publish-d1-replay-0001"),
        approvalId: first.approvalId,
      }),
    ).resolves.toEqual({ state: "replayed", publication: first });
    await expect(
      store.findPublication(publication("2", "unused-key").id),
    ).resolves.toBeNull();
  });

  // Moved from d1-content-publication-store.test.ts:934.
  it("rejects an idempotency key reused for a different publish command", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const first = publication("1", "publish-command-conflict-1");
    await store.claimPublication(first);

    await expect(
      store.claimPublication({
        ...publication("2", first.idempotencyKey),
        approvalId: first.approvalId,
        requestedBy: createHumanMembershipId("membership-other"),
      }),
    ).rejects.toEqual(new ContentPublicationIdempotencyError());
    await expect(
      store.claimPublication({
        ...publication("3", first.idempotencyKey),
        approvalId: first.approvalId,
        fingerprint: "f".repeat(64),
      }),
    ).rejects.toEqual(new ContentPublicationIdempotencyError());
    await expect(store.findPublication(first.id)).resolves.toEqual(first);
  });

  // Moved from d1-content-publication-store.test.ts:957. The audit event rows
  // stay there.
  it("updates operational state", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-update-0001");
    await store.claimPublication(requested);
    const committed = {
      ...requested,
      status: "committed" as const,
      commitSha: "c".repeat(40),
      deploymentId: "build-123",
      deploymentRequestedAt: "2026-07-27T10:02:00.000Z",
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:02:00.000Z",
    };

    await expect(store.updatePublication(committed)).resolves.toEqual(
      committed,
    );
    await expect(store.findLatestPublication(workspaceId)).resolves.toEqual(
      committed,
    );
  });

  // Moved from d1-content-publication-store.test.ts:1171. The audit event
  // rows stay there.
  it("never replaces a publication commit with a different commit", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-commit-immutable");
    await store.claimPublication(requested);
    const committed: ContentPublication = {
      ...requested,
      status: "committed",
      commitSha: "c".repeat(40),
      detail: "commit-c",
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:02:00.000Z",
    };
    await store.updatePublication(committed);

    await expect(
      store.updatePublication({
        ...committed,
        commitSha: "d".repeat(40),
        detail: "fictional-commit-d",
      }),
    ).resolves.toEqual(committed);
    await expect(store.findPublication(requested.id)).resolves.toEqual(
      committed,
    );
  });

  // Moved from d1-content-publication-store.test.ts:1214.
  it("requires the live unexpired lease token for a holder transition", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-lease-fence-1");
    await store.claimPublication(requested);

    await expect(
      store.renewPublicationLease({
        publicationId: requested.id,
        leaseToken: "lease-1",
        now: "2026-07-27T10:10:59.000Z",
        leaseExpiresAt: "2026-07-27T10:13:00.000Z",
      }),
    ).resolves.toBe(true);
    await expect(
      store.hasPublicationLease({
        publicationId: requested.id,
        leaseToken: "lease-1",
        now: "2026-07-27T10:11:00.000Z",
      }),
    ).resolves.toBe(true);
    await expect(
      store.hasPublicationLease({
        publicationId: requested.id,
        leaseToken: "lease-1",
        now: "2026-07-27T10:13:00.000Z",
      }),
    ).resolves.toBe(false);

    const renewed = {
      ...requested,
      leaseExpiresAt: "2026-07-27T10:13:00.000Z",
    };
    const committed = {
      ...renewed,
      status: "committed" as const,
      commitSha: "c".repeat(40),
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:02:00.000Z",
    };
    await expect(
      store.updatePublication(committed, {
        expectedLeaseToken: "lease-wrong",
      }),
    ).resolves.toEqual(renewed);
    await expect(store.findPublication(requested.id)).resolves.toEqual(
      renewed,
    );
    await expect(
      store.updatePublication(committed, {
        expectedLeaseToken: "lease-1",
        expectedLeaseValidAt: "2026-07-27T10:13:00.000Z",
      }),
    ).resolves.toEqual(renewed);
    await expect(
      store.updatePublication(committed, {
        expectedLeaseToken: "lease-1",
        expectedLeaseValidAt: "2026-07-27T10:12:59.000Z",
      }),
    ).resolves.toEqual(committed);
  });

  // Moved from d1-content-publication-store.test.ts:1277.
  it("refuses to renew a lease after its exact approval is invalidated", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-invalid-approval-lease");
    await store.claimPublication(requested);
    await store.invalidateApproval({
      approvalId: approval.id,
      invalidatedAt: "2026-07-27T10:05:00.000Z",
      reason: "production_changed",
    });

    await expect(
      store.renewPublicationLease({
        publicationId: requested.id,
        leaseToken: "lease-1",
        now: "2026-07-27T10:06:00.000Z",
        leaseExpiresAt: "2026-07-27T10:15:00.000Z",
      }),
    ).resolves.toBe(false);
    await expect(
      store.hasPublicationLease({
        publicationId: requested.id,
        leaseToken: "lease-1",
        now: "2026-07-27T10:06:00.000Z",
      }),
    ).resolves.toBe(false);
  });

  // Moved from d1-content-publication-store.test.ts:1347.
  it("keeps the meaningful publication discoverable ahead of a blocked contender", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-visible-0001");
    const contender = {
      ...publication("2", "publish-d1-contender-01"),
      requestedAt: "2026-07-27T10:09:00.000Z",
      updatedAt: "2026-07-27T10:09:00.000Z",
    };
    await store.claimPublication(requested);
    const blockedClaim = await store.claimPublication(contender);
    expect(blockedClaim).toEqual({
      state: "blocked",
      publication: expect.objectContaining({
        status: "blocked",
        detail: "publication_in_progress",
      }),
    });
    await store.updatePublication({
      ...blockedClaim.publication,
      detail: "approval_stale",
    });

    await expect(store.findLatestPublication(workspaceId)).resolves.toEqual(
      requested,
    );
  });

  // Moved from d1-content-publication-store.test.ts:1375.
  it("does not let a stale refresh erase reconciled commit evidence", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-refresh-cas-1");
    await store.claimPublication(requested);
    const committed = {
      ...requested,
      status: "committed" as const,
      commitSha: "c".repeat(40),
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:02:00.000Z",
    };
    await store.updatePublication(committed);

    await expect(
      store.updatePublication(
        {
          ...requested,
          status: "failed",
          detail: "publication_lease_expired",
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: "2026-07-27T10:03:00.000Z",
        },
        {
          expectedStatus: requested.status,
          expectedUpdatedAt: requested.updatedAt,
        },
      ),
    ).resolves.toEqual(committed);
    await expect(store.findPublication(requested.id)).resolves.toEqual(
      committed,
    );
  });

  // Moved from d1-content-publication-store.test.ts:1411. The audit event
  // rows stay there.
  it("prevents stale refreshes from regressing deployed or verified-live state", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-d1-monotonic-01");
    await store.claimPublication(requested);
    const deployed = {
      ...requested,
      status: "deployed" as const,
      commitSha: "c".repeat(40),
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:03:00.000Z",
    };
    await store.updatePublication(deployed);

    await expect(
      store.updatePublication({
        ...deployed,
        status: "building",
        updatedAt: "2026-07-27T10:04:00.000Z",
      }),
    ).resolves.toEqual(deployed);

    const live = {
      ...deployed,
      status: "verified-live" as const,
      updatedAt: "2026-07-27T10:05:00.000Z",
    };
    await store.updatePublication(live);
    await expect(
      store.updatePublication({
        ...live,
        status: "unknown",
        updatedAt: "2026-07-27T10:06:00.000Z",
      }),
    ).resolves.toEqual(live);
  });

  it("finds no publication, approval or active publication before the first claim", async () => {
    const { store, approval, publication } = await begin();

    await expect(store.findApproval(approval.id)).resolves.toBeNull();
    await expect(store.findActivePublication()).resolves.toBeNull();
    await expect(store.findLatestPublication(workspaceId)).resolves.toBeNull();
    await expect(
      store.findPublication(publication("1", "unused-key-0001").id),
    ).resolves.toBeNull();
    await expect(
      store.findPublicationByIdempotency({
        workspaceId,
        idempotencyKey: "unused-key-0001",
      }),
    ).resolves.toBeNull();
  });

  it("finds a claimed publication by its workspace and idempotency key only", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const requested = publication("1", "publish-contract-by-key-1");
    await store.claimPublication(requested);

    await expect(
      store.findPublicationByIdempotency({
        workspaceId,
        idempotencyKey: requested.idempotencyKey,
      }),
    ).resolves.toEqual(requested);
    await expect(
      store.findPublicationByIdempotency({
        workspaceId: createContentWorkspaceId("workspace_other"),
        idempotencyKey: requested.idempotencyKey,
      }),
    ).resolves.toBeNull();
  });

  it("frees the active slot once the active publication fails", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const first = publication("1", "publish-contract-free-01");
    await store.claimPublication(first);
    await store.updatePublication({
      ...first,
      status: "failed",
      detail: "commit_failed",
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: "2026-07-27T10:02:00.000Z",
    });

    await expect(store.findActivePublication()).resolves.toBeNull();
    const second = publication("2", "publish-contract-free-02");
    await expect(store.claimPublication(second)).resolves.toEqual({
      state: "claimed",
      publication: second,
    });
  });

  it("refuses an update of a publication that was never claimed", async () => {
    const { store, approval, publication } = await begin();
    await store.saveApproval(approval);
    const unclaimed = publication("1", "publish-contract-unclaimed");

    await expect(
      store.updatePublication({ ...unclaimed, status: "committed" }),
    ).rejects.toThrow("content_publication_not_found");
    await expect(store.findPublication(unclaimed.id)).resolves.toBeNull();
    await expect(store.findActivePublication()).resolves.toBeNull();
  });
});
