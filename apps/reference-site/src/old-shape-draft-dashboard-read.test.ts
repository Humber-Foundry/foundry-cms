import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
  type ContentRevision,
  type ContentRevisionStore,
} from "@humber-foundry/application";
import {
  createSiteId,
  homePage,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { createD1ContentRevisionStore } from "./d1-content-revision-store";
import { withLegacyHomeShape } from "./test-support/legacy-site-definition-shape";
import { useMigratedTestDatabase } from "./test-support/migrated-test-database";
import { insertOldShapeDraftRows } from "./test-support/old-shape-draft-rows";
import siteWithPosts from "./test-support/single-language-site-with-posts.json";

/**
 * #493: a stored draft that cannot be read as the current schema must not
 * crash a dashboard page with a 500.
 *
 * Two drafts are stored, in the in-memory store and in D1:
 *
 * - An older-version draft: the pre-1.7.0 `home` shape, stamped 1.6.0, with
 *   no language settings. A release before 1.7.0 wrote exactly this, so a
 *   live installation holds it after an update. The projection upgrades it.
 * - A current-version draft with the `home` shape. No release writes it; only
 *   a hand-made or edited row holds it (#481). The projection cannot read it.
 *
 * Each page runs with the real dashboard loader over the real store. Only the
 * sources a page reads beside the draft (messages, analytics, campaigns and
 * so on) are replaced. A page is called, not drawn: every read of the draft
 * that these pages make happens in the page function itself.
 */

// The mock factories below read these, and a factory can run before the
// module body, so they are hoisted with it.
const mocks = vi.hoisted(() => ({
  application: undefined as unknown,
  workspaceId: "workspace_old_shape_read",
  access: {
    state: "authorized",
    identity: { binding: { issuer: "issuer", subject: "subject" } },
    membership: {
      id: "membership-owner",
      siteId: "",
      role: "owner",
    },
  },
}));

const siteId = createSiteId(siteWithPosts.site.id);
mocks.access.membership.siteId = siteId;
const actorId = createContentActorId(mocks.access.membership.id);
const workspaceId = createContentWorkspaceId(mocks.workspaceId);
const rendererVersion = "renderer-test-commit";
const productionBase = "published:site_foundry_reference@1.1.0";
const createdAt = "2026-12-19T12:00:00.000Z";
const postId = siteWithPosts.blog.posts[0]!.id;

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
  loadHumanAccessRequestContext: async () => mocks.access,
}));
vi.mock("@/src/human-mutation-runtime", () => ({
  createHumanMutationToken: async () => "mutation-token",
}));
vi.mock("@/src/content-revision-runtime", () => ({
  latestContentWorkspaceIdForActor: async () => mocks.workspaceId,
  loadContentRevisionApplication: async () => mocks.application,
  openDefaultContentWorkspace: async () => {
    throw new Error("the workspace already exists");
  },
  openDefaultWorkspaceIdempotencyKey: "dashboard-open-default-workspace",
  requireExistingContentWorkspaceAccess: async () => undefined,
}));
vi.mock("@/foundry/site-definition.server", () => ({
  installedSite: {
    application: {
      queries: { getPublishedSite: async () => referenceSiteDefinition },
    },
  },
}));
vi.mock("@/src/settings-page-context", () => ({
  requireAuthorizedSettingsAccess: async () => mocks.access,
}));
vi.mock("@/src/site-time-zone", () => ({
  loadSiteTimeZone: async () => "America/Toronto",
}));
vi.mock("@/src/human-access-environment", () => ({
  loadHumanAccessEnvironment: async () => ({}),
}));
vi.mock("@/src/public-form-messages-runtime", () => ({
  loadMessagesAttention: async () => null,
  loadFormMessageCounts: async () => new Map(),
  loadPublicFormInbox: async () => ({
    inbox: { messages: [], unreadCount: 0, olderCursor: null },
    suspectedSpam: [],
    notificationHealth: { failed: 0, adapter: "ready" },
  }),
}));
vi.mock("@/src/mcp-preview-review-runtime", () => ({
  loadPreviewsWaitingForReview: async () => [],
  unnamedConnectedApp: "A connected app",
}));
vi.mock("@/src/blog-post-operations-runtime", () => ({
  loadBlogPostOperationalSummaries: async () => new Map(),
}));
vi.mock("@/src/blog-schedule-request-runtime", () => ({
  blogScheduleRequestAgentNames: async () => new Map(),
}));
vi.mock("@/src/analytics-dashboard-runtime", () => ({
  loadAnalyticsOverview: async () => null,
}));
vi.mock("@/src/content-publication-runtime", () => ({
  loadContentPublicationQueries: async () => ({ listHistory: async () => [] }),
}));
vi.mock("@/src/campaign-schedule-request-runtime", () => ({
  loadOverviewCampaignScheduleRequests: async () => [],
  loadPendingCampaignScheduleRequests: async () => [],
}));
vi.mock("@/src/subscriber-ledger-runtime", () => ({
  loadSubscriberStateCounts: async () => null,
}));
vi.mock("@/src/dashboard-request-contexts", () => ({
  loadDashboardCampaignRequestContext: async () => ({
    application: {
      queries: {
        listCampaigns: async () => [],
        getCampaign: async () => ({ version: 1 }),
        getRevision: async () => ({ subject: "An email" }),
      },
    },
    scheduleProposals: [],
  }),
}));
vi.mock("@/src/blog-dashboard-context", () => ({
  loadBlogPostSummaries: async () => ({
    summaries: new Map(),
    pendingScheduleRequestAgentNames: new Map(),
  }),
  loadBlogPostOperationalContext: async () => ({
    summaries: new Map(),
    archivedPosts: [],
    pendingScheduleRequestAgentNames: new Map(),
  }),
}));

