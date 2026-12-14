import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  referenceSiteDefinition,
  sectionTypeTextFields,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import { mcpToolInputValidators } from "./mcp-tool-input-validators.mjs";

/**
 * A registered field key has the field key shape (ADR-0059). Each text of a
 * registered section then gets a field path that the precompiled MCP
 * `foundry.content.patch` input validator accepts, and the draft writes it.
 */

const keyShapeComponent = createRegisteredPageComponent({
  type: "keyShapes",
  label: "Key shapes",
  fields: {
    heroTitle: { control: "text", label: "Hero title", defaultValue: "Hello" },
    label_2: { control: "text", label: "Second label", defaultValue: "Two" },
    details: {
      control: "object",
      label: "Details",
      fields: {
        subTitle: { control: "text", label: "Subtitle", defaultValue: "Sub" },
      },
      defaultValue: { subTitle: "Sub" },
    },
    cards: {
      control: "array",
      label: "Cards",
      fields: {
        cardBody: { control: "textarea", label: "Card body", defaultValue: "Body" },
      },
      defaultValue: [{ cardBody: "First" }, { cardBody: "Second" }],
    },
  },
});
const registry = createPageComponentRegistry(foundationPageComponentRegistry, [
  keyShapeComponent,
]);
const home = homePage(referenceSiteDefinition);
const definition: SiteDefinition = {
  ...referenceSiteDefinition,
  pages: [
    ...referenceSiteDefinition.pages.map((page) =>
      page.id !== home.id
        ? page
        : {
            ...page,
            sections: [...page.sections, keyShapeComponent.createDefault("section_shapes")],
          },
    ),
    {
      ...home,
      id: "page_more",
      slug: "more",
      title: "More",
      sections: [keyShapeComponent.createDefault("section_more_shapes")],
    },
  ],
};

const patchInputIsValid = (field: string) =>
  mcpToolInputValidators["foundry.content.patch"]!.call(
    { installedSectionTypes: registry.allowedComponents },
    {
      workspaceId: "workspace_key_shapes",
      expectedRevision: 0,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      operations: [{ op: "set", field, value: "New words" }],
    },
  );

describe("field paths of registered text through the MCP content.patch input", () => {
  const registeredPaths = listEditableSiteFields(definition, registry)
    .map(({ path }) => path)
    .filter((path) => path.includes(".props."));

  it("gives each text its own path", () => {
    expect([...registeredPaths].sort()).toEqual([
      "page_more.section_more_shapes.props.cards.section_more_shapes_item_1.cardBody",
      "page_more.section_more_shapes.props.cards.section_more_shapes_item_2.cardBody",
      "page_more.section_more_shapes.props.details.subTitle",
      "page_more.section_more_shapes.props.heroTitle",
      "page_more.section_more_shapes.props.label_2",
      "section_shapes.props.cards.section_shapes_item_1.cardBody",
      "section_shapes.props.cards.section_shapes_item_2.cardBody",
      "section_shapes.props.details.subTitle",
      "section_shapes.props.heroTitle",
      "section_shapes.props.label_2",
    ]);
  });

  it("accepts every path in the precompiled content.patch input validator", () => {
    expect(registeredPaths.filter((path) => !patchInputIsValid(path))).toEqual([]);
  });

  it("accepts every path template the section list shows, once filled in", () => {
    const filled = sectionTypeTextFields(keyShapeComponent).map(({ path }) =>
      path
        .replace("<sectionId>", "section_shapes")
        .replace("<itemId>", "section_shapes_item_1"),
    );

    expect(filled.every((path) => registeredPaths.includes(path))).toBe(true);
    expect(filled.filter((path) => !patchInputIsValid(path))).toEqual([]);
  });

  it("refuses a path with a key the registry refuses, so the two rules match", () => {
    for (const key of ["hero-title", "_label", "Title", "a/b"]) {
      expect({ key, valid: patchInputIsValid(`section_shapes.props.${key}`) }).toEqual({
        key,
        valid: false,
      });
      expect(() =>
        createRegisteredPageComponent({
          type: "refusedKey",
          label: "Refused key",
          fields: { [key]: { control: "text", label: "Text", defaultValue: "Text" } },
        }),
      ).toThrow(/page_component_field_key_invalid/u);
    }
  });

  it("writes the text at each path", () => {
    const result = applySiteDefinitionEdits(
      definition,
      registeredPaths.map((path) => ({ path, value: `Set at ${path}` })),
      (value): value is SiteDefinition =>
        isSiteDefinitionWithPageComponents(value, registry),
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      listEditableSiteFields(result.definition, registry)
        .filter(({ path }) => path.includes(".props."))
        .every(({ path, value }) => value === `Set at ${path}`),
    ).toBe(true);
  });
});
