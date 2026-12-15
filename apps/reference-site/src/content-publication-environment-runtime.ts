import {
  confirmVerifiedArchiveWithdrawals,
} from "./d1-blog-post-operations-store";
import {
  ContentRevisionConfigurationError,
  createContentPublicationApplication,
  parseProductionBase,
  type ContentApprovalId,
  type ContentActorId,
  type ContentPublication,
  type ContentPublicationDraftRestorer,
  type ContentPublicationRevisionRepository,
  type ContentPublishedRevisionReader,
  type ContentRevision,
  type ContentPublisher,
  type ContentWorkspaceId,
} from "@humber-foundry/application";
import { createContentRevisionApplicationForEnvironment } from "./content-revision-environment-runtime";
import { createD1ContentPublicationStore } from "./d1-content-publication-store";
import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  findContentRevision,
  findVerifiedPublicationOrder,
  listContentRevisionContributors,
  reconcileVerifiedBlogPostPublication,
} from "./d1-content-revision-store";
import {
  createGitHubContentPublisher,
  readGitHubContentPublisherConfiguration,
} from "./github-content-publisher";
import type { HumanAccessEnvironment } from "./human-access-configuration";
import {
  installedSiteDefinition,
  isInstalledSiteDefinition,
} from "../foundry/site-definition";
import { datesForPublication } from "./published-dates";

export function createD1ContentPublicationApplication(input: {
  database: NonNullable<HumanAccessEnvironment["FOUNDRY_DB"]>;
  revisions: ContentPublicationRevisionRepository;
  publisher: ContentPublisher;
  publishedRevisions?: ContentPublishedRevisionReader;
  draftRestorer?: ContentPublicationDraftRestorer;
  restoreSourcePublication?: ContentPublication;
  /** The Owner check for a change to the site languages (#376). */
  authorizeLanguageSettings?: () => Promise<unknown>;
}) {
  return createContentPublicationApplication({
    isDefinition: isInstalledSiteDefinition,
    pageComponents: installedPageComponentRegistry,
    // The installed definition is the live site that each draft starts
    // from, so its language settings are the ones a restore or a publish
    // may change only for the Owner.
    publishedSiteLanguages: installedSiteDefinition.site.languages,
    ...(input.authorizeLanguageSettings === undefined
      ? {}
      : { authorizeLanguageSettings: input.authorizeLanguageSettings }),
    store: createD1ContentPublicationStore(input.database),
    revisions: input.revisions,
    publisher: input.publisher,
    ...(input.publishedRevisions === undefined ? {} : {
      publicationDates: (revision) => datesForPublication({
        revision,
        reader: input.publishedRevisions!,
        contentRevisionHistory: async () => {
          const rows = await input.database.prepare(
            `SELECT created_at, definition_json FROM content_revisions
             WHERE workspace_id = ?1 AND revision <= ?2 ORDER BY revision`,
          ).bind(revision.workspaceId, revision.revision)
            .all<{ created_at: string; definition_json: string }>();
          return rows.results.map((row) => ({
            createdAt: row.created_at,
            pages: (JSON.parse(row.definition_json) as { pages?: Array<{ id: string }> }).pages ?? [],
          }));
        },
        postRevisionCreatedAt: (postId, postRevision) =>
          d1PostRevisionCreatedAt(input.database, revision, postId, postRevision),
      }),
    }),
    ...(input.publishedRevisions === undefined
      ? {}
      : { publishedRevisions: input.publishedRevisions }),
    ...(input.draftRestorer === undefined
      ? {}
      : { draftRestorer: input.draftRestorer }),
    ...(input.restoreSourcePublication === undefined
      ? {}
      : { restoreSourcePublication: input.restoreSourcePublication }),
    onVerifiedLive: async (publication, revision) => {
      const siteId = revision.definition.site.id;
      await reconcileVerifiedBlogPostPublication(
        input.database,
        siteId,
        revision.definition,
        await findVerifiedPublicationOrder(
          input.database,
          publication.id,
        ),
        publication.requestedAt,
      );
      await confirmVerifiedArchiveWithdrawals(
        input.database,
        siteId,
        publication.id,
        revision.definition,
        publication.updatedAt,
      );
    },
  });
}