const {
  loadDashboardWorkspace,
  loadEditedOrPublishedDefinition,
  preservedRevisionOf,
} = await import("./dashboard-page-context");
const { default: OverviewPage } = await import("@/app/dash/page");
// The Pages and Design route files only return this component's element,
// so the test calls the component itself, which reads the draft.
const { DashboardWorkspacePage } = await import(
  "@/components/dashboard-workspace-page"
);
const { ContentDraftRecovery } = await import(
  "@/components/content-draft-recovery"
);
const { default: MediaPage } = await import("@/app/dash/media/page");
const { default: BlogPage } = await import("@/app/dash/blog/page");
const { default: NewBlogPostPage } = await import("@/app/dash/blog/new/page");
const { default: BlogPostPage } = await import("@/app/dash/blog/[postId]/page");
const { default: CampaignsPage } = await import("@/app/dash/campaigns/page");
const { default: NewCampaignPage } = await import(
  "@/app/dash/campaigns/new/page"
);
const { default: CampaignPage } = await import(
  "@/app/dash/campaigns/[campaignId]/page"
);
const { default: LanguagesPage } = await import(
  "@/app/dash/settings/languages/page"
);
const { default: FormsPage } = await import("@/app/dash/forms/page");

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

/** The `home` shape with the current version: only a hand-made row. */
function handMadeCurrentVersion(
  languages: ReadonlyArray<string> = ["en"],
): Record<string, any> {
  const stored = withLegacyHomeShape(
    siteWithPosts as unknown as SiteDefinition,
  );
  stored.site.languages = {
    ...stored.site.languages,
    available: [...languages],
  };
  return stored;
}

/**
 * What a 1.7.0 release stored, with a page at `index`. Schema 1.8.0 reserves
 * that slug, so the projection refuses the draft and names the page.
 */
function refusedByTheProjection(): Record<string, any> {
  const stored = structuredClone(siteWithPosts) as Record<string, any>;
  stored.definitionVersion = "1.7.0";
  stored.schemaVersion = "1.7.0";
  delete stored.site.languages;
  stored.pages[1].slug = "index";
  return stored;
}

type StoredDraft = Readonly<{
  definition: Record<string, any>;
  schemaVersion: string;
}>;

