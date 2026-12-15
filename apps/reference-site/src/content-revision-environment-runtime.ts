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
}) {
  if (input.environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  const { productionBaseCommit, rendererVersion } =
    resolveContentReleaseInputs(input.environment);
  return createContentRevisionApplication({
    siteDefinition: installedSiteDefinition,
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

export async function createContentRevisionApplicationForEnvironment(
  environment: HumanAccessEnvironment,
  workspaceId: ContentWorkspaceId,
  actorId: ContentActorId,
) {
  if (environment.FOUNDRY_DB === undefined) {
    throw new ContentRevisionConfigurationError();
  }
  return application({
    environment,
    workspaceId,
    actorId,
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
