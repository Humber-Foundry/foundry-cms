import "server-only";
import {
  installedSiteDefinition,
  isInstalledSiteDefinition,
} from "../foundry/site-definition";
import { installedPageComponentRegistry } from "../foundry/page-components";

import {
  ContentRevisionConfigurationError,
  ContentPublicationValidationError,
  createContentPublicationApplication,
  createInMemoryContentPublicationStore,
  type ContentActorId,
  type ContentPublication,
  type ContentPublicationId,
  type ContentPublicationStore,
  type ContentPublisher,
  type ContentWorkspaceId,
} from "@humber-foundry/application";

import {
  createD1ContentPublicationApplication,
} from "./content-publication-environment-runtime";
import {
  loadContentRevisionApplication,
  loadRestoredContentRevisionApplication,
} from "./content-revision-runtime";
import { createD1ContentPublicationStore } from "./d1-content-publication-store";
import {
  findContentRevision,
  listContentRevisionContributors,
} from "./d1-content-revision-store";
import {
  contentPublicationSetupGuide,
  listMissingContentPublicationSettings,
  type ContentPublicationReadiness,
} from "./content-publication-readiness";
import {
  createGitHubContentPublisher,
  readGitHubContentPublisherConfiguration,
} from "./github-content-publisher";
import { loadHumanAccessEnvironment } from "./human-access-environment";
import type { HumanAccessEnvironment } from "./human-access-environment";

const localRuntime = globalThis as typeof globalThis & {
  __foundryContentPublicationStore?: ReturnType<
    typeof createInMemoryContentPublicationStore
  >;
};
localRuntime.__foundryContentPublicationStore ??=
  createInMemoryContentPublicationStore();

const localPublisher: ContentPublisher = {
  async getChannelConfigurationHash() {
    return "local-publication-disabled";
  },
  async getProductionHead() {
    throw new ContentRevisionConfigurationError();
  },
  async isReleaseLive() {
    return false;
  },
  async createCommit() {
    return { state: "blocked", detail: "local_publication_disabled" };
  },
  async reconcileCommit() {
    return { state: "not-found" };
  },
  async retryReference() {
    throw new ContentRevisionConfigurationError();
  },
  async getDeploymentStatus() {
    return "unknown";
  },
  async retryDeployment() {
    throw new ContentRevisionConfigurationError();
  },
};

function publicationQueries(store: ContentPublicationStore) {
  return Object.freeze({
    getLatest: store.findLatestPublication,
    get: store.findPublication,
    listHistory: () => store.listPublicationHistory(50),
  });
}

export async function loadContentPublicationQueries() {
  if (process.env.NODE_ENV === "development") {
    return publicationQueries(
      localRuntime.__foundryContentPublicationStore!,
    );
  }
  const environment = await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  return publicationQueries(
    createD1ContentPublicationStore(environment.FOUNDRY_DB),
  );
}

/**
 * The content publication application for one workspace and actor. Give
 * `authorizeLanguageSettings` where a person signed in, so an approval or a
 * restore that changes the site languages can check that this person is the
 * Owner. Without it, such an approval or restore is refused.
 */
