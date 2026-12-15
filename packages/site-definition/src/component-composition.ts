import { repeatedSectionIdSentence } from "./section-ids-core.mjs";
import { registeredArrayItems } from "./site-definition-projection.mjs";
import type {
  PageSection,
  SiteDefinition,
  SitePage,
} from "./index";
import {
  foundationPageComponentRegistry,
  type PageComponentField,
  type PageComponentRegistry,
  type PageSectionContext,
} from "./page-component-registry";
import { pageCompositionSlotId, replacePage } from "./pages";

export type PageComponentType = Exclude<PageSection["type"], "registered">;

export type PageComposition = Readonly<{
  /**
   * The section slot this composition fills. It names one page — see
   * `pageCompositionSlotId` — so a composition can never be applied to a page
   * it was not built for.
   */
  slotId: string;
  components: ReadonlyArray<PageSection>;
}>;

export type PageCompositionResult =
  | Readonly<{ ok: true; definition: SiteDefinition }>
  | Readonly<{ ok: false; errors: Readonly<Record<string, string>> }>;

const foundationCompositionComponents = Object.freeze(
  Object.fromEntries(
    foundationPageComponentRegistry.allowedComponents.map((type) => {
      const registration = foundationPageComponentRegistry.components[type]!;
      return [
        type,
        Object.freeze({
          label: registration.label,
          editableProps: registration.editableFields,
        }),
      ];
    }),
  ),
);

/**
 * The section slot as the contract describes it. `id` and `path` are the home
 * page's, because the contract is published as one shape and the home page's
 * identifiers are the ones already in stored drafts and published files. Use
 * `pageCompositionSlotId(page)` for the slot of any one page.
 */
export const pageCompositionContract = Object.freeze({
  slot: Object.freeze({
    id: "slot_home_sections" as const,
    path: "home.sections" as const,
    minItems: 1,
    maxItems: 12,
    allowedComponents: foundationPageComponentRegistry.allowedComponents,
  }),
  components: foundationCompositionComponents,
});

export function createDefaultPageSection(
  type: string,
  id: string,
  context?: PageSectionContext,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): PageSection {
  return registry.createDefault(type, id, context);
}

/** The sections of one page, as the slot the visual editor fills. */
export function toPageComposition(page: SitePage): PageComposition {
  return {
    slotId: pageCompositionSlotId(page),
    components: page.sections,
  };
}

/**
 * One page's structure without its words: which sections it holds, of which
 * type, in which order. Two drafts with the same identity differ only in text.
 */
