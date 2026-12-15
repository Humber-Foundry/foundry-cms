import { describe, expect, it, vi } from "vitest";

import {
  createBlogPostArtifactFingerprint,
  createBlogPostOperationsApplication,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryBlogPostOperationsStore,
  createInMemoryContentRevisionStore,
  type BlogPostOperationsStore,
  type ContentActorId,
  type ContentRevisionStore,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1BlogPostOperationsStore } from "../d1-blog-post-operations-store";
import { createD1ContentRevisionStore } from "../d1-content-revision-store";
import { useMigratedTestDatabase } from "../test-support/migrated-test-database";

vi.mock("server-only", () => ({}));

// One case list for the blog post operations store. Every case runs against
// the in-memory store and the D1 store, so the two cannot drift apart (#429).
//
// Both stores start from one post that an editor created in a draft. D1 reads
// it from the rows the D1 content revision store wrote. The in-memory store is
// seeded with the same post, read from an in-memory content revision store.
//
// The D1 store is also linked to the content revision tables: an edit cancels
// a schedule and makes an approval stale. The in-memory store has no such
// link, so those cases stay in d1-blog-post-operations-store.test.ts.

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
    "0034_blog_post_schedule_proposal_declines.sql",
    "0040_content_workspace_media_references.sql",
  ],
  { compatibilityDate: "2026-07-26" },
);

const siteId = referenceSiteDefinition.site.id;
const editorId = createContentActorId("membership-editor");
const workspaceId = createContentWorkspaceId("workspace_scheduled_blog");
const postId = createBlogPostId("00000000-0000-4000-8000-000000000045");
const siblingPostId = createBlogPostId("00000000-0000-4000-8000-000000000049");
const now = "2026-11-01T08:00:00.000Z";
const beforeNow = "2026-11-01T07:59:59.000Z";

type HumanMember = Readonly<{ id: ContentActorId; role: "editor" | "owner" }>;

function postInput(id: typeof postId, title: string) {
  return {
    id,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    title,
    excerpt: `${title} excerpt.`,
    seo: {
      title: `${title} | Foundry`,
      description: `${title} excerpt.`,
      keywords: [],
      shareImage: null,
    },
    mainImage: null,
    body: createRichTextDocumentFromPlainText(`${title} body.`),
  };
}

/**
 * Create the draft with the first post, and the sibling post when asked.
 * Returns the content revision in which each post was created.
 */
async function createPostsInDraft(
  store: ContentRevisionStore,
  withSibling: boolean,
) {
  const revisionApplication = createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    store,
    workspaceId,
    actorId: editorId,
    rendererVersion: "renderer-v1",
    productionBase: `git:${"a".repeat(40)}@content:${"b".repeat(64)}`,
    now: () => beforeNow,
  });
  await revisionApplication.commands.create({
    actorId: editorId,
    workspaceId,
    idempotencyKey: "create-scheduled-workspace",
  });
  const created = await revisionApplication.commands.createBlogPost({
    actorId: editorId,
    workspaceId,
    siteId,
    schemaVersion: referenceSiteDefinition.schemaVersion,
    baseRevision: 0,
    post: postInput(postId, "Scheduled post"),
    idempotencyKey: "create-scheduled-blog-post",
  });
  if (!withSibling) {
    return [created];
  }
  const siblingCreated = await revisionApplication.commands.createBlogPost({
    actorId: editorId,
    workspaceId,
    siteId,
    schemaVersion: referenceSiteDefinition.schemaVersion,
    baseRevision: 1,
    post: postInput(siblingPostId, "Request identity sibling"),
    idempotencyKey: "create-request-identity-sibling",
  });
  return [created, siblingCreated];
}

type CreatedRevisions = Awaited<ReturnType<typeof createPostsInDraft>>;

type BlogPostOperationsStoreFactory = Readonly<{
  name: string;
  /**
   * Make the site's human members and one post in a draft, then return the
   * store under test.
   */
  begin: (
    members: ReadonlyArray<HumanMember>,
    withSibling: boolean,
  ) => Promise<
    Readonly<{ store: BlogPostOperationsStore; created: CreatedRevisions }>
  >;
}>;

