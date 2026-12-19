import { describe, expect, it } from "vitest";

import {
  ContentRevisionStaleError,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  type ContentRevisionStore,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "./d1-content-revision-store";
import { withLegacyHomeShape } from "./test-support/legacy-site-definition-shape";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";
import { insertOldShapeDraftRows } from "./test-support/old-shape-draft-rows";

// A stored draft in the pre-1.7.0 `home` shape, with the current schema,
// renderer and production base, has no `pages` list. A save and a photo save
// read the section ids of the stored draft before they write. Without a shape
// check, that read throws "definition.pages is not iterable". Publish refuses
// such a draft as stale (#459). The two write paths must give the same stale
// refusal, before any write (#481).

const siteId = referenceSiteDefinition.site.id;
const actorId = createContentActorId("membership-editor");
const workspaceId = createContentWorkspaceId("workspace_home");
const rendererVersion = "renderer-test-commit";
const productionBase = "published:site_foundry_reference@1.1.0";
const createdAt = "2026-12-19T12:00:00.000Z";
/**
 * The stored draft: the old shape, with the current schema, renderer and
 * production base, so only a shape check can refuse it.
 */
const oldShapeDraft = withLegacyHomeShape(referenceSiteDefinition);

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

/**
 * Every D1 table that a save or a photo save can write: the draft's
 * revisions, receipts and audit events, its blog rows, its photo references,
 * and the photo store's own tables.
 */
const writtenTables = [
  "content_workspaces",
  "content_revisions",
  "content_revision_receipts",
  "content_revision_audit_events",
  "content_workspace_media_references",
  "blog_posts",
  "blog_post_revisions",
  "blog_post_render_artifacts",
  "blog_post_transition_audit_events",
  "media_occurrences",
  "media_occurrence_revisions",
  "media_audit_events",
  "media_mutation_receipts",
  "media_mutation_claims",
] as const;

type Stores = Readonly<{
  content(): ContentRevisionStore;
  /** Stores the old-shape draft as revision 0 of the workspace. */
  seed(application: ReturnType<typeof createApplication>): Promise<void>;
  /** The row count of each written table. In memory there are no rows. */
  rowCounts(): Promise<Readonly<Record<string, number>> | null>;
  /** Every rejected blog transition that the store recorded. */
  rejectedBlogTransitions(): Promise<ReadonlyArray<RejectedBlogTransition>>;
}>;

type RejectedBlogTransitionRow = Readonly<{
  post_id: string;
  command_type: string;
  reason_code: string;
  request_id: string;
}>;

type RejectedBlogTransition = Readonly<{
  postId: string | null;
  commandType: string;
  reasonCode: string;
  requestId: string;
}>;

function createApplication(store: ContentRevisionStore) {
  return createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    initialDefinition: oldShapeDraft,
    store,
    workspaceId,
    actorId,
    rendererVersion,
    productionBase,
    now: () => createdAt,
  });
}

function inMemoryStores(): Stores {
  const memoryStore = createInMemoryContentRevisionStore();
  // The in-memory store keeps no rejected blog transitions, so this records
  // the calls the application makes.
  const rejected: RejectedBlogTransition[] = [];
  const store: ContentRevisionStore = {
    ...memoryStore,
    async recordRejectedBlogTransition(input) {
      rejected.push({
        postId: input.postId,
        commandType: input.commandType,
        reasonCode: input.reasonCode,
        requestId: input.requestId,
      });
      await memoryStore.recordRejectedBlogTransition(input);
    },
  };
  return {
    content: () => store,
    async seed(application) {
      // The in-memory store takes the old shape as the initial revision.
      await application.commands.create({
        actorId,
        workspaceId,
        idempotencyKey: "old-shape-create-0001",
      });
    },
    async rowCounts() {
      return null;
    },
    async rejectedBlogTransitions() {
      return rejected;
    },
  };
}

function d1Stores(): Stores {
  return {
    content: () => createD1ContentRevisionStore(database, siteId, workspaceId),
    async seed() {
      await insertOldShapeDraftRows(database, {
        workspaceId,
        siteId,
        ownerActorId: actorId,
        productionBase,
        rendererVersion,
        createdAt,
      });
    },
    async rowCounts() {
      const counts: Record<string, number> = {};
      for (const table of writtenTables) {
        counts[table] = (await database
          .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
          .first<{ count: number }>())!.count;
      }
      return counts;
    },
    async rejectedBlogTransitions() {
      const { results } = await database
        .prepare(
          `SELECT post_id, command_type, reason_code, request_id
           FROM blog_post_transition_audit_events
           WHERE outcome = 'rejected'
           ORDER BY id`,
        )
        .all<RejectedBlogTransitionRow>();
      return results.map((row: RejectedBlogTransitionRow) => ({
        postId: row.post_id,
        commandType: row.command_type,
        reasonCode: row.reason_code,
        requestId: row.request_id,
      }));
    },
  };
}

