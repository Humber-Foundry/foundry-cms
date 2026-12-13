import { describe, expect, it } from "vitest";

import {
  applySiteDefinitionEdits,
  contactFormComponent,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  parseSerializedRichTextDocument,
  referenceSiteDefinition,
  RICH_TEXT_VERSION,
  sectionTypeTextFields,
  serializeRichTextDocument,
  updateEditableSiteField,
  type RegisteredPageSection,
  type RichTextDocument,
  type SiteDefinition,
} from "./index";

function paragraph(text: string): RichTextDocument {
  return {
    version: RICH_TEXT_VERSION,
    type: "document",
    children: [{ type: "paragraph", children: [{ type: "text", text, marks: [] }] }],
  };
}

/**
 * An installation section with every kind of prop: text, a long text, rich
 * text, a photo, a choice, a protected prop, and a list of cards.
 */
const cardGridComponent = createRegisteredPageComponent({
  type: "cardGrid",
  label: "Card grid",
  fields: {
    formId: { control: "text", label: "Form", defaultValue: "contact", editable: false },
    title: { control: "text", label: "Title", defaultValue: "Our work" },
    summary: { control: "textarea", label: "Summary", defaultValue: "What we do." },
    story: { control: "richText", label: "Story", defaultValue: paragraph("A long story.") },
    imageSrc: { control: "image", label: "Image", defaultValue: "/foundry-workshop.svg" },
    tone: {
      control: "select",
      label: "Tone",
      defaultValue: "calm",
      options: [
        { label: "Calm", value: "calm" },
        { label: "Bright", value: "bright" },
      ],
    },
    cards: {
      control: "array",
      label: "Cards",
      minItems: 1,
      maxItems: 4,
      fields: {
        title: { control: "text", label: "Title", defaultValue: "A card" },
        body: { control: "textarea", label: "Body", defaultValue: "A card body." },
        href: { control: "url", label: "Link", defaultValue: "mailto:hello@example.com" },
      },
      defaultValue: [
        { title: "First card", body: "First body.", href: "mailto:hello@example.com" },
        { title: "Second card", body: "Second body.", href: "mailto:hello@example.com" },
      ],
    },
  },
});

const registry = createPageComponentRegistry(foundationPageComponentRegistry, [
  cardGridComponent,
]);

/** The reference site with a card grid on the home page and on a second page. */
function withCardGrids(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  const grid = cardGridComponent.createDefault("section_cards");
  return {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id === home.id ? { ...page, sections: [...page.sections, grid] } : page,
    ).concat({
      id: "page_about",
      slug: "about",
      title: "About",
      seo: structuredClone(home.seo),
      sections: [cardGridComponent.createDefault("section_cards")],
    }),
  };
}

function cardGrid(definition: SiteDefinition, pageId: string): RegisteredPageSection {
  const page = definition.pages.find(({ id }) => id === pageId)!;
  return page.sections.find(
    (section): section is RegisteredPageSection => section.id === "section_cards",
  )!;
}