/**
 * When the post revision a draft revision holds was saved, from its stored
 * render artifact and post revision row. `null` when there is no such row.
 * The published date of a changed post comes from this.
 */
export async function d1PostRevisionCreatedAt(
  database: NonNullable<HumanAccessEnvironment["FOUNDRY_DB"]>,
  revision: ContentRevision,
  postId: string,
  postRevision: number,
): Promise<string | null> {
  const row = await database.prepare(
            `SELECT selected.created_at
             FROM blog_post_render_artifacts AS artifact
             JOIN blog_post_revisions AS selected
               ON selected.revision_id = artifact.post_revision_id
             WHERE artifact.workspace_id = ?1
               AND artifact.content_revision = ?2
               AND artifact.post_id = ?3
               AND artifact.post_revision = ?4
               AND selected.site_id = ?5`,
  ).bind(revision.workspaceId, revision.revision, postId, postRevision,
    revision.definition.site.id).first<{ created_at: string }>();
  return row?.created_at ?? null;
}

export async function validateContentApprovalProductionAuthority(
  environment: HumanAccessEnvironment & {
    FOUNDRY_DB: NonNullable<HumanAccessEnvironment["FOUNDRY_DB"]>;
  },
  approvalId: ContentApprovalId,
  ownedPublicationIdempotencyKey?: string,
) {
  const store = createD1ContentPublicationStore(environment.FOUNDRY_DB);
  const approval = await store.findApproval(approvalId);
  if (approval === null) {
    return false;
  }
  if (ownedPublicationIdempotencyKey !== undefined) {
    const ownedPublication = await store.findPublicationByIdempotency({
      workspaceId: approval.workspaceId,
      idempotencyKey: ownedPublicationIdempotencyKey,
    });
    if (
      ownedPublication !== null &&
      await store.hasScheduledPublicationOwnership({
        publicationId: ownedPublication.id,
      }) &&
      ownedPublication.approvalId === approval.id &&
      ownedPublication.fingerprint === approval.fingerprint.value &&
      (
        ownedPublication.status === "requested" ||
        ownedPublication.status === "committed" ||
        ownedPublication.status === "building" ||
        ownedPublication.status === "deployed" ||
        ownedPublication.status === "unknown" ||
        ownedPublication.status === "verified-live" ||
        (
          ownedPublication.status === "failed" &&
          approval.invalidatedAt === null
        )
      )
    ) {
      return true;
    }
  }
  if (approval.invalidatedAt !== null) {
    return false;
  }
  const base = parseProductionBase(approval.fingerprint.productionBase);
  const publisher = createGitHubContentPublisher({
    configuration:
      readGitHubContentPublisherConfiguration(environment),
  });
  const [head, releaseIsLive] = await Promise.all([
    publisher.getProductionHead(),
    publisher.isReleaseLive({
      commitSha: base.commitSha,
      contentHash: base.contentHash,
      schemaVersion: approval.fingerprint.schemaVersion,
    }),
  ]);
  if (head === base.commitSha && releaseIsLive) {
    return true;
  }
  await store.invalidateApproval({
    approvalId,
    invalidatedAt: new Date().toISOString(),
    reason: "production_changed",
  });
  return false;
}

export async function createContentPublicationApplicationForEnvironment(
  environment: HumanAccessEnvironment,
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
) {
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const database = environment.FOUNDRY_DB;
  const revisionApplication =
    await createContentRevisionApplicationForEnvironment(
      environment,
      workspaceId,
      actorId,
    );
  const publisher = createGitHubContentPublisher({
    configuration: readGitHubContentPublisherConfiguration(environment),
  });
  return createD1ContentPublicationApplication({
    database,
    revisions: {
      getRevision: (targetWorkspaceId, revision) =>
        findContentRevision(database, targetWorkspaceId, revision),
      getCurrent: () => revisionApplication.queries.getCurrent(),
      isCurrent: (revision) =>
        revisionApplication.queries.isRevisionCurrent(revision),
      listContributors: (targetWorkspaceId, revision) =>
        listContentRevisionContributors(
          database,
          targetWorkspaceId,
          revision,
        ),
    },
    publisher,
    publishedRevisions: publisher,
  });
}