export function toPageCompositionIdentity(
  page: SitePage,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): Readonly<{
  slotId: PageComposition["slotId"];
  components: ReadonlyArray<
    Readonly<{ id: string; type: string }>
  >;
}> {
  return {
    slotId: pageCompositionSlotId(page),
    components: page.sections.map((section) => ({
      id: section.id,
      type: registry.keyFor(section),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateObjectKeys(
  value: unknown,
  expected: ReadonlyArray<string>,
  path: string,
  errors: Record<string, string>,
): value is Record<string, unknown> {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== expected.length ||
    Object.keys(value).some((key) => !expected.includes(key))
  ) {
    errors[path] = "Use only fields registered by the Site Definition.";
    return false;
  }
  return true;
}

/**
 * The sections of `page` that protected scaffolding points at with a `#id`
 * anchor, so the editor can refuse to remove one and leave a dead link.
 *
 * `sections` is what the page is about to hold; it defaults to what it holds
 * now. Only this page's anchors count, because an anchor is resolved within
 * the page it is on.
 */
export function referencedPageComponentIds(
  definition: SiteDefinition,
  page: SitePage,
  sections: ReadonlyArray<PageSection> = page.sections,
): ReadonlySet<string> {
  const referenced = new Set<string>();
  const componentIds = new Set(page.sections.map(({ id }) => id));
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    for (const [key, nested] of Object.entries(value)) {
      if (
        key === "href" &&
        typeof nested === "string" &&
        /^#[a-z][a-z0-9_]*$/u.test(nested) &&
        componentIds.has(nested.slice(1))
      ) {
        referenced.add(nested.slice(1));
      } else {
        visit(nested);
      }
    }
  };
  visit(definition.site);
  visit(sections);
  return referenced;
}

function protectedRegisteredFieldShape(
  field: PageComponentField,
  value: unknown,
): unknown {
  if (field.editable === false) return structuredClone(value);
  if (field.control === "object" && isRecord(value)) {
    const protectedEntries = Object.entries(field.fields).flatMap(
      ([key, nested]) => {
        const protectedValue = protectedRegisteredFieldShape(
          nested,
          value[key],
        );
        return protectedValue === undefined ? [] : [[key, protectedValue]];
      },
    );
    return protectedEntries.length === 0
      ? undefined
      : Object.fromEntries(protectedEntries);
  }
  if (field.control === "array" && Array.isArray(value)) {
    let protectsNestedValue = false;
    const protectedItems = value.map((item) => {
      if (!isRecord(item)) return item;
      const entries = Object.entries(field.fields).flatMap(([key, nested]) => {
          const protectedValue = protectedRegisteredFieldShape(
            nested,
            item[key],
          );
          return protectedValue === undefined ? [] : [[key, protectedValue]];
        });
      if (entries.length > 0) protectsNestedValue = true;
      return Object.fromEntries(entries);
    });
    return protectsNestedValue ? protectedItems : undefined;
  }
  return undefined;
}

function protectedShape(
  section: PageSection,
  registry: PageComponentRegistry,
  normalizeNestedIds = false,
  protectVariant = true,
): Record<string, unknown> {
  const registration = registry.components[registry.keyFor(section)]!;
  const protectedSection = structuredClone(section) as unknown as Record<
    string,
    unknown
  >;
  delete protectedSection.id;
  // Which languages a section is hidden in is a layout choice, the same as
  // its place on the page, so a composition may change it. The validator
  // checks that each one is a site language (spec #291 section 4.5).
  delete protectedSection.hiddenIn;
  // Variants are owned by the outer controlled-design fields. Composition
  // submissions carry them for rendering, so the domain boundary must protect
  // them from stale or direct composition writes.
  if (!protectVariant) {
    delete protectedSection.variant;
  }
  if (section.type === "registered") {
    const props = isRecord(protectedSection.props)
      ? protectedSection.props
      : {};
    protectedSection.props = Object.fromEntries(
      Object.entries(registration.fields).flatMap(([key, field]) => {
        const protectedValue = protectedRegisteredFieldShape(field, props[key]);
        return protectedValue === undefined ? [] : [[key, protectedValue]];
      }),
    );
  } else {
    for (const property of registration.editableFields) {
      delete protectedSection[property];
    }
  }
  const normalizeProtectedShape = (
    value: unknown,
    root = false,
    preserveAll = false,
  ): unknown => {
    if (Array.isArray(value)) {
      return value.map((nested) =>
        normalizeProtectedShape(nested, false, preserveAll),
      );
    }
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key, nested]) =>
              root ||
              preserveAll ||
              typeof nested !== "string" ||
              key === "id" ||
              key === "type" ||
              key === "href",
          )
          .map(([key, nested]) => [
            key,
            key === "id" && normalizeNestedIds
              ? "$stableId"
              : normalizeProtectedShape(
                  nested,
                  false,
                  preserveAll ||
                    (section.type === "registered" && key === "props"),
                ),
          ]),
      );
    }
    return value;
  };
  return normalizeProtectedShape(protectedSection, true) as Record<
    string,
    unknown
  >;
}

function equalProtectedShape(
  left: PageSection,
  right: PageSection,
  registry: PageComponentRegistry,
  normalizeNestedIds = false,
  protectVariant = true,
): boolean {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(canonicalize);
    }
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nested]) => [key, canonicalize(nested)]),
      );
    }
    return value;
  };
  return (
    JSON.stringify(
      canonicalize(
        protectedShape(left, registry, normalizeNestedIds, protectVariant),
      ),
    ) ===
    JSON.stringify(
      canonicalize(
        protectedShape(right, registry, normalizeNestedIds, protectVariant),
      ),
    )
  );
}

function nestedSectionRecords(
  section: PageSection,
): ReadonlyArray<{ id: string }> {
  switch (section.type) {
    case "hero":
      return [section.primaryAction, section.secondaryAction];
    case "services":
      return section.items;
    case "proof":
      return section.metrics;
    case "callToAction":
      return [section.action];
    case "registered":
      // The items of every array in the props, in the order the 1.8.0
      // projection numbers them, so one rule names every nested item.
      return registeredArrayItems(section.props) as Array<{ id: string }>;
  }
}

