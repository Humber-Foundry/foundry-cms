import { describe, expect, it, vi } from "vitest";

import {
  createCanonicalPreviewArtifactHash,
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  type ContentRevision,
  type ContentRevisionStore,
} from "@humber-foundry/application";
import {
  createSiteId,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "./d1-content-revision-store";
import { withLegacyHomeShape } from "./test-support/legacy-site-definition-shape";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";
import { insertOldShapeDraftRows } from "./test-support/old-shape-draft-rows";
import siteWithPosts from "./test-support/single-language-site-with-posts.json";

/**
 * #493: the draft preview and the review of an agent's preview read a stored
 * draft. A draft that cannot be read as the current schema must give the
 * missing-page answer there, not a 500.
 *
 * The drafts are the two of `old-shape-draft-dashboard-read.test.ts`: an
 * older-version draft (`home` shape, 1.6.0) and a hand-made current-version
 * draft with the `home` shape. Each is stored in memory and in D1, and read
 * through the real content revision application.
 */

// The mock factories below read these, and a factory can run before the
// module body, so they are hoisted with it.
const mocks = vi.hoisted(() => ({
  application: undefined as unknown,
  previewRow: null as unknown,
  identity: { binding: { issuer: "issuer", subject: "subject" } },
  access: {
    state: "authorized",
    identity: { binding: { issuer: "issuer", subject: "subject" } },
    membership: { id: "membership-owner", siteId: "", role: "owner" },
  },
}));

const siteId = createSiteId(siteWithPosts.site.id);
mocks.access.membership.siteId = siteId;
const actorId = createContentActorId(mocks.access.membership.id);
const workspaceId = createContentWorkspaceId("workspace_old_shape_preview");
const rendererVersion = "renderer-test-commit";
const productionBase = "published:site_foundry_reference@1.1.0";
const createdAt = "2026-12-19T12:00:00.000Z";
const postSlug = siteWithPosts.blog.posts[0]!.slug;

vi.mock("server-only", () => ({}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  // Per-request memoization is React's job. Each test reads its own store.
  return { ...actual, cache: <T>(callback: T): T => callback };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  notFound() {
    throw new Error("not_found");
  },
  redirect(destination: string) {
    throw new Error(`redirect:${destination}`);
  },
}));
vi.mock("@/src/human-access-runtime", () => ({
  loadHumanIdentityRequestContext: async () => mocks.identity,
  authorizeAuthenticatedHumanIdentity: async () => mocks.access,
}));
vi.mock("@/src/preview-capability-runtime", () => ({
  verifyRevisionPreviewCapability: async () => undefined,
}));
vi.mock("@/src/content-revision-runtime", () => ({
  loadContentRevisionApplication: async () => mocks.application,
}));
vi.mock("@/src/human-access-environment", () => ({
  // The preview row of an agent's preview. Only its lookup is replaced; the
  // draft it names is read from the store under test.
  loadHumanAccessEnvironment: async () => ({
    FOUNDRY_DB: {
      prepare: () => ({
        bind: () => ({ first: async () => mocks.previewRow }),
      }),
    },
  }),
}));

const { loadMcpPreviewForHuman } = await import("./mcp-preview-review-runtime");
const { default: HomePreview } = await import(
  "@/app/%5F%5Ffoundry/preview/[workspaceId]/[revision]/page"
);
const { default: PagePreview } = await import(
  "@/app/%5F%5Ffoundry/preview/[workspaceId]/[revision]/[slug]/page"
);
const { default: LanguagePagePreview } = await import(
  "@/app/%5F%5Ffoundry/preview/[workspaceId]/[revision]/[slug]/[page]/page"
);
const { default: BlogPostPreview } = await import(
  "@/app/%5F%5Ffoundry/preview/[workspaceId]/[revision]/blog/[slug]/page"
);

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

/** What a 1.6.0 release stored: one `home` object, no language settings. */
function storedByAnOlderRelease(): Record<string, any> {
  const stored = withLegacyHomeShape(
    siteWithPosts as unknown as SiteDefinition,
  );
  stored.definitionVersion = "1.6.0";
  stored.schemaVersion = "1.6.0";
  delete stored.site.languages;
  return stored;
}

/**
 * The `home` shape with the current version: only a hand-made row. With
 * language addresses, so the language page preview reaches its read.
 */
function handMadeCurrentVersion(
  addressMode: "single" | "prefixed" = "single",
): Record<string, any> {
  const stored = withLegacyHomeShape(
    siteWithPosts as unknown as SiteDefinition,
  );
  stored.site.languages = {
    ...stored.site.languages,
    available: addressMode === "single" ? ["en"] : ["en", "fr"],
    addressMode,
  };
  return stored;
}

type StoredDraft = Readonly<{
  definition: Record<string, any>;
  schemaVersion: string;
}>;

const drafts = {
  "an older-version draft": (
    _addressMode: "single" | "prefixed",
  ): StoredDraft => ({
    definition: storedByAnOlderRelease(),
    schemaVersion: "1.6.0",
  }),
  "a current-version draft with the old shape": (
    addressMode: "single" | "prefixed",
  ): StoredDraft => ({
    definition: handMadeCurrentVersion(addressMode),
    schemaVersion: referenceSiteDefinition.schemaVersion,
  }),
} as const;

function storedRevision(draft: StoredDraft): ContentRevision {
  return {
    workspaceId,
    revision: 0,
    definition: draft.definition as unknown as SiteDefinition,
    inputs: {
      contentHash: "stored-content-hash",
      schemaVersion:
        draft.schemaVersion as ContentRevision["inputs"]["schemaVersion"],
      rendererVersion,
      productionBase,
    },
    createdAt,
    createdBy: actorId,
  };
}