describe.each([
  ["in-memory", inMemoryStores],
  ["D1", d1Stores],
] as const)(
  "a %s stored draft in the pre-1.7.0 home shape takes no write (#481)",
  (_name, createStores) => {
    async function openOldShapeDraft() {
      const stores = createStores();
      const application = createApplication(stores.content());
      await stores.seed(application);
      return { application, stores, before: await stores.rowCounts() };
    }

    async function expectNothingWritten(
      opened: Awaited<ReturnType<typeof openOldShapeDraft>>,
      idempotencyKey: string,
    ) {
      expect((await opened.application.queries.getCurrent()).revision).toBe(0);
      expect(
        await opened.stores.content().replay(idempotencyKey, "any-request"),
      ).toBeNull();
      expect(await opened.stores.rowCounts()).toStrictEqual(opened.before);
    }

    it("refuses a page operation as stale, not with a TypeError", async () => {
      // A page operation reaches the shared write path
      // (persistDefinitionMutationWithReplay) with no earlier read of the
      // stored draft.
      const opened = await openOldShapeDraft();

      const error = await opened.application.commands
        .deletePage({
          actorId,
          workspaceId,
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          pageId: "page_about",
          idempotencyKey: "old-shape-delete-0001",
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ContentRevisionStaleError);
      await expectNothingWritten(opened, "old-shape-delete-0001");
    });

    it("refuses a save as stale, not with a TypeError", async () => {
      const opened = await openOldShapeDraft();

      const error = await opened.application.commands
        .save({
          actorId,
          workspaceId,
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          edits: [
            { path: "site.name", value: "Renamed site", format: "plainText" },
          ],
          idempotencyKey: "old-shape-save-0001",
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ContentRevisionStaleError);
      await expectNothingWritten(opened, "old-shape-save-0001");
    });

    it("refuses a photo save as stale, before the photo store is written", async () => {
      const opened = await openOldShapeDraft();
      const occurrence = {
        occurrenceId: "occurrence_home_hero",
        revision: 1,
        asset: {
          assetId: "asset_hero",
          width: 1600,
          height: 900,
          contentType: "image/png",
        },
        crop: null,
      } as const;

      // The photo route runs this check before it writes the photo store.
      const checked = await opened.application.queries
        .checkMediaOccurrenceSave({
          actorId,
          workspaceId,
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          occurrenceId: occurrence.occurrenceId,
        })
        .catch((caught: unknown) => caught);
      const saved = await opened.application.commands
        .saveMediaOccurrence({
          actorId,
          workspaceId,
          schemaVersion: referenceSiteDefinition.schemaVersion,
          baseRevision: 0,
          occurrence,
          idempotencyKey: "old-shape-photo-0001",
        })
        .catch((caught: unknown) => caught);

      expect(checked).toBeInstanceOf(ContentRevisionStaleError);
      expect(saved).toBeInstanceOf(ContentRevisionStaleError);
      await expectNothingWritten(opened, "old-shape-photo-0001");
    });

    describe("a blog command", () => {
      const postId = createBlogPostId("00000000-0000-4000-8000-000000000481");
      const post = {
        slug: "old-shape-post",
        title: "Old shape post",
        excerpt: "A post on a draft in the old shape.",
        seo: {
          title: "Old shape post | Foundry",
          description: "A post on a draft in the old shape.",
          keywords: [],
          shareImage: null,
        },
        mainImage: null,
        body: createRichTextDocumentFromPlainText("Old shape body."),
      };
      const commandBase = {
        actorId,
        workspaceId,
        siteId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
      };
      const commands = [
        [
          "blog.post.create",
          (application: ReturnType<typeof createApplication>, key: string) =>
            application.commands.createBlogPost({
              ...commandBase,
              post: { id: postId, ...post },
              idempotencyKey: key,
            }),
        ],
        [
          "blog.post.edit",
          (application: ReturnType<typeof createApplication>, key: string) =>
            application.commands.editBlogPost({
              ...commandBase,
              postId,
              post,
              idempotencyKey: key,
            }),
        ],
        [
          "blog.post.unpublish",
          (application: ReturnType<typeof createApplication>, key: string) =>
            application.commands.unpublishBlogPost({
              ...commandBase,
              postId,
              idempotencyKey: key,
            }),
        ],
        [
          "blog.post.republish",
          (application: ReturnType<typeof createApplication>, key: string) =>
            application.commands.republishBlogPost({
              ...commandBase,
              postId,
              idempotencyKey: key,
            }),
        ],
      ] as const;

      // Every refused blog command records one rejected transition, with the
      // refusal as its reason. A stale refusal records "content_revision_stale"
      // (#481). That audit row is the only write.
      it.each(commands)(
        "%s is refused as stale, and records only its rejected transition",
        async (commandType, run) => {
          const opened = await openOldShapeDraft();
          const idempotencyKey = `old-shape-${commandType}-0001`;

          const error = await run(opened.application, idempotencyKey).catch(
            (caught: unknown) => caught,
          );

          expect(error).toBeInstanceOf(ContentRevisionStaleError);
          expect((await opened.application.queries.getCurrent()).revision).toBe(
            0,
          );
          expect(
            await opened.stores.content().replay(idempotencyKey, "any-request"),
          ).toBeNull();
          expect(await opened.stores.rejectedBlogTransitions()).toStrictEqual([
            {
              postId,
              commandType,
              reasonCode: "content_revision_stale",
              requestId: idempotencyKey,
            },
          ]);
          expect(await opened.stores.rowCounts()).toStrictEqual(
            opened.before === null
              ? null
              : {
                  ...opened.before,
                  blog_post_transition_audit_events:
                    opened.before.blog_post_transition_audit_events + 1,
                },
          );
        },
      );
    });
  },
);
