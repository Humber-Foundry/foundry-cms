import {
  ContentRevisionConfigurationError,
  createContentRevisionApplication,
  type ContentActorId,
  type ContentWorkspaceId,
} from "@humber-foundry/application";

import {
  installedSiteDefinition,
  isInstalledSiteDefinition,
} from "../foundry/site-definition";
import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { upgradeSiteDefinitionForCurrentSchema } from "./content-schema-recovery";
import {
  createD1ContentRevisionStore,
  hydrateManagedBlogPosts,
  type D1ContentRevisionInitializationExtension,
} from "./d1-content-revision-store";
import {
  gitContentProductionBase,
  resolveContentReleaseInputs,
} from "./content-release-inputs";
import type { HumanAccessEnvironment } from "./human-access-configuration";

function application(input: {
  environment: HumanAccessEnvironment;
  workspaceId: ContentWorkspaceId;
  actorId: ContentActorId;
  initialDefinition: SiteDefinition;
  initialCreatedBy?: ContentActorId;
  initializationExtension?: D1ContentRevisionInitializationExtension;
  authorizeLanguageSettings?: () => Promise<unknown>;
}) {
  if (input.environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const { productionBaseCommit, rendererVersion } =
    resolveContentReleaseInputs(input.environment);
  return createContentRevisionApplication({
    siteDefinition: installedSiteDefinition,
    ...(input.authorizeLanguageSettings === undefined
      ? {}
      : { authorizeLanguageSettings: input.authorizeLanguageSettings }),
    pageComponents: installedPageComponentRegistry,
    isDefinition: isInstalledSiteDefinition,
    initialDefinition: input.initialDefinition,
    ...(input.initialCreatedBy === undefined
      ? {}
      : { initialCreatedBy: input.initialCreatedBy }),
    store: createD1ContentRevisionStore(
      input.environment.FOUNDRY_DB,
      installedSiteDefinition.site.id,
      input.workspaceId,
      input.initializationExtension,
    ),
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    rendererVersion,
    productionBase: (contentHash) =>
      gitContentProductionBase(productionBaseCommit, contentHash),
  });
}

/**
 * The content revision application for one workspace and actor, from the
 * given environment's D1 database. Give `authorizeLanguageSettings` only
 * where a person signed in, so the command that changes the site languages
 * can check that this person is the Owner. Without it, that command refuses
 * every caller, as for an MCP client.
 */
export async function createContentRevisionApplicationForEnvironment(
  environment: HumanAccessEnvironment,
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
  { authorizeLanguageSettings }: {
    authorizeLanguageSettings?: () => Promise<unknown>;
  } = {},
) {
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  return application({
    environment,
    workspaceId,
    actorId,
    authorizeLanguageSettings,
    initialDefinition: await hydrateManagedBlogPosts(
      environment.FOUNDRY_DB,
      installedSiteDefinition,
    ),
  });
}

export function createRestoredContentRevisionApplicationForEnvironment(
  environment: HumanAccessEnvironment,
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
  definition: SiteDefinition,
  initializationExtension?: D1ContentRevisionInitializationExtension,
) {
  let current: SiteDefinition;
  try {
    current = upgradeSiteDefinitionForCurrentSchema(definition);
  } catch {
    throw new ContentRevisionConfigurationError();
  }
  if (
    current.site.id !== installedSiteDefinition.site.id ||
    current.schemaVersion !== installedSiteDefinition.schemaVersion ||
    current.definitionVersion !== installedSiteDefinition.definitionVersion
  ) {
    throw new ContentRevisionConfigurationError();
  }
  return application({
    environment,
    workspaceId,
    actorId,
    initialDefinition: current,
    initialCreatedBy: actorId,
    initializationExtension,
  });
}