export async function loadContentPublicationApplication(
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
  restoreSourcePublication?: ContentPublication,
  environmentOverride?: HumanAccessEnvironment,
  { authorizeLanguageSettings }: {
    authorizeLanguageSettings?: () => Promise<unknown>;
  } = {},
) {
  const revisionApplication = await loadContentRevisionApplication(
    workspaceId,
    actorId,
    environmentOverride,
  );
  if (
    process.env.NODE_ENV === "development" &&
    environmentOverride === undefined
  ) {
    return createContentPublicationApplication({
      isDefinition: isInstalledSiteDefinition,
      pageComponents: installedPageComponentRegistry,
      publishedSiteLanguages: installedSiteDefinition.site.languages,
      ...(authorizeLanguageSettings === undefined
        ? {}
        : { authorizeLanguageSettings }),
      store: localRuntime.__foundryContentPublicationStore!,
      revisions: {
        async getRevision(targetWorkspaceId, revision) {
          const targetApplication =
            targetWorkspaceId === workspaceId
              ? revisionApplication
              : await loadContentRevisionApplication(
                  targetWorkspaceId,
                  actorId,
                  environmentOverride,
                );
          return targetApplication.queries.getRevision(revision);
        },
        getCurrent: () => revisionApplication.queries.getCurrent(),
        isCurrent: (revision) =>
          revisionApplication.queries.isRevisionCurrent(revision),
        async listContributors(_workspaceId, revision) {
          const selected =
            await revisionApplication.queries.getRevision(revision);
          return selected === null ||
            selected.createdBy === "system:published-base"
            ? []
            : [selected.createdBy];
        },
      },
      publisher: localPublisher,
      restoreSourcePublication,
    });
  }
  const environment =
    environmentOverride ?? await loadHumanAccessEnvironment();
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const publisher = createGitHubContentPublisher({
    configuration: readGitHubContentPublisherConfiguration(environment),
  });
  return createD1ContentPublicationApplication({
    database: environment.FOUNDRY_DB,
    revisions: {
      getRevision: (targetWorkspaceId, revision) =>
        findContentRevision(
          environment.FOUNDRY_DB!,
          targetWorkspaceId,
          revision,
        ),
      getCurrent: () => revisionApplication.queries.getCurrent(),
      isCurrent: (revision) =>
        revisionApplication.queries.isRevisionCurrent(revision),
      listContributors: (targetWorkspaceId, revision) =>
        listContentRevisionContributors(
          environment.FOUNDRY_DB!,
          targetWorkspaceId,
          revision,
        ),
    },
    publisher,
    publishedRevisions: publisher,
    restoreSourcePublication,
    authorizeLanguageSettings,
    draftRestorer: {
      async restore(input) {
        const restored = await loadRestoredContentRevisionApplication(
          input.workspaceId,
          input.actorId,
          input.definition,
        );
        const revision = await restored.commands.create({
          actorId: input.actorId,
          workspaceId: input.workspaceId,
          idempotencyKey: input.idempotencyKey,
        });
        return {
          workspaceId: revision.workspaceId,
          revision: revision.revision,
          sourcePublicationId: input.sourcePublicationId,
        };
      },
    },
  });
}

export async function loadContentPublicationRestoreApplication(
  sourcePublicationId: ContentPublicationId,
  actorId: ContentActorId,
  options: { authorizeLanguageSettings?: () => Promise<unknown> } = {},
) {
  const queries = await loadContentPublicationQueries();
  const sourcePublication = await queries.get(sourcePublicationId);
  if (sourcePublication === null) {
    throw new ContentPublicationValidationError(
      "restore_source_not_found",
    );
  }
  return loadContentPublicationApplication(
    sourcePublication.workspaceId,
    actorId,
    sourcePublication,
    undefined,
    options,
  );
}

/**
 * Whether site publishing is connected for this installation.
 *
 * This is a read-only report for the dashboard and for an agent, in the same
 * spirit as `readCampaignDeliveryReadiness` in `campaign-runtime.ts`. It
 * names the settings that are still missing and never returns a setting's
 * value, a token or a key. `connected` means the settings
 * `readGitHubContentPublisherConfiguration` needs are present; it does not
 * mean GitHub or Cloudflare were reached, because this check makes no
 * network call.
 */
export async function readContentPublicationReadiness(): Promise<ContentPublicationReadiness> {
  if (process.env.NODE_ENV === "development") {
    return Object.freeze({
      state: "local_development" as const,
      missingSettings: Object.freeze([]),
      setupGuide: contentPublicationSetupGuide,
    });
  }
  const environment = await loadHumanAccessEnvironment();
  const missingSettings = listMissingContentPublicationSettings(environment);
  return Object.freeze({
    state:
      missingSettings.length === 0
        ? ("connected" as const)
        : ("not_configured" as const),
    missingSettings,
    setupGuide: contentPublicationSetupGuide,
  });
}