/** The in-memory store holding the stored draft as revision 0. */
async function inMemoryStore(draft: StoredDraft): Promise<ContentRevisionStore> {
  const revision = storedRevision(draft);
  return {
    ...createInMemoryContentRevisionStore(),
    async initialize() {
      return false;
    },
    async requireAccess() {},
    async getCurrent() {
      return revision;
    },
    async getRevision(number) {
      return number === 0 ? revision : null;
    },
    async getRevisionWithBookmark(number) {
      return number === 0 ? { ...revision, bookmark: "bookmark-0" } : null;
    },
  };
}

async function d1Store(draft: StoredDraft): Promise<ContentRevisionStore> {
  await insertOldShapeDraftRows(database, {
    workspaceId,
    siteId,
    ownerActorId: actorId,
    productionBase,
    rendererVersion,
    createdAt,
    definition: draft.definition,
    schemaVersion: draft.schemaVersion,
  });
  return createD1ContentRevisionStore(database, siteId, workspaceId);
}

/**
 * Store the draft, and make the agent's preview row name its revision 0. An
 * agent's preview row is accepted only when its hash is the hash of the
 * revision it names, so the row carries that hash.
 */
async function storeDraft(store: ContentRevisionStore) {
  mocks.application = createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    initialDefinition: referenceSiteDefinition,
    store,
    workspaceId,
    actorId,
    rendererVersion,
    productionBase,
    now: () => createdAt,
  });
  const revision = (await store.getRevisionWithBookmark(0))!;
  mocks.previewRow = {
    actor_id: "agent-one",
    workspace_id: workspaceId,
    revision: 0,
    artifact_hash: await createCanonicalPreviewArtifactHash(revision),
    created_at: createdAt,
    oauth_client_id: null,
  };
  return revision.bookmark;
}

/**
 * What a request to the page gets: the page, a missing page, or a crash,
 * which Next.js answers with a 500.
 */
async function answer(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "page";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "not_found") return "not found";
    if (message.startsWith("redirect:")) return "redirect";
    return `500 (${error instanceof Error ? error.name : "thrown"}: ${message})`;
  }
}

describe.each([
  ["in-memory", inMemoryStore],
  ["D1", d1Store],
] as const)("a %s stored draft that is not the current shape (#493)", (
  _store,
  createStore,
) => {
  describe.each(Object.entries(drafts))("%s", (_draft, createDraft) => {
    let bookmark: string;
    const params = <Extra extends object>(extra: Extra = {} as Extra) =>
      Promise.resolve({ workspaceId: String(workspaceId), revision: "0", ...extra });
    const searchParams = () =>
      Promise.resolve({ capability: "capability", bookmark });

    async function storeWith(addressMode: "single" | "prefixed") {
      bookmark = await storeDraft(await createStore(createDraft(addressMode)));
    }

    it("the draft preview of the home page gives the missing page", async () => {
      await storeWith("single");

      expect(
        await answer(() =>
          HomePreview({ params: params(), searchParams: searchParams() }),
        ),
      ).toBe("not found");
    });

    it("the draft preview of a page gives the missing page", async () => {
      await storeWith("single");

      expect(
        await answer(() =>
          PagePreview({
            params: params({ slug: "about" }),
            searchParams: searchParams(),
          }),
        ),
      ).toBe("not found");
    });

    it("the draft preview of a blog post gives the missing page", async () => {
      await storeWith("single");

      expect(
        await answer(() =>
          BlogPostPreview({
            params: params({ slug: postSlug }),
            searchParams: searchParams(),
          }),
        ),
      ).toBe("not found");
    });

    it("the draft preview of a language page gives the missing page", async () => {
      await storeWith("prefixed");

      expect(
        await answer(() =>
          LanguagePagePreview({
            params: params({ slug: "fr", page: "about" }),
            searchParams: searchParams(),
          }),
        ),
      ).toBe("not found");
    });

    it("the review of an agent's preview of the draft finds no preview", async () => {
      await storeWith("single");

      expect(
        await answer(async () => {
          const preview = await loadMcpPreviewForHuman({
            previewId: "preview-one",
            siteId,
          });
          if (preview === null) throw new Error("not_found");
        }),
      ).toBe("not found");
    });
  });

  describe("a current-version draft with the right shape", () => {
    // The check that refuses a draft with the wrong shape must leave every
    // readable draft alone. A draft under an older version gets the missing
    // page already, before this check, because it is not current.
    let bookmark: string;
    const params = <Extra extends object>(extra: Extra = {} as Extra) =>
      Promise.resolve({ workspaceId: String(workspaceId), revision: "0", ...extra });
    const searchParams = () =>
      Promise.resolve({ capability: "capability", bookmark });

    async function storeReadableDraft() {
      bookmark = await storeDraft(
        await createStore({
          definition: structuredClone(siteWithPosts) as Record<string, any>,
          schemaVersion: referenceSiteDefinition.schemaVersion,
        }),
      );
    }

    it("the draft preview of a blog post is drawn", async () => {
      await storeReadableDraft();

      expect(
        await answer(() =>
          BlogPostPreview({
            params: params({ slug: postSlug }),
            searchParams: searchParams(),
          }),
        ),
      ).toBe("page");
    });

    it("the draft preview of the home page is drawn", async () => {
      await storeReadableDraft();

      expect(
        await answer(() =>
          HomePreview({ params: params(), searchParams: searchParams() }),
        ),
      ).toBe("page");
    });
  });
});