describe("field paths for the text of an installation-registered section", () => {
  it("gives each text, long text and rich-text prop the path <sectionId>.props.<key>", () => {
    const definition = withCardGrids();
    expect(isSiteDefinitionWithPageComponents(definition, registry)).toBe(true);
    const fields = listEditableSiteFields(definition, registry).filter(
      ({ path }) => path.startsWith("section_cards."),
    );

    expect(fields.map(({ path }) => path)).toEqual([
      "section_cards.props.title",
      "section_cards.props.summary",
      "section_cards.props.story",
      "section_cards.props.cards.section_cards_item_1.title",
      "section_cards.props.cards.section_cards_item_1.body",
      "section_cards.props.cards.section_cards_item_2.title",
      "section_cards.props.cards.section_cards_item_2.body",
    ]);
    const home = homePage(definition);
    expect(fields[0]).toMatchObject({
      label: "Title",
      group: "Page",
      section: "Card grid",
      pageId: home.id,
      format: "plainText",
      multiline: false,
      optional: false,
      value: "Our work",
    });
    expect(fields[1]).toMatchObject({ multiline: true, value: "What we do." });
    expect(fields[2]).toMatchObject({ format: "richText", multiline: true });
    expect(
      parseSerializedRichTextDocument(
        (fields[2] as { value: string }).value as never,
      ),
    ).toEqual(paragraph("A long story."));
    expect(fields[4]).toMatchObject({
      label: "Cards 1: Body",
      multiline: true,
      value: "First body.",
    });
  });

  it("puts the page id in front of the path on a page below the home page", () => {
    const paths = listEditableSiteFields(withCardGrids(), registry)
      .filter(({ pageId }) => pageId === "page_about")
      .map(({ path }) => path);

    expect(paths).toContain("page_about.section_cards.props.title");
    expect(paths).toContain(
      "page_about.section_cards.props.cards.section_cards_item_2.body",
    );
  });

  it("gives no path to a photo, a choice, a link or a protected prop", () => {
    const paths = listEditableSiteFields(withCardGrids(), registry).map(
      ({ path }) => path,
    );

    for (const shared of ["formId", "imageSrc", "tone", "cards"]) {
      expect(paths).not.toContain(`section_cards.props.${shared}`);
    }
    expect(paths.some((path) => path.endsWith(".href") && path.includes(".props."))).toBe(
      false,
    );
  });

  it("lists no registered field when the caller gives no component registry", () => {
    const paths = listEditableSiteFields(withCardGrids()).map(({ path }) => path);

    expect(paths.some((path) => path.includes(".props."))).toBe(false);
  });

  it("gives the foundation contact form block its paths from the foundation registry", () => {
    const home = homePage(referenceSiteDefinition);
    const definition: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: referenceSiteDefinition.pages.map((page) =>
        page.id !== home.id
          ? page
          : {
              ...page,
              sections: [
                ...page.sections,
                contactFormComponent.createDefault("section_contact_form"),
              ],
            },
      ),
    };
    const paths = listEditableSiteFields(
      definition,
      foundationPageComponentRegistry,
    ).map(({ path }) => path);

    expect(paths).toEqual(
      expect.arrayContaining([
        "section_contact_form.props.title",
        "section_contact_form.props.body",
        "section_contact_form.props.actionLabel",
      ]),
    );
    expect(paths).not.toContain("section_contact_form.props.formId");
  });

  it("keeps each card's path on its card when the cards are reordered", () => {
    const definition = withCardGrids();
    const home = homePage(definition);
    const grid = cardGrid(definition, home.id);
    const reordered: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id !== home.id
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.id !== grid.id
                  ? section
                  : {
                      ...grid,
                      props: {
                        ...grid.props,
                        cards: [...(grid.props.cards as unknown[])].reverse(),
                      },
                    },
              ),
            },
      ),
    };
    const valueAt = (source: SiteDefinition, path: string) =>
      listEditableSiteFields(source, registry).find((field) => field.path === path)
        ?.value;

    for (const path of [
      "section_cards.props.cards.section_cards_item_1.title",
      "section_cards.props.cards.section_cards_item_2.body",
    ]) {
      expect(valueAt(reordered, path)).toBe(valueAt(definition, path));
    }
    expect(valueAt(reordered, "section_cards.props.cards.section_cards_item_1.title")).toBe(
      "First card",
    );
  });
});