const drafts = {
  "an older-version draft": (): StoredDraft => ({
    definition: storedByAnOlderRelease(),
    schemaVersion: "1.6.0",
  }),
  "a current-version draft with the old shape": (): StoredDraft => ({
    definition: handMadeCurrentVersion(),
    schemaVersion: referenceSiteDefinition.schemaVersion,
  }),
  "an older-version draft the projection refuses": (): StoredDraft => ({
    definition: refusedByTheProjection(),
    schemaVersion: "1.7.0",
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

/**
 * The in-memory store holding the stored draft as revision 0. The
 * application always stamps the installed version on a revision it creates,
 * so the revision is given to the store as a row would be read from D1.
 */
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

function useStoredDraft(store: ContentRevisionStore) {
  mocks.application = createContentRevisionApplication({
    siteDefinition: referenceSiteDefinition,
    initialDefinition: referenceSiteDefinition,
    store,
    workspaceId,
    actorId,
    rendererVersion,
    productionBase,
    now: () => createdAt,
    // The Owner may change the language settings, so that command reaches
    // the draft.
    authorizeLanguageSettings: async () => undefined,
  });
}

type Application = ReturnType<typeof createContentRevisionApplication>;

/**
 * What a request to the page gets: the page, a redirect, a missing page, or
 * a crash, which Next.js answers with a 500.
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

const searchParams = () => Promise.resolve({});

/** The first element of the given component in a returned element tree. */
function findElement(node: unknown, type: unknown): unknown {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  if (node.type === type) return node;
  return findElement((node.props as { children?: unknown }).children, type);
}

/** Every row the content and media tables hold, to show a read writes none. */
async function storedRows(): Promise<Record<string, unknown[]>> {
  const tables = [
    "content_workspaces",
    "content_workspace_collaborators",
    "content_revisions",
    "content_revision_receipts",
    "content_revision_audit_events",
    "content_workspace_media_references",
    "media_assets",
    "media_audit_events",
  ];
  const rows: Record<string, unknown[]> = {};
  for (const table of tables) {
    const result = await database
      .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
      .all();
    rows[table] = result.results;
  }
  return rows;
}

const pages: ReadonlyArray<
  readonly [route: string, run: () => Promise<unknown>, expected: string]
> = [
  ["/dash", () => OverviewPage({ searchParams: searchParams() }), "page"],
  [
    "/dash/pages",
    () =>
      DashboardWorkspacePage({
        destination: "pages",
        searchParams: searchParams(),
      }),
    "page",
  ],
  [
    "/dash/design",
    () =>
      DashboardWorkspacePage({
        destination: "design",
        searchParams: searchParams(),
      }),
    "page",
  ],
  ["/dash/media", () => MediaPage({ searchParams: searchParams() }), "page"],
  ["/dash/blog", () => BlogPage({ searchParams: searchParams() }), "page"],
  // The blog writing screens send an older-schema draft to the posts list,
  // where the recovery is offered.
  [
    "/dash/blog/new",
    () => NewBlogPostPage({ searchParams: searchParams() }),
    "redirect",
  ],
  [
    "/dash/blog/<id>",
    () =>
      BlogPostPage({
        params: Promise.resolve({ postId }),
        searchParams: searchParams(),
      }),
    "redirect",
  ],
  [
    "/dash/campaigns",
    () => CampaignsPage({ searchParams: searchParams() }),
    "page",
  ],
  [
    "/dash/campaigns/new",
    () => NewCampaignPage({ searchParams: searchParams() }),
    "page",
  ],
  [
    "/dash/campaigns/<id>",
    () =>
      CampaignPage({
        // A campaign id is a UUID. Any other id is a missing page, which
        // would end the request before the draft is read.
        params: Promise.resolve({
          campaignId: "00000000-0000-4000-8000-000000000493",
        }),
        searchParams: searchParams(),
      }),
    "page",
  ],
  [
    "/dash/settings/languages",
    () => LanguagesPage({ searchParams: searchParams() }),
    "page",
  ],
  ["/dash/forms", () => FormsPage({ searchParams: searchParams() }), "page"],
];

describe.each([
  ["in-memory", inMemoryStore],
  ["D1", d1Store],
] as const)("a %s stored draft that is not the current shape (#493)", (
  store,
  createStore,
) => {
  describe.each(Object.entries(drafts))("%s", (_draft, createDraft) => {
    beforeEach(async () => {
      useStoredDraft(await createStore(createDraft()));
    });

    it("loads for an editing page as a draft whose pages can be read, with the older-schema recovery", async () => {
      const workspace = await loadDashboardWorkspace(
        undefined,
        "/dash/pages",
        undefined,
      );

      expect(() => homePage(workspace.contentRevision.definition)).not.toThrow();
      expect(workspace.schemaRecovery).toBeDefined();
    });

    it("loads for a screen that only reads the site as a site whose pages can be read", async () => {
      const definition = await loadEditedOrPublishedDefinition();

      expect(() => homePage(definition)).not.toThrow();
    });

    it.each(pages)("%s answers without a 500", async (_route, run, expected) => {
      expect(await answer(run)).toBe(expected);
    });

    it.each(["pages", "design"] as const)(
      "/dash/%s shows the older-schema recovery screen",
      async (destination) => {
        const element = await DashboardWorkspacePage({
          destination,
          searchParams: searchParams(),
        });

        expect(findElement(element, ContentDraftRecovery)).toBeDefined();
      },
    );

    it.skipIf(store !== "D1")(
      "changes no stored row when every page is loaded",
      async () => {
        const before = await storedRows();
        for (const [, run] of pages) await answer(run);
        await answer(() => loadEditedOrPublishedDefinition());

        expect(await storedRows()).toEqual(before);
      },
    );

    it("refuses as stale each write these pages offer, and writes nothing", async () => {
      // The draft is never saved again: the Owner carries its edits to a
      // fresh draft through the recovery screen.
      const application = mocks.application as Application;
      const command = {
        actorId,
        workspaceId,
        schemaVersion: referenceSiteDefinition.schemaVersion,
        baseRevision: 0,
      } as const;
      // Each write starts only when the one before it has answered, so no
      // refusal is left waiting unhandled.
      const writes = [
        () => application.commands.save({
          ...command,
          edits: [
            { path: "site.name", value: "Renamed site", format: "plainText" },
          ],
          idempotencyKey: "old-shape-read-save-0001",
        }),
        () => application.commands.deletePage({
          ...command,
          pageId: "page_about",
          idempotencyKey: "old-shape-read-delete-0001",
        }),
        () => application.commands.changeLanguageSettings({
          ...command,
          change: { kind: "add_language", language: "fr" },
          idempotencyKey: "old-shape-read-language-0001",
        }),
      ];

      for (const write of writes) {
        expect(
          await write().then(
            () => "saved",
            (error: unknown) =>
              error instanceof Error ? error.name : String(error),
          ),
        ).toBe("ContentRevisionStaleError");
      }
      expect((await application.queries.getCurrent()).revision).toBe(0);
    });
  });

  describe("what the dashboard loader gives for each draft", () => {
    async function load(draft: StoredDraft) {
      useStoredDraft(await createStore(draft));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const workspace = await loadDashboardWorkspace(
          undefined,
          "/dash/pages",
          undefined,
        );
        return { workspace, logged: logged.mock.calls };
      } finally {
        logged.mockRestore();
      }
    }

    it("reads an older-version draft upgraded, keeps its stored version, and logs nothing", async () => {
      const { workspace, logged } = await load(
        drafts["an older-version draft"](),
      );

      expect(workspace.contentRevision.definition.schemaVersion).toBe(
        referenceSiteDefinition.schemaVersion,
      );
      // The stored version stays, so every write refuses the draft as stale
      // and the recovery is offered.
      expect(workspace.contentRevision.inputs.schemaVersion).toBe("1.6.0");
      expect(workspace.schemaRecovery).toEqual([]);
      expect(workspace.storedDraftUnreadable).toBeUndefined();
      // The recovery screen reads the upgraded draft.
      expect(preservedRevisionOf(workspace).definition).toBe(
        workspace.contentRevision.definition,
      );
      expect(logged).toEqual([]);
    });

    it.each([
      [
        "a current-version draft with the old shape",
        "stored_draft_shape_unreadable",
      ],
      [
        "an older-version draft the projection refuses",
        "stored_draft_upgrade_refused",
      ],
    ] as const)(
      "offers %s the recovery with no stored edits, and logs the reason code only",
      async (name, reason) => {
        const { workspace, logged } = await load(drafts[name]());

        expect(workspace.storedDraftUnreadable).toBe(true);
        expect(workspace.schemaRecovery).toEqual([]);
        // The pages read the published site in place of the draft.
        expect(workspace.contentRevision.definition).toBe(
          referenceSiteDefinition,
        );
        // The recovery screen gets no stored draft: only the browser
        // record's own edits can be carried.
        expect(preservedRevisionOf(workspace).definition).toBeUndefined();
        expect(preservedRevisionOf(workspace).revision).toBe(0);
        expect(logged).toEqual([["stored_draft_unreadable", { reason }]]);
      },
    );

    it("gives a screen that only reads the site the published site for a draft it cannot read", async () => {
      useStoredDraft(
        await createStore(
          drafts["a current-version draft with the old shape"](),
        ),
      );
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await loadEditedOrPublishedDefinition()).toBe(
          referenceSiteDefinition,
        );
        expect(logged.mock.calls).toEqual([
          [
            "stored_draft_unreadable",
            { reason: "stored_draft_shape_unreadable" },
          ],
        ]);
      } finally {
        // A spy left in place keeps collecting, and the next test that
        // spies on console.error gets these calls too.
        logged.mockRestore();
      }
    });
  });

  describe("a current-version draft with the old shape, on a site with two languages", () => {
    beforeEach(async () => {
      useStoredDraft(
        await createStore({
          definition: handMadeCurrentVersion(["en", "fr"]),
          schemaVersion: referenceSiteDefinition.schemaVersion,
        }),
      );
    });

    it("/dash/campaigns answers without a 500", async () => {
      expect(
        await answer(() => CampaignsPage({ searchParams: searchParams() })),
      ).toBe("page");
    });
  });
});
