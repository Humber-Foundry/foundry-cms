import { describe, expect, it } from "vitest";

import {
  ContentRevisionConflictError,
  ContentRevisionIdempotencyError,
  ContentRevisionValidationError,
  ContentWorkspaceAccessError,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryBlogPostSiteState,
  createInMemoryContentRevisionStore,
  type ContentRevisionStore,
  type ContentWorkspaceId,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "../d1-content-revision-store";
import { useMigratedTestDatabase } from "../test-support/migrated-test-database";

// One case list for the content revision store. Every case runs against the
// in-memory store and the D1 store, so the two cannot drift apart (#429).

const { database } = useMigratedTestDatabase(
  [
    "0005_content_revisions.sql",
    "0007_content_publication.sql",
    "0008_media_assets.sql",
    "0011_blog_post_transition_audit.sql",
    "0013_blog_post_verified_state.sql",
    "0014_blog_post_artifact_fingerprints.sql",
    "0015_blog_post_render_artifacts.sql",
    "0022_blog_post_scheduling_archive.sql",
    "0040_content_workspace_media_references.sql",
  ],
  { compatibilityDate: "2026-07-26" },
);

/** Opens the store of one workspace. Each case starts with no workspaces. */
type OpenContentRevisionStore = (
  workspaceId: ContentWorkspaceId,
) => ContentRevisionStore;

const storeFactories: ReadonlyArray<
  Readonly<{ name: string; begin: () => OpenContentRevisionStore }>
> = [
  {
    name: "in-memory",
    begin() {
      // The workspaces of one site share one site state, as they share the
      // D1 site rows.
      const blogPostSiteState = createInMemoryBlogPostSiteState();
      const stores = new Map<ContentWorkspaceId, ContentRevisionStore>();
      return (workspaceId) => {
        let store = stores.get(workspaceId);
        if (store === undefined) {
          store = createInMemoryContentRevisionStore({ blogPostSiteState });
          stores.set(workspaceId, store);
        }
        return store;
      };
    },
  },
  {
    name: "D1",
    begin() {
      return (workspaceId) =>
        createD1ContentRevisionStore(
          database,
          referenceSiteDefinition.site.id,
          workspaceId,
        );
    },
  },
];

describe.each(storeFactories)("content revision store ($name)", (factory) => {
  const editorActorId = createContentActorId("membership-editor");
  const collaboratorActorId = createContentActorId(
    "membership-collaborator",
  );
  const outsiderActorId = createContentActorId("membership-outsider");
  const workspaceId = createContentWorkspaceId("workspace_home");

  function begin() {
    const open = factory.begin();
    function createApplication(
      actorId = editorActorId,
      targetWorkspaceId = workspaceId,
      store: ContentRevisionStore = open(targetWorkspaceId),
    ) {
      return createContentRevisionApplication({
        siteDefinition: referenceSiteDefinition,
        store,
        workspaceId: targetWorkspaceId,
        actorId,
        rendererVersion: "renderer-test-commit",
        productionBase: "published:site_foundry_reference@1.1.0",
        now: () => "2026-07-27T12:00:00.000Z",
      });
    }
    return { open, createApplication };
  }

  async function createWorkspace(
    application: ReturnType<
      ReturnType<typeof begin>["createApplication"]
    >,
    idempotencyKey: string,
  ) {
    return application.commands.create({
      actorId: editorActorId,
      workspaceId: application.workspaceId,
      idempotencyKey,
    });
  }

  function blogPostInput(postId: ReturnType<typeof createBlogPostId>) {
    return {
      id: postId,
      slug: "contract-post",
      title: "Contract post",
      excerpt: "A post that both stores must hold the same way.",
      seo: {
        title: "Contract post | Foundry",
        description: "A post that both stores must hold the same way.",
        keywords: [],
        shareImage: null,
      },
      mainImage: null,
      body: createRichTextDocumentFromPlainText("Contract body."),
    };
  }

  // Moved from d1-content-revision-store.test.ts:93 ("persists immutable
  // revisions and replays a completed key"). The row counts stay there.
  it("persists immutable revisions and replays a completed key", async () => {
    const { createApplication } = begin();
    const application = createApplication();
    await createWorkspace(application, "d1-content-create-save-0001");
    const command = {
      actorId: editorActorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "Persisted in D1" }],
      idempotencyKey: "d1-content-save-0001",
    } as const;

    const first = await application.commands.save(command);
    const replay = await application.commands.save(command);
    const stored = await application.queries.getRevision(1, first.bookmark);

    expect(replay).toEqual(
      expect.objectContaining({
        workspaceId: first.workspaceId,
        revision: first.revision,
        definition: first.definition,
        inputs: first.inputs,
      }),
    );
    expect(first.bookmark).not.toBe("");
    expect(stored).toEqual(
      expect.objectContaining({
        workspaceId,
        revision: first.revision,
        definition: first.definition,
      }),
    );
  });

  // Moved from d1-content-revision-store.test.ts:2412. The audit row count
  // stays there.
  it("allows explicit collaborators and rejects outsiders", async () => {
    const { createApplication } = begin();
    const owner = createApplication();
    await createWorkspace(owner, "d1-content-create-collaborator");
    await owner.commands.addCollaborator(collaboratorActorId);
    const collaborator = createApplication(collaboratorActorId);
    await expect(collaborator.queries.getCurrent()).resolves.toEqual(
      expect.objectContaining({ workspaceId }),
    );

    const outsider = createApplication(outsiderActorId);
    await expect(outsider.queries.getCurrent()).rejects.toThrow(
      "content_workspace_access_denied",
    );
    await expect(
      outsider.commands.createBlogPost({
        actorId: outsiderActorId,
        workspaceId,
        siteId: referenceSiteDefinition.site.id,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        post: {
          ...blogPostInput(
            createBlogPostId("00000000-0000-4000-8000-00000000000c"),
          ),
          slug: "unauthorized-post",
        },
        idempotencyKey: "d1-unauthorized-blog-post",
      }),
    ).rejects.toBeInstanceOf(ContentWorkspaceAccessError);
    await expect(
      outsider.commands.recordRejectedBlogPostCommand({
        actorId: outsiderActorId,
        postId: null,
        commandType: "blog.post.create",
        reasonCode: "unauthorized_probe",
        requestId: "d1-unauthorized-rejected-audit",
      }),
    ).rejects.toBeInstanceOf(ContentWorkspaceAccessError);
  });

  // Moved from d1-content-revision-store.test.ts:2472. The workspace row
  // count stays there.
  it("does not create a missing workspace during an access check", async () => {
    const { open } = begin();
    const store = open(createContentWorkspaceId("workspace_missing"));

    await expect(store.requireAccess(editorActorId)).rejects.toBeInstanceOf(
      ContentWorkspaceAccessError,
    );
    await expect(store.requireAccess(editorActorId)).rejects.toBeInstanceOf(
      ContentWorkspaceAccessError,
    );
  });

  // Moved from d1-content-revision-store.test.ts:2536.
  it("returns the current revision when optimistic concurrency fails", async () => {
    const { createApplication } = begin();
    const application = createApplication();
    await createWorkspace(application, "d1-content-create-conflict");
    await application.commands.save({
      actorId: editorActorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "Current revision" }],
      idempotencyKey: "d1-content-save-0002",
    });

    await expect(
      application.commands.save({
        actorId: editorActorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Stale revision" }],
        idempotencyKey: "d1-content-save-0003",
      }),
    ).rejects.toEqual(new ContentRevisionConflictError(1));
  });

  // Moved from d1-content-revision-store.test.ts:2733.
  it("rejects a key reused for different mutation input", async () => {
    const { createApplication } = begin();
    const application = createApplication();
    await createWorkspace(application, "d1-content-create-idempotency");
    await application.commands.save({
      actorId: editorActorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "First input" }],
      idempotencyKey: "d1-content-save-0004",
    });

    await expect(
      application.commands.save({
        actorId: editorActorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Different input" }],
        idempotencyKey: "d1-content-save-0004",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionIdempotencyError);
  });

  // Moved from d1-content-revision-store.test.ts:2757. The receipt row count
  // stays there.
  it("scopes idempotency keys to one workspace", async () => {
    const { createApplication } = begin();
    const otherWorkspaceId = createContentWorkspaceId("workspace_other");
    const first = createApplication();
    const second = createApplication(editorActorId, otherWorkspaceId);
    const sharedKey = "d1-content-save-shared";
    await createWorkspace(first, "d1-content-create-first");
    await createWorkspace(second, "d1-content-create-second");

    await first.commands.save({
      actorId: editorActorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "First workspace" }],
      idempotencyKey: sharedKey,
    });
    await expect(
      second.commands.save({
        actorId: editorActorId,
        workspaceId: otherWorkspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        edits: [{ path: "section_hero.title", value: "Second workspace" }],
        idempotencyKey: sharedKey,
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        workspaceId: otherWorkspaceId,
        revision: 1,
      }),
    );
  });

  it("starts a created post's aggregate at revision 1 and keeps it there through a draft edit", async () => {
    const { open, createApplication } = begin();
    const application = createApplication();
    await createWorkspace(application, "contract-aggregate-create-workspace");
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000429");
    await application.commands.createBlogPost({
      actorId: editorActorId,
      workspaceId,
      siteId: referenceSiteDefinition.site.id,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      post: blogPostInput(postId),
      idempotencyKey: "contract-aggregate-create-post",
    });
    const created = {
      currentRevision: 1,
      liveRevision: null,
      lastVerifiedRevision: null,
      lastVerifiedVisibility: null,
      version: 1,
    };
    await expect(open(workspaceId).getBlogPostAggregate(postId)).resolves
      .toEqual(created);

    const edited = await application.commands.save({
      actorId: editorActorId,
      workspaceId,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 1,
      edits: [{ path: `${postId}.title`, value: "Contract post, edited" }],
      idempotencyKey: "contract-aggregate-edit-post",
    });

    expect(edited.definition.blog.posts).toEqual([
      expect.objectContaining({ id: postId, revision: 2 }),
    ]);
    // A draft edit writes the post's next revision but does not move the
    // aggregate. Only verified publication moves it.
    await expect(open(workspaceId).getBlogPostAggregate(postId)).resolves
      .toEqual(created);
  });

  it("refuses a second workspace's create of a post id another workspace already created", async () => {
    const { createApplication } = begin();
    const postId = createBlogPostId("00000000-0000-4000-8000-0000000004a9");
    const first = createApplication();
    const otherWorkspaceId = createContentWorkspaceId("workspace_other_post");
    const second = createApplication(editorActorId, otherWorkspaceId);
    await createWorkspace(first, "contract-global-id-first-workspace");
    await createWorkspace(second, "contract-global-id-second-workspace");
    await first.commands.createBlogPost({
      actorId: editorActorId,
      workspaceId,
      siteId: referenceSiteDefinition.site.id,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      post: blogPostInput(postId),
      idempotencyKey: "contract-global-id-first-post",
    });

    await expect(
      second.commands.createBlogPost({
        actorId: editorActorId,
        workspaceId: otherWorkspaceId,
        siteId: referenceSiteDefinition.site.id,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        post: blogPostInput(postId),
        idempotencyKey: "contract-global-id-second-post",
      }),
    ).rejects.toBeInstanceOf(ContentRevisionConflictError);
    await expect(second.queries.getCurrent()).resolves.toMatchObject({
      revision: 0,
    });
  });

  // #389: a write that changes a stored post without a blog transition makes
  // a render artifact that names a post revision nobody wrote. Both stores
  // must refuse it and keep the current revision.
  it("refuses a render artifact that names a post revision that was never written (#389)", async () => {
    const { open, createApplication } = begin();
    const application = createApplication();
    await createWorkspace(application, "contract-389-create-workspace");
    const postId = createBlogPostId("00000000-0000-4000-8000-000000000389");
    await application.commands.createBlogPost({
      actorId: editorActorId,
      workspaceId,
      siteId: referenceSiteDefinition.site.id,
      schemaVersion: referenceSiteDefinition.schemaVersion,
      baseRevision: 0,
      post: blogPostInput(postId),
      idempotencyKey: "contract-389-create-post",
    });
    const store = open(workspaceId);
    const before = await store.getCurrent();
    const aggregateBefore = await store.getBlogPostAggregate(postId);

    // The store under test, with every blog transition dropped from the
    // write. The post still changes, so its render artifact names the new
    // post revision, but no transition writes that revision.
    const withoutTransitions: ContentRevisionStore = {
      ...store,
      persist: (command) =>
        store.persist({ ...command, blogTransitions: [] }),
    };
    const broken = createApplication(
      editorActorId,
      workspaceId,
      withoutTransitions,
    );

    const refusal: unknown = await broken.commands
      .save({
        actorId: editorActorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 1,
        edits: [{ path: `${postId}.title`, value: "Edited without a transition" }],
        idempotencyKey: "contract-389-edit-without-transition",
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    // The store refuses the write itself. D1 refuses it with its foreign
    // key, not with a revision conflict or a validation error.
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).not.toBeInstanceOf(ContentRevisionConflictError);
    expect(refusal).not.toBeInstanceOf(ContentRevisionValidationError);

    await expect(open(workspaceId).getCurrent()).resolves.toEqual(before);
    await expect(open(workspaceId).getRevision(2)).resolves.toBeNull();
    await expect(open(workspaceId).getBlogPostAggregate(postId)).resolves
      .toEqual(aggregateBefore);
  });
});
