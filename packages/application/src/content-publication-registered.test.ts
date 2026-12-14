import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPageComponentRegistry,
  createRegisteredPageComponent,
  createRichTextDocumentFromPlainText,
  foundationPageComponentRegistry,
  homePage,
  isSiteDefinitionWithPageComponents,
  referenceSiteDefinition,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import {
  createContentActorId,
  createContentRevisionApplication,
  createContentWorkspaceId,
  createInMemoryContentRevisionStore,
} from "./content-revisions";
import {
  ContentPublicationValidationError,
  createContentPublicationApplication,
  createContentPublicationId,
  createInMemoryContentPublicationStore,
  hashContentPublicationArtifacts,
  type ContentPublicationArtifact,
  type ContentPublicationDraftRestorer,
  type ContentPublicationRevisionRepository,
  type ContentPublishedRevisionReader,
  type ContentPublisher,
} from "./content-publication";
import { createHumanMembershipId } from "./human-access";
import { createPublishedSiteBundle } from "./index";

/**
 * A registered rich-text prop is published as a rich-text file, on the same
 * path rule as other rich text (spec #291 section 7, ADR-0059). The publish,
 * the read back of a published commit and its check all use the
 * installation's component registry.
 */

const workspaceId = createContentWorkspaceId("workspace_registered");
const editorId = createContentActorId("membership-editor");
const membershipId = createHumanMembershipId("membership-editor");
const productionCommit = "a".repeat(40);
const productionBase = `git:${productionCommit}@content:${"b".repeat(64)}`;
const storyPath = "content/rich-text/section_story/props/story.md";

const storyComponent = createRegisteredPageComponent({
  type: "longStory",
  label: "Long story",
  fields: {
    title: { control: "text", label: "Title", defaultValue: "A story" },
    story: {
      control: "richText",
      label: "Story",
      defaultValue: createRichTextDocumentFromPlainText("Once upon a time"),
    },
  },
});
const pageComponents = createPageComponentRegistry(
  foundationPageComponentRegistry,
  [storyComponent],
);
const home = homePage(referenceSiteDefinition);
const definition: SiteDefinition = {
  ...referenceSiteDefinition,
  pages: referenceSiteDefinition.pages.map((page) =>
    page.id !== home.id
      ? page
      : {
          ...page,
          sections: [...page.sections, storyComponent.createDefault("section_story")],
        },
  ),
};