export function remapPageSectionNestedIds(
  section: PageSection,
): PageSection {
  const remapped = structuredClone(section);
  nestedSectionRecords(remapped).forEach((record, index) => {
    (record as { id: string }).id = `${section.id}_item_${index + 1}`;
  });
  return remapped;
}

function hasCanonicalDuplicateIds(section: PageSection): boolean {
  return nestedSectionRecords(section).every(
    (record, index) =>
      record.id === `${section.id}_item_${index + 1}`,
  );
}

function validateEditableProps(
  section: PageSection,
  registry: PageComponentRegistry,
  errors: Record<string, string>,
): void {
  const validation = registry.validate(section);
  if (!validation.ok) Object.assign(errors, validation.errors);
}

/**
 * The sentence for a save that gives this page a section id another page
 * already holds. It names the id and every page that would hold it, in the
 * words of every other repeated section id refusal (ADR-0072).
 */
function sectionIdOnOtherPageSentence(
  definition: SiteDefinition,
  page: SitePage,
  sectionId: string,
): string {
  return repeatedSectionIdSentence({
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections:
        candidate.id === page.id
          ? [{ id: sectionId }]
          : candidate.sections.filter(({ id }) => id === sectionId),
    })),
  })!;
}

/**
 * The submitted sections written onto one page.
 *
 * `page` is the page the composition belongs to, and the submitted `slotId`
 * must be that page's own slot. Every read below is of `page`, so a
 * composition built for one page can never change another. See ADR-0032.
 */