describe("writing the text of an installation-registered section by path", () => {
  const isDefinition = (value: unknown): value is SiteDefinition =>
    isSiteDefinitionWithPageComponents(value, registry);

  it("sets a title and one card's body, and leaves the other card as it was", () => {
    const definition = withCardGrids();
    const result = applySiteDefinitionEdits(
      definition,
      [
        { path: "section_cards.props.title", value: "Our new work" },
        {
          path: "section_cards.props.cards.section_cards_item_2.body",
          value: "A rewritten second body.",
        },
      ],
      isDefinition,
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const grid = cardGrid(result.definition, homePage(definition).id);
    expect(grid.props.title).toBe("Our new work");
    expect(grid.props.cards).toEqual([
      {
        id: "section_cards_item_1",
        title: "First card",
        body: "First body.",
        href: "mailto:hello@example.com",
      },
      {
        id: "section_cards_item_2",
        title: "Second card",
        body: "A rewritten second body.",
        href: "mailto:hello@example.com",
      },
    ]);
    // The same section on the second page is a different field.
    expect(cardGrid(result.definition, "page_about").props.title).toBe("Our work");
  });

  it("writes the card the item id names after the cards are reordered", () => {
    const definition = withCardGrids();
    const home = homePage(definition);
    const grid = cardGrid(definition, home.id);
    const cards = [...(grid.props.cards as Array<Record<string, unknown>>)].reverse();
    const reordered: SiteDefinition = {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id !== home.id
          ? page
          : {
              ...page,
              sections: page.sections.map((section) =>
                section.id === grid.id ? { ...grid, props: { ...grid.props, cards } } : section,
              ),
            },
      ),
    };
    const result = applySiteDefinitionEdits(
      reordered,
      [{ path: "section_cards.props.cards.section_cards_item_1.title", value: "Renamed first" }],
      isDefinition,
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const written = cardGrid(result.definition, home.id).props.cards as Array<
      Record<string, unknown>
    >;
    expect(written.map(({ id, title }) => [id, title])).toEqual([
      ["section_cards_item_2", "Second card"],
      ["section_cards_item_1", "Renamed first"],
    ]);
  });

  it("sets a rich-text prop by path", () => {
    const result = applySiteDefinitionEdits(
      withCardGrids(),
      [
        {
          path: "section_cards.props.story",
          format: "richText",
          value: serializeRichTextDocument(paragraph("A new story.")),
        },
      ],
      isDefinition,
      registry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(cardGrid(result.definition, homePage(result.definition).id).props.story).toEqual(
      paragraph("A new story."),
    );
  });

  it("refuses an empty registered text, a photo path and a path with no registry", () => {
    const definition = withCardGrids();
    const empty = applySiteDefinitionEdits(
      definition,
      [{ path: "section_cards.props.title", value: "  " }],
      isDefinition,
      registry,
    );
    expect(empty).toEqual({
      ok: false,
      errors: { "section_cards.props.title": "Enter at least one visible character." },
    });
    const photo = applySiteDefinitionEdits(
      definition,
      [{ path: "section_cards.props.imageSrc", value: "/other.svg" }],
      isDefinition,
      registry,
    );
    expect(photo.ok).toBe(false);
    const noRegistry = applySiteDefinitionEdits(
      definition,
      [{ path: "section_cards.props.title", value: "Our new work" }],
      isDefinition,
    );
    expect(noRegistry.ok).toBe(false);
  });

  it("updates one registered field for the editor's live preview", () => {
    const updated = updateEditableSiteField(
      withCardGrids(),
      { path: "page_about.section_cards.props.cards.section_cards_item_1.title", value: "About card" },
      registry,
    );

    expect(updated).not.toBeNull();
    expect(
      (cardGrid(updated!, "page_about").props.cards as Array<Record<string, unknown>>)[0]!
        .title,
    ).toBe("About card");
  });
});

describe("the text fields a section type offers", () => {
  it("names each registered text field with the path template content.patch accepts", () => {
    expect(sectionTypeTextFields(cardGridComponent)).toEqual([
      { name: "title", label: "Title", format: "plainText", path: "<sectionId>.props.title" },
      { name: "summary", label: "Summary", format: "plainText", path: "<sectionId>.props.summary" },
      { name: "story", label: "Story", format: "richText", path: "<sectionId>.props.story" },
      {
        name: "cards.title",
        label: "Cards: Title",
        format: "plainText",
        path: "<sectionId>.props.cards.<itemId>.title",
      },
      {
        name: "cards.body",
        label: "Cards: Body",
        format: "plainText",
        path: "<sectionId>.props.cards.<itemId>.body",
      },
    ]);
  });

  it("names each built-in text field at <sectionId>.<name>", () => {
    expect(
      sectionTypeTextFields(foundationPageComponentRegistry.components.hero!).map(
        ({ path }) => path,
      ),
    ).toEqual(["<sectionId>.eyebrow", "<sectionId>.title", "<sectionId>.summary"]);
  });

  it("lists only paths the field list holds, for every section type", () => {
    const home = homePage(referenceSiteDefinition);
    for (const type of registry.allowedComponents) {
      const section = registry.createDefault(type, "section_probe", {
        definition: referenceSiteDefinition,
        page: home,
      });
      const definition: SiteDefinition = {
        ...referenceSiteDefinition,
        pages: referenceSiteDefinition.pages.map((page) =>
          page.id === home.id ? { ...page, sections: [...page.sections, section] } : page,
        ),
      };
      const fields = new Map(
        listEditableSiteFields(definition, registry).map((field) => [field.path, field]),
      );
      const itemIds =
        section.type === "registered"
          ? Object.values(section.props).flatMap((value) =>
              Array.isArray(value)
                ? value.flatMap((item) =>
                    typeof item === "object" && item !== null && "id" in item
                      ? [String(item.id)]
                      : [],
                  )
                : [],
            )
          : [];
      for (const listed of sectionTypeTextFields(registry.components[type]!)) {
        const paths = listed.path.includes("<itemId>")
          ? itemIds.map((itemId) =>
              listed.path.replace("<sectionId>", "section_probe").replace("<itemId>", itemId),
            )
          : [listed.path.replace("<sectionId>", "section_probe")];
        expect(paths.length, `${type} ${listed.name}`).toBeGreaterThan(0);
        for (const path of paths) {
          expect(fields.get(path), `${type} ${path}`).toMatchObject({
            format: listed.format,
            group: "Page",
          });
        }
      }
    }
  });
});
