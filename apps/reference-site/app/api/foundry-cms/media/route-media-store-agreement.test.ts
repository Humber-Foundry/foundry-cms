import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  createInMemoryMediaAssetStore,
  createInMemoryMediaSourceStore,
  createMediaAssetApplication,
  createMediaAssetId,
  createMediaOccurrenceId,
  type ContentActorId,
  type ContentRevisionStore,
  type ContentWorkspaceId,
  type MediaAssetStore,
} from "@humber-foundry/application";
import {
  homePage,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "../../../../src/d1-content-revision-store";
import { createD1MediaAssetStore } from "../../../../src/d1-media-asset-store";
import { useMigratedTestDatabase } from "../../../../src/test-support/migrated-test-database";

// A photo change writes the media store first and the draft second. A refusal
// that can be known before the media write must leave the media store as it
// was: no occurrence revision, no media audit row, no replay receipt, and the
// media head where it stood (#446). The route and both applications are real;
// only sign-in and the store choice are stand-ins.

vi.mock("server-only", () => ({}));
const harness = vi.hoisted(() => ({
  media: undefined as unknown as (actorId: string) => unknown,
  content: undefined as unknown as (
    workspaceId: string,
    actorId: string,
  ) => unknown,
}));
vi.mock("../../../../src/human-access-runtime", () => ({
  loadHumanIdentityRequestContext: async () => ({
    identity: {
      binding: { issuer: "issuer", subject: "subject" },
      email: "editor@example.com",
      nonce: "nonce",
    },
  }),
  authorizeAuthenticatedHumanIdentity: async () => ({
    state: "authorized",
    membership: { id: "membership-editor", role: "editor" },
  }),
}));
vi.mock("../../../../src/human-mutation-runtime", () => ({
  createHumanMediaAccessToken: async () => ({ token: "t", expiresAt: 1 }),
  createHumanMediaLibraryToken: async () => ({ token: "t", expiresAt: 1 }),
  verifyHumanMediaAccessToken: async () => undefined,
  verifyHumanMediaLibraryToken: async () => undefined,
  verifyHumanMutation: async () => undefined,
}));
vi.mock("../../../../src/media-asset-runtime", () => ({
  MediaAssetConfigurationError: class extends Error {},
  loadMediaAssetApplication: async (actorId: string) => harness.media(actorId),
}));
vi.mock("../../../../src/content-revision-runtime", () => ({
  loadContentRevisionApplication: async (
    workspaceId: string,
    actorId: string,
  ) => harness.content(workspaceId, actorId),
  requireExistingContentWorkspaceAccess: async () => undefined,
  latestContentWorkspaceIdForActor: async () => null,
}));
vi.mock("../../../../src/content-workspace-ids", () => ({
  contentWorkspaceIdForActor: async () => "workspace_editor",
}));

import { POST } from "./route";

const siteId = referenceSiteDefinition.site.id;
const actorId = createContentActorId("membership-editor");
const workspaceId = createContentWorkspaceId("workspace_editor");
const assetId = createMediaAssetId("asset_new_photo");
const home = homePage(referenceSiteDefinition);
const about = {
  id: "page_about",
  slug: "about",
  title: "About",
  seo: structuredClone(home.seo),
  sections: [],
};
const aboutHero = createMediaOccurrenceId("occurrence_page_about_hero");
const homeHero = createMediaOccurrenceId("occurrence_home_hero");
const callToAction = home.sections.find(({ type }) => type === "callToAction")!;

/** A draft with a home page and an About page. */
const withAbout = {
  ...referenceSiteDefinition,
  pages: [home, about],
} as SiteDefinition;
/** A stored draft that holds one section id twice on its home page (#445). */
const repeatsASectionId = {
  ...referenceSiteDefinition,
  pages: [
    { ...home, sections: [...home.sections, structuredClone(callToAction)] },
  ],
} as SiteDefinition;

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

type Stores = Readonly<{
  assets: MediaAssetStore;
  content(): ContentRevisionStore;
  /** Rows only D1 can count. In memory, the store's own reads stand in. */
  rowCounts(): Promise<Readonly<Record<string, number>> | null>;
}>;

function inMemoryStores(): Stores {
  const assets = createInMemoryMediaAssetStore();
  let content: ContentRevisionStore | undefined;
  return {
    assets,
    content() {
      content ??= createInMemoryContentRevisionStore({
        isMediaAssetAvailable: async (id) =>
          (await assets.getAsset(siteId, createMediaAssetId(id))) !== null,
        isMediaOccurrenceCurrent: async (expected) => {
          const current = await assets.getOccurrence(
            siteId,
            workspaceId,
            createMediaOccurrenceId(expected.occurrenceId),
          );
          return (
            current !== null &&
            current.revision === expected.revision &&
            current.assetId === expected.assetId &&
            JSON.stringify(current.crop) === JSON.stringify(expected.crop)
          );
        },
      });
      return content;
    },
    async rowCounts() {
      return null;
    },
  };
}

function d1Stores(): Stores {
  return {
    assets: createD1MediaAssetStore(database),
    content: () => createD1ContentRevisionStore(database, siteId, workspaceId),
    async rowCounts() {
      const count = async (sql: string) =>
        (await database.prepare(sql).first<{ count: number }>())!.count;
      return {
        revisions: await count(
          "SELECT COUNT(*) AS count FROM media_occurrence_revisions",
        ),
        audit: await count(
          `SELECT COUNT(*) AS count FROM media_audit_events
           WHERE action IN ('media.occurrence.replaced', 'media.occurrence.cropped')`,
        ),
        receipts: await count(
          `SELECT COUNT(*) AS count FROM media_mutation_receipts
           WHERE result_json LIKE '%"kind":"occurrence"%'`,
        ),
      };
    },
  };
}

describe.each([
  ["in-memory", inMemoryStores],
  ["D1", d1Stores],
] as const)(
  "a photo change the draft refuses leaves the %s media store as it was (#446)",
  (_name, createStores) => {
    let stores: Stores;
    let draftDefinition: SiteDefinition;
    /** Set to lose the response of the next draft write, once. */
    let loseNextDraftWrite = false;

    function mediaApplication(actor: ContentActorId = actorId) {
      return createMediaAssetApplication({
        siteId,
        actorId: actor,
        assets: stores.assets,
        sources: createInMemoryMediaSourceStore(),
        findAssetUsages: async () => [],
      });
    }

    function contentStore(): ContentRevisionStore {
      const store = stores.content();
      return {
        ...store,
        async persist(command) {
          if (loseNextDraftWrite) {
            loseNextDraftWrite = false;
            throw new Error("injected_lost_draft_write");
          }
          return store.persist(command);
        },
      };
    }

    function contentApplication(actor: ContentActorId = actorId) {
      return createContentRevisionApplication({
        siteDefinition: draftDefinition,
        store: contentStore(),
        workspaceId,
        actorId: actor,
        rendererVersion: "renderer-test-commit",
        productionBase: "published:site_foundry_reference@1.1.0",
        now: () => "2026-12-18T12:00:00.000Z",
      });
    }

    async function openDraft(definition: SiteDefinition) {
      draftDefinition = definition;
      await contentApplication().commands.create({
        actorId,
        workspaceId,
        idempotencyKey: "create-draft-446-0001",
      });
      await mediaApplication().commands.upload({
        actorId,
        assetId,
        fileName: "new-photo.png",
        contentType: "image/png",
        byteLength: 3,
        width: 1600,
        height: 900,
        source: new Uint8Array([1, 2, 3]),
        idempotencyKey: "upload-photo-446-0001",
      });
    }

    function send(idempotencyKey: string, body: Record<string, unknown>) {
      return POST(
        new Request("https://foundry.example/api/foundry-cms/media", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ workspaceId, ...body }),
        }),
      );
    }

    /** Everything the media store holds for one slot, read back. */
    async function mediaStoreState(occurrenceId: typeof homeHero) {
      return {
        head: await stores.assets.getOccurrence(siteId, workspaceId, occurrenceId),
        audit: (await stores.assets.audit(siteId)).filter(
          ({ action }) =>
            action === "media.occurrence.replaced" ||
            action === "media.occurrence.cropped",
        ),
        rows: await stores.rowCounts(),
      };
    }

    /**
     * No receipt is stored under this key. A receipt with any other request
     * hash is refused, so a null answer to a made-up hash means none exists.
     */
    async function expectNoReceipt(idempotencyKey: string) {
      await expect(
        stores.assets.replay({
          siteId,
          idempotencyKey,
          requestHash: "no-such-request",
          claimToken: "no-such-claim",
        }),
      ).resolves.toBeNull();
    }

    beforeEach(() => {
      loseNextDraftWrite = false;
      stores = createStores();
      harness.media = (actor) => mediaApplication(createContentActorId(actor));
      harness.content = (_workspace, actor) =>
        contentApplication(createContentActorId(actor));
    });

    it("refuses a replace on a page another tab deleted, and writes no media row", async () => {
      await openDraft(withAbout);
      await contentApplication().commands.deletePage({
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        idempotencyKey: "delete-about-in-another-tab",
        pageId: about.id,
      });
      const before = await mediaStoreState(aboutHero);

      const response = await send("replace-on-deleted-page-0001", {
        operation: "replace",
        occurrenceId: aboutHero,
        assetId,
        baseRevision: 0,
        contentBaseRevision: 0,
      });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await mediaStoreState(aboutHero)).toStrictEqual(before);
      expect(before.head).toBeNull();
      await expectNoReceipt("replace-on-deleted-page-0001");
      expect((await contentApplication().queries.getCurrent()).revision).toBe(1);
    });

    it("refuses a replace on a draft that repeats a section id, and writes no media row", async () => {
      await openDraft(repeatsASectionId);
      const before = await mediaStoreState(homeHero);

      const response = await send("replace-on-repeated-id-0001", {
        operation: "replace",
        occurrenceId: homeHero,
        assetId,
        baseRevision: 0,
        contentBaseRevision: 0,
      });

      expect(response.status).toBe(422);
      expect(await mediaStoreState(homeHero)).toStrictEqual(before);
      await expectNoReceipt("replace-on-repeated-id-0001");
      expect((await contentApplication().queries.getCurrent()).revision).toBe(0);
    });

    it("refuses a crop on a page another tab deleted, and writes no media row", async () => {
      // An agent placed a photo on the About page. The editor then crops it,
      // after another tab deleted the page.
      await openDraft(withAbout);
      const placed = await mediaApplication().commands.replaceOccurrence({
        actorId,
        workspaceId,
        occurrenceId: aboutHero,
        assetId,
        baseRevision: 0,
        idempotencyKey: "agent-places-about-photo",
      });
      const asset = (await mediaApplication().queries.getAsset(assetId))!;
      await contentApplication().commands.saveMediaOccurrence({
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
        occurrence: {
          occurrenceId: aboutHero as never,
          revision: placed.revision,
          asset: {
            assetId: asset.assetId,
            width: asset.width,
            height: asset.height,
            contentType: asset.contentType,
          },
          crop: null,
        },
        idempotencyKey: "agent-binds-about-photo-0001",
      });
      await contentApplication().commands.deletePage({
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 1,
        idempotencyKey: "delete-about-in-another-tab",
        pageId: about.id,
      });
      const before = await mediaStoreState(aboutHero);

      const response = await send("crop-on-deleted-page-0001", {
        operation: "crop",
        occurrenceId: aboutHero,
        baseRevision: placed.revision,
        contentBaseRevision: 1,
        crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
      });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await mediaStoreState(aboutHero)).toStrictEqual(before);
      expect(before.head?.revision).toBe(placed.revision);
      await expectNoReceipt("crop-on-deleted-page-0001");
      expect((await contentApplication().queries.getCurrent()).revision).toBe(2);
    });

    it("refuses a crop on a draft that repeats a section id, and writes no media row", async () => {
      // The photo was placed before the draft came to repeat the id; the
      // stored definition is what the crop meets.
      await openDraft(repeatsASectionId);
      const placed = await mediaApplication().commands.replaceOccurrence({
        actorId,
        workspaceId,
        occurrenceId: homeHero,
        assetId,
        baseRevision: 0,
        idempotencyKey: "earlier-home-photo-0001",
      });
      const before = await mediaStoreState(homeHero);

      const response = await send("crop-on-repeated-id-0001", {
        operation: "crop",
        occurrenceId: homeHero,
        baseRevision: placed.revision,
        contentBaseRevision: 0,
        crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
      });

      expect(response.status).toBe(422);
      expect(await mediaStoreState(homeHero)).toStrictEqual(before);
      await expectNoReceipt("crop-on-repeated-id-0001");
      expect((await contentApplication().queries.getCurrent()).revision).toBe(0);
    });
    it("still recovers a replace whose draft write was lost, through the replay receipt", async () => {
      // The editor's recovery path: the photo store took the replace, the
      // draft write was lost, and the editor asks again for the same
      // replace with requireReplay. The route binds the stored receipt and
      // writes no second photo row.
      await openDraft(withAbout);
      const request = {
        operation: "replace",
        occurrenceId: homeHero,
        assetId,
        baseRevision: 0,
        contentBaseRevision: 0,
      };
      loseNextDraftWrite = true;

      await expect(
        send("replace-lost-draft-write-0001", request),
      ).rejects.toThrow("injected_lost_draft_write");
      const afterLoss = await mediaStoreState(homeHero);
      expect(afterLoss.head?.revision).toBe(1);

      const recovered = await send("replace-lost-draft-write-0001", {
        ...request,
        requireReplay: true,
      });

      expect(recovered.status).toBe(201);
      await expect(recovered.json()).resolves.toMatchObject({
        mutationReplay: true,
        occurrence: { occurrenceId: homeHero, revision: 1 },
        contentRevision: { revision: 1 },
      });
      expect(await mediaStoreState(homeHero)).toStrictEqual(afterLoss);
      expect(afterLoss.audit).toHaveLength(1);
      expect(
        homePage((await contentApplication().queries.getCurrent()).definition)
          .media,
      ).toContainEqual(
        expect.objectContaining({ occurrenceId: homeHero, revision: 1 }),
      );
    });
  },
);