export function applyPageComposition(
  definition: SiteDefinition,
  page: SitePage,
  value: unknown,
  registry: PageComponentRegistry = foundationPageComponentRegistry,
): PageCompositionResult {
  const errors = Object.create(null) as Record<string, string>;
  const slotIdOfPage = pageCompositionSlotId(page);
  if (!isRecord(value) || value.slotId !== slotIdOfPage) {
    const slotId =
      isRecord(value) && typeof value.slotId === "string"
        ? value.slotId
        : "slotId";
    errors[slotId] = "This slot is not registered by the Site Definition.";
    return { ok: false, errors };
  }
  if (
    !validateObjectKeys(
      value,
      ["slotId", "components"],
      slotIdOfPage,
      errors,
    )
  ) {
    return { ok: false, errors };
  }
  if (!Array.isArray(value.components)) {
    return {
      ok: false,
      errors: {
        [slotIdOfPage]: "Provide the registered components for this slot.",
      },
    };
  }
  if (
    value.components.length < pageCompositionContract.slot.minItems ||
    value.components.length > pageCompositionContract.slot.maxItems
  ) {
    errors[slotIdOfPage] =
      `Use ${pageCompositionContract.slot.minItems}–${pageCompositionContract.slot.maxItems} components.`;
  }

  const existingById = new Map(
    page.sections.map((section) => [section.id, section]),
  );
  const submittedIds = new Set(
    value.components.flatMap((candidate) =>
      isRecord(candidate) && typeof candidate.id === "string"
        ? [candidate.id]
        : [],
    ),
  );
  // A section id is unique across the whole site, not only on its page
  // (ADR-0072). The page being saved may keep its own ids; an id that another
  // page holds is refused, never renamed, because a new id would cut the
  // section off from its field paths and translations.
  const otherPagesSectionIds = new Set(
    definition.pages
      .filter(({ id }) => id !== page.id)
      .flatMap(({ sections }) => sections.map(({ id }) => id)),
  );
  const accepted: PageSection[] = [];
  const ids = new Set<string>();
  const nestedIds = new Set<string>();
  const seedProtectedIds = (entry: unknown): void => {
    if (Array.isArray(entry)) {
      entry.forEach(seedProtectedIds);
      return;
    }
    if (!isRecord(entry)) {
      return;
    }
    for (const [key, nested] of Object.entries(entry)) {
      if (key === "id" && typeof nested === "string") {
        nestedIds.add(nested);
      } else {
        seedProtectedIds(nested);
      }
    }
  };
  seedProtectedIds(definition.site);
  seedProtectedIds({ id: page.id, seo: page.seo });
  for (const candidate of value.components) {
    if (!isRecord(candidate)) {
      errors[slotIdOfPage] =
        "Every slot item must be a registered component.";
      continue;
    }
    const id =
      typeof candidate.id === "string" ? candidate.id : "component";
    if (!/^[a-z][a-z0-9_]*$/u.test(id)) {
      errors[`${id}.id`] = "Use a stable section identifier.";
      continue;
    }
    if (ids.has(id)) {
      errors[`${id}.id`] = "Component identifiers must be unique in the slot.";
      continue;
    }
    if (otherPagesSectionIds.has(id)) {
      errors[`${id}.id`] = sectionIdOnOtherPageSentence(definition, page, id);
      continue;
    }
    ids.add(id);
    const componentKey =
      candidate.type === "registered" && typeof candidate.component === "string"
        ? candidate.component
        : typeof candidate.type === "string"
          ? candidate.type
          : null;
    if (componentKey === null || !Object.hasOwn(registry.components, componentKey)) {
      errors[`${id}.type`] =
        "This component is not registered for the page slot.";
      continue;
    }
    const componentValidation = registry.validate(candidate);
    if (!componentValidation.ok) {
      const validation = componentValidation;
      if (!validation.ok) Object.assign(errors, validation.errors);
      continue;
    }
    const section = candidate as unknown as PageSection;
    const existing = existingById.get(id);
    if (
      existing !== undefined &&
      registry.keyFor(existing) !== registry.keyFor(section)
    ) {
      errors[`${id}.type`] =
        "An existing component cannot change its registered type.";
      continue;
    }
    const submittedContextSections = [
      ...accepted,
      ...page.sections.filter(
        ({ id: existingId }) =>
          submittedIds.has(existingId) &&
          !accepted.some(({ id: acceptedId }) => acceptedId === existingId),
      ),
    ];
    const submittedContextPage = {
      ...page,
      sections: submittedContextSections,
    };
    const defaultScaffold =
      existing === undefined &&
      (
        equalProtectedShape(
          createDefaultPageSection(
            componentKey,
            id,
            { definition, page },
            registry,
          ),
          section,
          registry,
          false,
          false,
        ) ||
        equalProtectedShape(
          createDefaultPageSection(
            componentKey,
            id,
            {
              definition: replacePage(definition, submittedContextPage),
              page: submittedContextPage,
            },
            registry,
          ),
          section,
          registry,
          false,
          false,
        )
      );
    const duplicateScaffold =
      existing === undefined &&
      hasCanonicalDuplicateIds(section) &&
      [...page.sections, ...accepted]
        .filter((source) => registry.keyFor(source) === componentKey)
        .some((source) =>
          equalProtectedShape(source, section, registry, true, false),
        );
    const scaffoldAllowed =
      existing === undefined
        ? defaultScaffold || duplicateScaffold
        : equalProtectedShape(existing, section, registry);
    if (!scaffoldAllowed) {
      const submittedProtected = protectedShape(section, registry);
      const protectedProperty =
        (existing === undefined
          ? undefined
          : Object.keys(submittedProtected).find((property) => {
              const existingValue = protectedShape(existing, registry)[property];
              const submittedValue = submittedProtected[property];
              return (
                JSON.stringify(existingValue) !==
                JSON.stringify(submittedValue)
              );
            })) ??
        Object.keys(submittedProtected).find(
          (property) => property !== "type" && property !== "variant",
        ) ??
        (Object.hasOwn(submittedProtected, "variant")
          ? "variant"
          : undefined) ??
        "type";
      errors[`${id}.${protectedProperty}`] =
        "This component scaffolding is protected by the Site Definition.";
      continue;
    }
    const visitIds = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visitIds);
        return;
      }
      if (!isRecord(value)) {
        return;
      }
      for (const [key, nested] of Object.entries(value)) {
        if (key === "id") {
          if (
            typeof nested !== "string" ||
            !/^[a-z][a-z0-9_]*$/u.test(nested) ||
            nestedIds.has(nested)
          ) {
            errors[`${id}.id`] =
              "Every component and nested item needs a unique stable identifier.";
          } else {
            nestedIds.add(nested);
          }
        } else {
          visitIds(nested);
        }
      }
    };
    visitIds(section);
    validateEditableProps(section, registry, errors);
    accepted.push(structuredClone(section));
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const acceptedIds = new Set(accepted.map(({ id }) => id));
  for (const referencedId of referencedPageComponentIds(
    definition,
    page,
    accepted,
  )) {
    if (!acceptedIds.has(referencedId)) {
      errors[`${referencedId}.id`] =
        "This component is referenced by protected page scaffolding.";
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const next = structuredClone(definition) as SiteDefinition;
  return {
    ok: true,
    definition: replacePage(next, { ...page, sections: accepted }),
  };
}
