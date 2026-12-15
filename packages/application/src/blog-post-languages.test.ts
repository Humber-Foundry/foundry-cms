import { describe, expect, it, vi } from "vitest";

import {
  createBlogPostId,
  createBlogPostRenderModel,
  createBlogPostRenderModels,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  translationSaveChanges,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  ContentApprovalInvalidError,
  createContentPublicationApplication,
  createInMemoryContentPublicationStore,
  serializeContentPublicationArtifacts,
  type ContentPublicationRevisionRepository,
  type ContentPublisher,
} from "./content-publication";
import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";
import { canonicalJson, sha256Text } from "./deterministic-hash";
import { createHumanMembershipId } from "./human-access";

/**
 * Issue #302: a post is approved and scheduled once, for every language of
 * the site. The approval covers the post's text in each language, so a
 * French edit after approval makes it stale, and the one publication a
 * schedule runs carries every language.
 */

const workspaceId = createContentWorkspaceId("workspace_blog_languages");
const editorId = createContentActorId("membership-editor");
const membershipId = createHumanMembershipId("membership-editor");
const productionBase = `git:${"a".repeat(40)}@content:${"b".repeat(64)}`;
const postId = createBlogPostId("00000000-0000-4000-8000-000000000302");

const post: BlogPost = {
  id: postId,
  revision: 1,
  collectionState: "active",
  targetVisibility: "public",
  slug: "open-day",
  title: "Open day",
  excerpt: "What to expect.",
  seo: { title: "", description: "", keywords: [], shareImage: null },
  mainImage: null,
  body: createRichTextDocumentFromPlainText("The doors open at ten."),
};

/** The reference site in English and French, with one post in both. */
function twoLanguageSiteWithPost(): SiteDefinition {
  let site: SiteDefinition = {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: {
        default: "en",
        available: ["en", "fr"],
        addressMode: "prefixed",
        blogWords: { fr: "blogue" },
      },
    },
    blog: { ...referenceSiteDefinition.blog, posts: [post] },
  };
  site = setTranslation(site, "fr", `${postId}.slug`, "portes-ouvertes");
  site = setTranslation(site, "fr", `${postId}.title`, "Journée portes ouvertes");
  return site;
}

async function approvedSite() {
  const siteDefinition = twoLanguageSiteWithPost();
  const revisions = createContentRevisionApplication({
    siteDefinition,
    store: createInMemoryContentRevisionStore(),
    workspaceId,
    actorId: editorId,
    rendererVersion: "renderer-v1",
    productionBase,
    now: () => "2026-12-14T10:00:00.000Z",
  });
  await revisions.commands.create({
    actorId: editorId,
    workspaceId,
    idempotencyKey: "create-blog-languages-1",
  });
  const saved = await revisions.commands.save({
    actorId: editorId,
    workspaceId,
    schemaVersion: siteDefinition.schemaVersion,
    baseRevision: 0,
    edits: [{ path: "section_hero.title", value: "Approved headline" }],
    idempotencyKey: "save-blog-languages-1",
  });
  const repository: ContentPublicationRevisionRepository = {
    getRevision: async (_workspaceId, revision) =>
      revisions.queries.getRevision(revision),
    getCurrent: async () => revisions.queries.getCurrent(),
    isCurrent: async (revision) => revisions.queries.isRevisionCurrent(revision),
    listContributors: async () => [editorId],
  };
  const publisher = {
    getChannelConfigurationHash: vi.fn().mockResolvedValue("channel-a"),
    getProductionHead: vi.fn().mockResolvedValue("a".repeat(40)),
    isReleaseLive: vi.fn().mockResolvedValue(true),
    createCommit: vi.fn().mockResolvedValue({ state: "committed", commitSha: "c".repeat(40) }),
    reconcileCommit: vi.fn().mockResolvedValue({ state: "not-found" }),
    retryReference: vi.fn(),
    getDeploymentStatus: vi.fn().mockResolvedValue("building"),
    retryDeployment: vi.fn(),
  } as unknown as ContentPublisher;
  const publication = createContentPublicationApplication({
    publishedSiteLanguages: siteDefinition.site.languages,
    store: createInMemoryContentPublicationStore(),
    revisions: repository,
    publisher,
    now: () => "2026-12-14T10:05:00.000Z",
  });
  const approval = await publication.commands.approve({
    workspaceId,
    revision: saved.revision,
    approvedBy: membershipId,
    previewConfirmed: true,
  });
  return { revisions, publication, saved, approval };
}