const storeFactories: ReadonlyArray<BlogPostOperationsStoreFactory> = [
  {
    name: "in-memory",
    async begin(members, withSibling) {
      const created = await createPostsInDraft(
        createInMemoryContentRevisionStore(),
        withSibling,
      );
      // Seed each post from the content revision in which it was created,
      // as D1 keeps each post's row at that revision.
      const posts = await Promise.all(
        created.map(async (revision, index) => {
          const post = revision.definition.blog.posts.find(
            ({ id }) => id === [postId, siblingPostId][index],
          )!;
          const artifact = await createBlogPostArtifactFingerprint({
            definition: revision.definition,
            post,
            schemaVersion: revision.definition.schemaVersion,
            rendererVersion: revision.inputs.rendererVersion,
          });
          return {
            siteId,
            postId: post.id,
            workspaceId,
            contentRevision: revision.revision,
            postRevision: post.revision,
            postRevisionId: artifact.postRevisionId,
            collectionState: "active" as const,
            workflowState: "editing" as const,
            liveRevisionId: null,
            version: 1,
            title: post.title,
            slug: post.slug,
            excerpt: post.excerpt,
          };
        }),
      );
      return {
        store: createInMemoryBlogPostOperationsStore({
          posts,
          humanActorIds: members.map(({ id }) => id),
        }),
        created,
      };
    },
  },
  {
    name: "D1",
    async begin(members, withSibling) {
      await database.batch(
        members.flatMap(({ id, role }) => [
          database
            .prepare(
              `INSERT INTO human_users (id, email, created_at)
               VALUES (?1, ?2, ?3)`,
            )
            .bind(`user-${id}`, `${id}@example.com`, beforeNow),
          database
            .prepare(
              `INSERT INTO human_memberships (
                 id, site_id, user_id, email, identity_issuer,
                 identity_subject, role, status, created_at, updated_at
               ) VALUES (
                 ?1, ?2, ?3, ?4, 'https://access.example.com', ?1, ?5,
                 'active', ?6, ?6
               )`,
            )
            .bind(
              id,
              siteId,
              `user-${id}`,
              `${id}@example.com`,
              role,
              beforeNow,
            ),
        ]),
      );
      const created = await createPostsInDraft(
        createD1ContentRevisionStore(database, siteId, workspaceId),
        withSibling,
      );
      return { store: createD1BlogPostOperationsStore(database), created };
    },
  },
];

