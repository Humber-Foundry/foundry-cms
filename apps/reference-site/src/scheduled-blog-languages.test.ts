import { describe, expect, it, vi } from "vitest";

import {
  createBlogPostOperationsApplication,
  createContentActorId,
  createContentPublicationApplication,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createHumanMembershipId,
  createInMemoryBlogPostOperationsStore,
  createInMemoryContentPublicationStore,
  createInMemoryContentRevisionStore,
  type ContentPublicationRevisionRepository,
  type ContentPublisher,
} from "@humber-foundry/application";
import {
  createBlogPostId,
  createRichTextDocumentFromPlainText,
  referenceSiteDefinition,
  setTranslation,
  type BlogPost,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  publicHtmlFiles,
  publishedSiteLanguages,
} from "../scripts/verify-prerendered-public-pages.mjs";

/**
 * Issue #302: one schedule publishes a post in every language. This runs the
 * scheduled-publication path of `advanceScheduledBlogPostExecution`, with
 * in-memory stores in place of D1: a schedule bound to one approval is
 * claimed when due, and its lease publishes that approval. The one commit
 * the publisher receives must carry both languages, so the build writes the
 * English and the French post and blog index.
 */

const workspaceId = createContentWorkspaceId("workspace_scheduled_languages");
const editorId = createContentActorId("membership-editor");
const membershipId = createHumanMembershipId("membership-editor");
const productionCommit = "a".repeat(40);
const productionBase = `git:${productionCommit}@content:${"b".repeat(64)}`;
const postId = createBlogPostId("00000000-0000-4000-8000-000000000312");
const siteId = referenceSiteDefinition.site.id;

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
  site = setTranslation(
    site,
    "fr",
    `${postId}.body`,
    createRichTextDocumentFromPlainText("Les portes ouvrent à dix heures."),
  );
  return site;
}

describe("one scheduled publication of a post in two languages (#302)", () => {
  it("publishes the English and the French post and blog in one commit", async () => {
    const siteDefinition = twoLanguageSiteWithPost();
    const revisions = createContentRevisionApplication({
      siteDefinition,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId: editorId,
      rendererVersion: "renderer-v1",
      productionBase,
      now: () => "2026-10-31T10:00:00.000Z",
    });
    await revisions.commands.create({
      actorId: editorId,
      workspaceId,
      idempotencyKey: "create-scheduled-languages-1",
    });
    const saved = await revisions.commands.save({
      actorId: editorId,
      workspaceId,
      schemaVersion: siteDefinition.schemaVersion,
      baseRevision: 0,
      edits: [{ path: "section_hero.title", value: "Scheduled headline" }],
      idempotencyKey: "save-scheduled-languages-1",
    });
    const repository: ContentPublicationRevisionRepository = {
      getRevision: async (_workspaceId, revision) =>
        revisions.queries.getRevision(revision),
      getCurrent: async () => revisions.queries.getCurrent(),
      isCurrent: async (revision) => revisions.queries.isRevisionCurrent(revision),
      listContributors: async () => [editorId],
    };
    const createCommit = vi
      .fn<ContentPublisher["createCommit"]>()
      .mockResolvedValue({ state: "committed", commitSha: "c".repeat(40) });
    const publisher: ContentPublisher = {
      getChannelConfigurationHash: vi.fn().mockResolvedValue("channel-a"),
      getProductionHead: vi.fn().mockResolvedValue(productionCommit),
      isReleaseLive: vi.fn().mockResolvedValue(true),
      createCommit,
      reconcileCommit: vi.fn().mockResolvedValue({ state: "not-found" }),
      retryReference: vi.fn(),
      getDeploymentStatus: vi.fn().mockResolvedValue("building"),
      retryDeployment: vi.fn(),
    } as unknown as ContentPublisher;
    const publications = createContentPublicationApplication({
      publishedSiteLanguages: siteDefinition.site.languages,
      store: createInMemoryContentPublicationStore(),
      revisions: repository,
      publisher,
      now: () => "2026-11-01T08:00:30.000Z",
    });
    const approval = await publications.commands.approve({
      workspaceId,
      revision: saved.revision,
      approvedBy: membershipId,
      previewConfirmed: true,
    });
    const [artifact] = approval.fingerprint.postArtifacts;
    if (artifact === undefined) throw new Error("no_post_artifact");

    let observedAt = "2026-11-01T07:59:59.000Z";
    const store = createInMemoryBlogPostOperationsStore({
      humanActorIds: [editorId],
      posts: [
        {
          siteId,
          postId,
          workspaceId,
          contentRevision: saved.revision,
          postRevision: artifact.revision,
          postRevisionId: artifact.postRevisionId,
          collectionState: "active",
          workflowState: "approved",
          liveRevisionId: null,
          version: 1,
        },
      ],
      approvals: [
        {
          id: approval.id,
          siteId,
          workspaceId,
          contentRevision: saved.revision,
          fingerprint: approval.fingerprint.value,
          postArtifacts: [{ postId, postRevisionId: artifact.postRevisionId }],
          invalidatedAt: null,
        },
      ],
    });
    const blogOperations = createBlogPostOperationsApplication({
      store,
      now: () => observedAt,
      createId: (kind) => `${kind}_scheduled_languages`,
      timeZoneDatabaseVersion: () => "2026a",
    });
    const schedule = await blogOperations.commands.activateSchedule({
      actorId: editorId,
      siteId,
      postId,
      approvalId: approval.id,
      resolvedTime: {
        localDateTime: "2026-11-01T01:00:00",
        ianaTimeZone: "America/Vancouver",
        utcOffsetChoice: "-07:00",
        executeAtUtc: "2026-11-01T08:00:00.000Z",
      },
      idempotencyKey: "activate-scheduled-languages-1",
    });
    observedAt = "2026-11-01T08:00:00.000Z";

    const claimed = await blogOperations.commands.claimDueSchedule(siteId, schedule.id);
    const lease = claimed.lease;
    if (lease === null) throw new Error("no_lease");
    // The same publish call `advanceScheduledBlogPostExecution` makes.
    const publication = await publications.commands.publish({
      workspaceId: schedule.workspaceId,
      approvalId: schedule.approvalId,
      requestedBy: createContentActorId(schedule.activatedBy),
      idempotencyKey: lease.execution.publicationIdempotencyKey,
      reservationProof: {
        executionId: lease.execution.executionId,
        attempt: lease.execution.attempt,
        leaseToken: lease.leaseToken,
      },
    });

    expect(publication.status).not.toBe("blocked");
    expect(createCommit).toHaveBeenCalledTimes(1);
    const artifacts = createCommit.mock.calls[0]![0].artifacts;
    const siteFile = artifacts.find(({ path }) => path === "foundry/published-site.json");
    const published = JSON.parse(siteFile?.bytes ?? "{}") as SiteDefinition;

    // The one published definition makes the post and the blog index of each
    // language a static file.
    const files = publicHtmlFiles(published, publishedSiteLanguages(published)).map(
      ({ target }: { target: string }) => target,
    );
    expect(files).toEqual(
      expect.arrayContaining([
        "en/blog.html",
        "en/blog/open-day.html",
        "fr/blogue.html",
        "fr/blogue/portes-ouvertes.html",
      ]),
    );
    expect(files).not.toContain("blog.html");
    // The French text goes out in the same commit as the English text.
    const bytes = artifacts.map(({ bytes }) => bytes).join("\n");
    expect(bytes).toContain("The doors open at ten.");
    expect(bytes).toContain("Les portes ouvrent à dix heures.");
    expect(bytes).toContain("Journée portes ouvertes");
  });
});