describe("a post in two languages and its approval (#302)", () => {
  it("is approved once, with one fingerprint that covers both languages", async () => {
    const { saved, approval } = await approvedSite();
    const [artifact, ...others] = approval.fingerprint.postArtifacts;

    expect(others).toEqual([]);
    expect(artifact?.postId).toBe(postId);
    const stored = saved.definition.blog.posts[0]!;
    expect(artifact?.renderedBytesHash).toBe(
      await sha256Text(
        canonicalJson(createBlogPostRenderModels(saved.definition, stored)),
      ),
    );
    expect(
      createBlogPostRenderModels(saved.definition, stored).map(
        ({ language, model }) => [language, model?.route],
      ),
    ).toEqual([
      ["en", "/en/blog/open-day"],
      ["fr", "/fr/blogue/portes-ouvertes"],
    ]);
  });

  it("goes stale when only the French text changes after approval", async () => {
    const { revisions, publication, saved, approval } = await approvedSite();
    const working = setTranslation(
      saved.definition,
      "fr",
      `${postId}.title`,
      "Journée portes ouvertes, édition 2027",
    );
    const edited = await revisions.commands.editBlogPost({
      actorId: editorId,
      workspaceId,
      siteId: saved.definition.site.id,
      schemaVersion: saved.definition.schemaVersion,
      baseRevision: saved.revision,
      postId,
      translations: translationSaveChanges(saved.definition, working, undefined),
      idempotencyKey: "edit-french-title-1",
    });
    const before = saved.definition.blog.posts[0]!;
    const after = edited.definition.blog.posts[0]!;

    // Only the French text changed: the English post renders the same.
    expect(createBlogPostRenderModel(edited.definition, after, "en")).toEqual(
      createBlogPostRenderModel(saved.definition, before, "en"),
    );
    expect(createBlogPostRenderModel(edited.definition, after, "fr")).toMatchObject({
      title: "Journée portes ouvertes, édition 2027",
    });

    const error = await publication.commands
      .publish({
        workspaceId,
        approvalId: approval.id,
        requestedBy: membershipId,
        idempotencyKey: "publish-after-french-edit-1",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ContentApprovalInvalidError);

    // A new approval binds a new post revision and fingerprint, so a schedule
    // bound to the old approval cannot publish the new French text.
    const fresh = await publication.commands.approve({
      workspaceId,
      revision: edited.revision,
      approvedBy: membershipId,
      previewConfirmed: true,
    });
    const [oldArtifact] = approval.fingerprint.postArtifacts;
    const [newArtifact] = fresh.fingerprint.postArtifacts;
    expect(newArtifact?.postRevisionId).not.toBe(oldArtifact?.postRevisionId);
    expect(newArtifact?.renderedBytesHash).not.toBe(oldArtifact?.renderedBytesHash);
    expect(newArtifact?.value).not.toBe(oldArtifact?.value);
  });

  it("publishes both languages in the one artifact set a schedule runs", async () => {
    const { saved } = await approvedSite();
    const site = serializeContentPublicationArtifacts(saved.definition).find(
      ({ path }) => path === "foundry/published-site.json",
    );
    const published = JSON.parse(site?.bytes ?? "{}") as SiteDefinition;
    const publishedPost = published.blog.posts.find(({ id }) => id === postId)!;

    expect(publishedPost.targetVisibility).toBe("public");
    expect(published.site.languages.blogWords).toEqual({ fr: "blogue" });
    expect(createBlogPostRenderModel(published, publishedPost, "en")?.route).toBe(
      "/en/blog/open-day",
    );
    expect(createBlogPostRenderModel(published, publishedPost, "fr")).toMatchObject({
      route: "/fr/blogue/portes-ouvertes",
      title: "Journée portes ouvertes",
    });
  });
});