describe.each(storeFactories)("blog post operations store ($name)", (factory) => {
  const editor: HumanMember = { id: editorId, role: "editor" };
  const resolvedTime = {
    localDateTime: "2026-11-01T01:00:00",
    ianaTimeZone: "America/Vancouver",
    utcOffsetChoice: "-07:00",
    executeAtUtc: now,
  };

  async function begin(
    members: ReadonlyArray<HumanMember> = [editor],
    createId?: (kind: string) => string,
    withSibling = false,
  ) {
    let operationTime = beforeNow;
    const { store, created } = await factory.begin(members, withSibling);
    const app = createBlogPostOperationsApplication({
      store,
      now: () => operationTime,
      ...(createId === undefined ? {} : { createId }),
      timeZoneDatabaseVersion: () => "2026a",
    });
    return {
      store,
      app,
      created,
      setTime(time: string) {
        operationTime = time;
      },
    };
  }

  it("finds a post created in a draft as an active post that is being edited", async () => {
    const { store } = await begin();

    await expect(store.findPost(siteId, postId)).resolves.toEqual(
      expect.objectContaining({
        siteId,
        postId,
        workspaceId,
        contentRevision: 1,
        postRevision: 1,
        collectionState: "active",
        workflowState: "editing",
        liveRevisionId: null,
      }),
    );
  });

  it("finds no post, summary or archived post for a post id that was never created", async () => {
    const { store } = await begin();
    const missingPostId = createBlogPostId(
      "00000000-0000-4000-8000-0000000004ff",
    );

    await expect(store.findPost(siteId, missingPostId)).resolves.toBeNull();
    await expect(
      store.findOperationalSummary(siteId, missingPostId),
    ).resolves.toBeNull();
    await expect(store.listArchivedPosts(siteId)).resolves.toEqual([]);
  });

  it("gives human content authority to an active member only", async () => {
    const { store } = await begin();

    await expect(
      store.hasHumanContentAuthority({ siteId, actorId: editorId }),
    ).resolves.toBe(true);
    await expect(
      store.hasHumanContentAuthority({
        siteId,
        actorId: createContentActorId("membership-no-such-member"),
      }),
    ).resolves.toBe(false);
  });

  // Moved from d1-blog-post-operations-store.test.ts. The decline row
  // count and the immutability trigger stay there.
  it("shows a durable schedule request in the post summary until a person declines it", async () => {
    const { app } = await begin([editor], (kind) => `${kind}_attention`);
    expect(
      (await app.queries.getPostSummary(siteId, postId))
        ?.pendingScheduleProposal,
    ).toBeNull();

    const proposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "durable-attention-proposal",
    });
    expect(
      (await app.queries.getPostSummary(siteId, postId))
        ?.pendingScheduleProposal,
    ).toEqual(proposal);

    const declined = await app.commands.declineScheduleProposal({
      actorId: editorId,
      siteId,
      postId,
      proposalId: proposal.id,
      idempotencyKey: "durable-attention-decline",
    });
    expect(declined).toEqual(proposal);
    expect(
      (await app.queries.getPostSummary(siteId, postId))
        ?.pendingScheduleProposal,
    ).toBeNull();

    // A retried decline is a no-op, not an error.
    await expect(app.commands.declineScheduleProposal({
      actorId: editorId,
      siteId,
      postId,
      proposalId: proposal.id,
      idempotencyKey: "durable-attention-decline-again",
    })).resolves.toEqual(proposal);
  });

  // Moved from d1-blog-post-operations-store.test.ts.
  it("never resurrects an older undeclined durable request once the newest one is declined", async () => {
    const { app, setTime } = await begin();
    const olderProposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime: {
        localDateTime: "2026-11-01T01:00:00",
        ianaTimeZone: "America/Vancouver",
        utcOffsetChoice: "-07:00",
        executeAtUtc: "2026-11-01T08:00:00.000Z",
      },
      idempotencyKey: "durable-older-proposal",
    });
    setTime(now);
    const newerProposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime: {
        localDateTime: "2026-10-15T01:00:00",
        ianaTimeZone: "America/Vancouver",
        utcOffsetChoice: "-07:00",
        executeAtUtc: "2026-10-15T08:00:00.000Z",
      },
      idempotencyKey: "durable-newer-proposal",
    });
    expect(newerProposal.createdAt > olderProposal.createdAt).toBe(true);
    expect(
      (await app.queries.getPostSummary(siteId, postId))
        ?.pendingScheduleProposal,
    ).toEqual(newerProposal);

    await app.commands.declineScheduleProposal({
      actorId: editorId,
      siteId,
      postId,
      proposalId: newerProposal.id,
      idempotencyKey: "durable-decline-newer-proposal",
    });

    // The older proposal was never declined. It must not resurface as
    // pending — only the post's single newest proposal is ever shown.
    expect(
      (await app.queries.getPostSummary(siteId, postId))
        ?.pendingScheduleProposal,
    ).toBeNull();
  });

  // Moved from d1-blog-post-operations-store.test.ts.
  it("lets an Owner decline the same way the seeded Editor does, and refuses an actor with no active membership", async () => {
    const ownerId = createContentActorId("membership-owner-declines");
    const { app } = await begin([editor, { id: ownerId, role: "owner" }]);

    // The Editor role may decline, matching CONTEXT.md: Owner and Editor
    // share the same content authority.
    const editorProposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "role-check-editor-proposal",
    });
    await expect(app.commands.declineScheduleProposal({
      actorId: editorId,
      siteId,
      postId,
      proposalId: editorProposal.id,
      idempotencyKey: "role-check-editor-declines",
    })).resolves.toEqual(editorProposal);

    // An Owner may decline too, under the Owner's own membership id.
    const ownerProposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "role-check-owner-proposal",
    });
    await expect(app.commands.declineScheduleProposal({
      actorId: ownerId,
      siteId,
      postId,
      proposalId: ownerProposal.id,
      idempotencyKey: "role-check-owner-declines",
    })).resolves.toEqual(ownerProposal);

    // Neither role check is a rubber stamp: an actor with no active
    // membership on this site is refused.
    const strangerProposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "role-check-stranger-proposal",
    });
    await expect(app.commands.declineScheduleProposal({
      actorId: createContentActorId("membership-no-such-member"),
      siteId,
      postId,
      proposalId: strangerProposal.id,
      idempotencyKey: "role-check-stranger-declines",
    })).rejects.toMatchObject({ code: "human_authority_required" });
  });

  it("replays a schedule request for a reused idempotency key and finds it by that key", async () => {
    const { app, store } = await begin();
    const proposal = await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "contract-proposal-replay",
    });

    await expect(app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime,
      idempotencyKey: "contract-proposal-replay",
    })).resolves.toEqual(proposal);
    await expect(
      store.findScheduleProposalByRequest({
        siteId,
        postId,
        idempotencyKey: "contract-proposal-replay",
      }),
    ).resolves.toEqual(proposal);
    await expect(store.listDueSchedules(now, 10)).resolves.toEqual([]);
  });

  // The proposal and archive parts of
  // d1-blog-post-operations-store.test.ts. Cancellation needs an
  // approval and restore needs the D1 runtime, so those stay there.
  it("refuses a schedule request id or an archive request id reused for another post", async () => {
    const { app, store, setTime, created } = await begin(
      [editor],
      undefined,
      true,
    );
    const proposalTime = {
      localDateTime: "2026-11-01T01:30:00",
      ianaTimeZone: "America/Vancouver",
      utcOffsetChoice: "-07:00",
      executeAtUtc: "2026-11-01T08:30:00.000Z",
    };
    const [firstPost, siblingPost] = await Promise.all([
      store.findPost(siteId, postId),
      store.findPost(siteId, siblingPostId),
    ]);
    // Each post points at the content revision in which it was created:
    // the first post at revision 1, the sibling at revision 2.
    for (const [found, id, revision] of [
      [firstPost, postId, created[0]!],
      [siblingPost, siblingPostId, created[1]!],
    ] as const) {
      const post = revision.definition.blog.posts.find(
        (candidate) => candidate.id === id,
      )!;
      const artifact = await createBlogPostArtifactFingerprint({
        definition: revision.definition,
        post,
        schemaVersion: revision.definition.schemaVersion,
        rendererVersion: revision.inputs.rendererVersion,
      });
      expect(found).toMatchObject({
        contentRevision: revision.revision,
        postRevision: 1,
        postRevisionId: artifact.postRevisionId,
      });
    }
    expect(created.map(({ revision }) => revision)).toEqual([1, 2]);
    await app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId,
      resolvedTime: proposalTime,
      idempotencyKey: "cross-post-proposal-request",
    });
    await expect(app.commands.proposeSchedule({
      actorId: editorId,
      siteId,
      postId: siblingPostId,
      resolvedTime: proposalTime,
      idempotencyKey: "cross-post-proposal-request",
    })).rejects.toMatchObject({ code: "idempotency_key_conflict" });

    await app.commands.archive({
      actorId: editorId,
      siteId,
      postId,
      selectedPostRevisionId: firstPost!.postRevisionId,
      idempotencyKey: "cross-post-archive-request",
    });
    await expect(app.commands.archive({
      actorId: editorId,
      siteId,
      postId: siblingPostId,
      selectedPostRevisionId: siblingPost!.postRevisionId,
      idempotencyKey: "cross-post-archive-request",
    })).rejects.toMatchObject({ code: "idempotency_key_conflict" });
    await expect(store.findPost(siteId, siblingPostId)).resolves
      .toMatchObject({ collectionState: "active" });
    await expect(store.findPost(siteId, postId)).resolves
      .toMatchObject({ collectionState: "archived" });
    await expect(store.listArchivedPosts(siteId)).resolves.toEqual([
      expect.objectContaining({
        postId,
        title: "Scheduled post",
        slug: "scheduled-post",
        excerpt: "Scheduled post excerpt.",
        collectionState: "archived",
        archivedAt: beforeNow,
        archiveRequestId: "cross-post-archive-request",
        postRevisionId: firstPost!.postRevisionId,
      }),
    ]);

    // The archived list is newest first, as in D1's `archived_at DESC`.
    setTime(now);
    await app.commands.archive({
      actorId: editorId,
      siteId,
      postId: siblingPostId,
      selectedPostRevisionId: siblingPost!.postRevisionId,
      idempotencyKey: "archive-sibling-after-first-post",
    });
    await expect(store.listArchivedPosts(siteId)).resolves.toEqual([
      expect.objectContaining({ postId: siblingPostId, archivedAt: now }),
      expect.objectContaining({ postId, archivedAt: beforeNow }),
    ]);
  });
});