describe("publication of a registered rich-text prop", () => {
  let application: ReturnType<typeof createContentRevisionApplication>;
  let publisher: ContentPublisher;
  let repository: ContentPublicationRevisionRepository;
  let committed: ReadonlyArray<ContentPublicationArtifact>;

  beforeEach(async () => {
    application = createContentRevisionApplication({
      siteDefinition: definition,
      pageComponents,
      store: createInMemoryContentRevisionStore(),
      workspaceId,
      actorId: editorId,
      rendererVersion: "renderer-v1",
      productionBase,
      now: () => "2026-07-27T10:00:00.000Z",
    });
    await application.commands.create({
      actorId: editorId,
      workspaceId,
      idempotencyKey: "create-registered-workspace-1",
    });
    await application.commands.save({
      actorId: editorId,
      workspaceId,
      schemaVersion: definition.schemaVersion,
      baseRevision: 0,
      edits: [
        {
          path: "section_story.props.story",
          format: "richText",
          value: JSON.stringify(
            createRichTextDocumentFromPlainText("A rewritten story"),
          ) as never,
        },
      ],
      idempotencyKey: "save-registered-story-1",
    });
    committed = [];
    publisher = {
      getChannelConfigurationHash: vi.fn().mockResolvedValue("channel-a"),
      getProductionHead: vi.fn().mockResolvedValue(productionCommit),
      isReleaseLive: vi.fn().mockResolvedValue(true),
      createCommit: vi.fn(async (input) => {
        committed = input.artifacts;
        return { state: "committed" as const, commitSha: "c".repeat(40) };
      }),
      reconcileCommit: vi.fn().mockResolvedValue({ state: "not-found" }),
      retryReference: vi.fn().mockResolvedValue({
        state: "committed",
        commitSha: "c".repeat(40),
      }),
      getDeploymentStatus: vi.fn().mockResolvedValue("deployed"),
      retryDeployment: vi.fn().mockResolvedValue({
        state: "blocked",
        detail: "deployment_retry_claim_lost",
      }),
    };
    repository = {
      getRevision: async (_workspaceId, revision) =>
        application.queries.getRevision(revision),
      getCurrent: async () => application.queries.getCurrent(),
      isCurrent: async (revision) =>
        application.queries.isRevisionCurrent(revision),
      listContributors: async () => [editorId],
    };
  });

  function publicationApplication(
    extra: Partial<Parameters<typeof createContentPublicationApplication>[0]> = {},
  ) {
    const clock = [
      "2026-07-27T10:01:00.000Z",
      "2026-07-27T10:02:00.000Z",
      "2026-07-27T10:03:00.000Z",
      "2026-07-27T10:04:00.000Z",
    ];
    return createContentPublicationApplication({
      publishedSiteLanguages: referenceSiteDefinition.site.languages,
      store: createInMemoryContentPublicationStore(),
      revisions: repository,
      publisher,
      pageComponents,
      isDefinition: (value): value is SiteDefinition =>
        isSiteDefinitionWithPageComponents(value, pageComponents),
      now: () => clock.shift() ?? "2026-07-27T10:05:00.000Z",
      ...extra,
    });
  }

  async function publishWith(
    reader: ContentPublishedRevisionReader,
    restorer: ContentPublicationDraftRestorer,
    extra: Partial<Parameters<typeof createContentPublicationApplication>[0]> = {},
  ) {
    const app = publicationApplication({
      publishedRevisions: reader,
      draftRestorer: restorer,
      ...extra,
    });
    const approval = await app.commands.approve({
      workspaceId,
      revision: 1,
      approvedBy: membershipId,
      previewConfirmed: true,
    });
    const publication = await app.commands.publish({
      workspaceId,
      approvalId: approval.id,
      requestedBy: membershipId,
      idempotencyKey: "publish-registered-story",
    });
    await app.commands.refresh(publication.id);
    await app.commands.refresh(publication.id);
    vi.mocked(restorer.restore).mockResolvedValue({
      workspaceId: createContentWorkspaceId("workspace_restored"),
      revision: 0,
      sourcePublicationId: publication.id,
    });
    return { app, approval, publication };
  }

  function restorer(): ContentPublicationDraftRestorer {
    return {
      restore: vi.fn().mockResolvedValue({
        workspaceId: createContentWorkspaceId("workspace_restored"),
        revision: 0,
        sourcePublicationId: createContentPublicationId(`publish_${"0".repeat(32)}`),
      }),
    };
  }

  it("commits the prop as a Markdown file covered by the approved artifact hash", async () => {
    const reader: ContentPublishedRevisionReader = {
      readPublishedArtifact: vi.fn(async () => null),
    };
    const { approval } = await publishWith(reader, restorer());

    const story = committed.find(({ path }) => path === storyPath);
    expect(story?.bytes).toBe("A rewritten story\n");
    expect(await hashContentPublicationArtifacts(committed)).toBe(
      approval.fingerprint.artifactHash,
    );
  });

  it("reads the file back from the published commit and restores the same definition", async () => {
    const reader: ContentPublishedRevisionReader = {
      readPublishedArtifact: vi.fn(async ({ path }) =>
        committed.find((artifact) => artifact.path === path)?.bytes ?? null,
      ),
    };
    const restore = restorer();
    const { app, publication } = await publishWith(reader, restore);

    await app.commands.restore({
      sourcePublicationId: publication.id,
      actorId: editorId,
      workspaceId: createContentWorkspaceId("workspace_restored"),
      idempotencyKey: "restore-registered-story",
    });

    expect(reader.readPublishedArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ path: storyPath }),
    );
    expect(vi.mocked(restore.restore).mock.calls.at(-1)![0]!.definition).toEqual(
      (await application.queries.getCurrent()).definition,
    );
  });

  it("restores a publication made before registered rich text was published", async () => {
    // Before ADR-0059, publication had no registry, so the commit has no
    // file for the registered prop. The foundation registry does not hold
    // the "longStory" component, so it makes that same older file set.
    const store = createInMemoryContentPublicationStore();
    const reader: ContentPublishedRevisionReader = {
      readPublishedArtifact: vi.fn(async ({ path }) =>
        committed.find((artifact) => artifact.path === path)?.bytes ?? null,
      ),
    };
    const restore = restorer();
    const { publication } = await publishWith(reader, restore, {
      store,
      pageComponents: foundationPageComponentRegistry,
    });
    expect(committed.map(({ path }) => path)).not.toContain(storyPath);

    await publicationApplication({
      store,
      publishedRevisions: reader,
      draftRestorer: restore,
    }).commands.restore({
      sourcePublicationId: publication.id,
      actorId: editorId,
      workspaceId: createContentWorkspaceId("workspace_restored"),
      idempotencyKey: "restore-older-publication",
    });

    expect(vi.mocked(restore.restore).mock.calls.at(-1)![0]!.definition).toEqual(
      (await application.queries.getCurrent()).definition,
    );
  });

  it("refuses to restore when the published file does not match the definition", async () => {
    const reader: ContentPublishedRevisionReader = {
      readPublishedArtifact: vi.fn(async ({ path }) =>
        path === storyPath
          ? "A story nobody approved\n"
          : committed.find((artifact) => artifact.path === path)?.bytes ?? null,
      ),
    };
    const { app, publication } = await publishWith(reader, restorer());

    await expect(
      app.commands.restore({
        sourcePublicationId: publication.id,
        actorId: editorId,
        workspaceId: createContentWorkspaceId("workspace_restored"),
        idempotencyKey: "restore-registered-story-mismatch",
      }),
    ).rejects.toEqual(
      new ContentPublicationValidationError("restore_artifact_mismatch"),
    );
  });
});

describe("the published site bundle of a registered rich-text prop", () => {
  it("holds the prop's rich-text file when the registry is given", () => {
    const paths = (bundle: ReturnType<typeof createPublishedSiteBundle>) =>
      bundle.richTextArtifacts.map(({ filePath }) => filePath);

    expect(paths(createPublishedSiteBundle(definition, pageComponents))).toContain(
      storyPath,
    );
    expect(paths(createPublishedSiteBundle(definition))).not.toContain(storyPath);
  });
});
