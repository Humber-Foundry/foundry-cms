import {
  canonicalJson,
} from "@humber-foundry/application";
import {
  createRichTextDocumentFromPlainText,
  designContract,
  findPageById,
  homePage,
  isPageCompositionSlotId,
  toPageComposition,
  type PageSection,
  type SiteDefinition,
} from "@humber-foundry/site-definition";
import { upgradeInstalledSiteDefinition } from "../foundry/site-definition";

import {
  excludeCompositionOwnedEdits,
  mergeRecoverySources,
  recoveryFields,
  translationRecoveryEdits,
  type StaleRecoveryEdit,
} from "./content-editor-recovery";

/**
 * The home page's media manifest path.
 *
 * Media recovery is the home page's alone: the screen that offers a recovered
 * manifest, and the sender that replays it, both read this one path. Carrying
 * another page's manifest would mean a record no part of that chain can use,
 * so a page below the home page has no media record. Giving every page one is
 * its own ticket; this ticket moves the sections, not the photos.
 */
export const mediaManifestRecoveryPath = "home.media";

function upgradeLegacyPageComponent(component: unknown): PageSection {
  // A registered section has no design variant to add, so it is kept as it
  // is. Before #343 this refused every page that held one.
  if (
    typeof component === "object" &&
    component !== null &&
    "type" in component &&
    component.type === "registered"
  ) {
    return component as PageSection;
  }
  if (
    typeof component !== "object" ||
    component === null ||
    !("type" in component) ||
    typeof component.type !== "string" ||
    !(component.type in designContract.variants)
  ) {
    throw new Error("unsupported_legacy_page_component");
  }
  const type = component.type as Exclude<PageSection["type"], "registered">;
  let upgraded: Record<string, unknown> = { ...component };
  if ("variant" in upgraded) {
    if (
      typeof upgraded.variant !== "string" ||
      !designContract.variants[type].values.includes(
        upgraded.variant as never,
      )
    ) {
      throw new Error("unsupported_legacy_component_variant");
    }
  } else {
    upgraded = {
      ...upgraded,
      variant: designContract.variants[type].values[0],
    };
  }
  if (
    type === "callToAction" &&
    "body" in upgraded &&
    typeof upgraded.body === "string"
  ) {
    upgraded = {
      ...upgraded,
      body: createRichTextDocumentFromPlainText(upgraded.body),
    };
  }
  return upgraded as PageSection;
}

export function upgradeSiteDefinitionForCurrentSchema(
  definition: SiteDefinition,
): SiteDefinition {
  try {
    return upgradeInstalledSiteDefinition(definition);
  } catch {
    throw new Error("unsupported_site_definition_schema");
  }
}

export function durableSchemaRecoveryEdits(
  baseDefinition: SiteDefinition,
  currentDefinition: SiteDefinition,
): StaleRecoveryEdit[] {
  const base = upgradeSiteDefinitionForCurrentSchema(baseDefinition);
  const current = upgradeSiteDefinitionForCurrentSchema(currentDefinition);
  // The text of a registered section is a field record of its own. The
  // page's structure record keeps the text of a section the page already
  // holds, so without it that text would be lost (#343).
  const baseFields = new Map(
    recoveryFields(base).map((field) => [field.path, field]),
  );
  const fieldEdits = recoveryFields(current).flatMap(
    ({ path, value, format }) => {
      const baseField = baseFields.get(path);
      if (baseField === undefined || baseField.value === value) {
        return [];
      }
      if (format === "richText") {
        return baseField.format === "richText"
          ? [
              {
                path,
                format,
                baseValue: baseField.value,
                value,
              },
            ]
          : [];
      }
      return [
        {
          path,
          baseValue: baseField.value,
          value,
        },
      ];
    },
  ) satisfies StaleRecoveryEdit[];
  const baseMedia = canonicalJson(homePage(base).media ?? []);
  const currentMedia = canonicalJson(homePage(current).media ?? []);
  const mediaEdits: StaleRecoveryEdit[] =
    baseMedia === currentMedia
      ? []
      : [
          {
            path: mediaManifestRecoveryPath,
            baseValue: baseMedia,
            value: currentMedia,
          },
        ];
  // Every page is compared with its own earlier self, so a structural change
  // on one page is written under that page's slot id and can only ever be
  // restored to that page. See ADR-0032.
  const compositionEdits: StaleRecoveryEdit[] = [];
  let keptFieldEdits = fieldEdits;
  for (const currentPage of current.pages) {
    const basePage = findPageById(base, currentPage.id);
    if (basePage === undefined) continue;
    const baseComposition = toPageComposition(basePage);
    const currentComposition = toPageComposition(currentPage);
    if (
      JSON.stringify(baseComposition) === JSON.stringify(currentComposition)
    ) {
      continue;
    }
    const baseComponentIds = new Set(
      baseComposition.components.map(({ id }) => id),
    );
    compositionEdits.push({
      path: currentComposition.slotId,
      baseValue: JSON.stringify(baseComposition),
      value: JSON.stringify(currentComposition),
    });
    keptFieldEdits = excludeCompositionOwnedEdits(
      keptFieldEdits,
      currentPage,
      currentComposition.components.filter(
        ({ id }) => !baseComponentIds.has(id),
      ),
    );
  }
  return [
    ...compositionEdits,
    ...mediaEdits,
    ...keptFieldEdits,
    // Each translation under its language and path, so a French change
    // saved in the old workspace is carried too (#343).
    ...translationRecoveryEdits(base, current),
  ];
}

export function mergeDurableAndOutboxRecoveryEdits(
  durableEdits: ReadonlyArray<StaleRecoveryEdit>,
  outboxEdits: ReadonlyArray<StaleRecoveryEdit>,
): StaleRecoveryEdit[] {
  return mergeRecoverySources(
    durableEdits,
    upgradeLegacyRecoveryEdits(outboxEdits),
  );
}

export function upgradeLegacyRecoveryEdits(
  edits: ReadonlyArray<StaleRecoveryEdit>,
): StaleRecoveryEdit[] {
  return edits.map(upgradeLegacyStructuralRecoveryEdit);
}

function upgradeLegacyComposition(encoded: string): string {
  const composition: unknown = JSON.parse(encoded);
  if (
    typeof composition !== "object" ||
    composition === null ||
    !("slotId" in composition) ||
    typeof composition.slotId !== "string" ||
    !isPageCompositionSlotId(composition.slotId) ||
    !("components" in composition) ||
    !Array.isArray(composition.components)
  ) {
    throw new Error("invalid_legacy_page_composition");
  }
  return JSON.stringify({
    ...composition,
    components: composition.components.map(upgradeLegacyPageComponent),
  });
}

function upgradeLegacyStructuralRecoveryEdit(
  edit: StaleRecoveryEdit,
): StaleRecoveryEdit {
  return isPageCompositionSlotId(edit.path)
    ? {
        path: edit.path,
        baseValue: upgradeLegacyComposition(edit.baseValue),
        value: upgradeLegacyComposition(edit.value),
      }
    : edit;
}
