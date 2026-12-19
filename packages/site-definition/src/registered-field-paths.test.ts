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
  requireUniqueSiteFieldPaths,
  sectionTypeTextFields,
  serializeRichTextDocument,
  serializeSiteDefinitionRichTextForPublication,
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
      // A section id is unique across the whole site (ADR-0072).
      sections: [cardGridComponent.createDefault("about_cards")],
    }),
  };
}

function cardGrid(definition: SiteDefinition, pageId: string): RegisteredPageSection {
  const page = definition.pages.find(({ id }) => id === pageId)!;
  return page.sections.find(
    (section): section is RegisteredPageSection =>
      section.type === "registered" && section.component === "cardGrid",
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

    expect(paths).toContain("page_about.about_cards.props.title");
    expect(paths).toContain(
      "page_about.about_cards.props.cards.about_cards_item_2.body",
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
      { path: "page_about.about_cards.props.cards.about_cards_item_1.title", value: "About card" },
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

const text = { control: "text", label: "Text", defaultValue: "Text" } as const;

const renameSteps =
  "Rename the key in the registration. Rename the stored prop in each page that uses the component. Then save the draft, approve it and publish it.";

describe("a field key that does not have the field key shape", () => {
  const keyRefusal = (component: string, key: string) =>
    `page_component_field_key_invalid: component "${component}", key "${key}". A field key starts with a lowercase letter and holds only letters, digits and "_". ${renameSteps}`;

  it.each([["hero-title"], ["_label"], ["Title"], ["a.b"], [""], ["a/b"]])(
    "refuses the key %j and names the component and the key",
    (key) => {
      expect(() =>
        createRegisteredPageComponent({
          type: "badKey",
          label: "Bad key",
          fields: { [key]: text },
        }),
      ).toThrow(new TypeError(keyRefusal("badKey", key)));
    },
  );

  it("refuses the key inside an object and inside a list item, and names where it is", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "badObject",
        label: "Bad",
        fields: {
          a: {
            control: "object",
            label: "A",
            defaultValue: { "b-c": "Text" },
            fields: { "b-c": text },
          },
        },
      }),
    ).toThrow(new TypeError(keyRefusal("badObject", "a.b-c")));
    expect(() =>
      createRegisteredPageComponent({
        type: "badItem",
        label: "Bad",
        fields: {
          cards: {
            control: "array",
            label: "Cards",
            defaultValue: [{ "x.y": "Text" }],
            fields: { "x.y": text },
          },
        },
      }),
    ).toThrow(new TypeError(keyRefusal("badItem", "cards.x.y")));
  });

  it("is refused when a registry is built from a registration made by hand", () => {
    const handMade = {
      ...cardGridComponent,
      type: "handMade",
      fields: { ...cardGridComponent.fields, "title-extra": text },
    };

    expect(() =>
      createPageComponentRegistry(foundationPageComponentRegistry, [handMade]),
    ).toThrow(new TypeError(keyRefusal("handMade", "title-extra")));
  });
});

describe("two field keys that differ only in letter case", () => {
  const twinRefusal = (component: string, first: string, second: string) =>
    `page_component_field_key_case_twin: component "${component}", keys "${first}" and "${second}". These keys differ only in letter case. This applies to every key, because a key can be part of a published rich-text file name, and a file system that ignores letter case gives the two names one file. ${renameSteps}`;

  it("is refused at the top level", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "caseTwins",
        label: "Case twins",
        fields: { fooBar: text, foobar: text },
      }),
    ).toThrow(new TypeError(twinRefusal("caseTwins", "fooBar", "foobar")));
  });

  it("is refused inside an object and inside a list item", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "objectTwins",
        label: "Twins",
        fields: {
          a: {
            control: "object",
            label: "A",
            defaultValue: { noteText: "Text", notetext: "Text" },
            fields: { noteText: text, notetext: text },
          },
        },
      }),
    ).toThrow(new TypeError(twinRefusal("objectTwins", "a.noteText", "a.notetext")));
    expect(() =>
      createRegisteredPageComponent({
        type: "itemTwins",
        label: "Twins",
        fields: {
          cards: {
            control: "array",
            label: "Cards",
            defaultValue: [{ bodyText: "Text", bodytext: "Text" }],
            fields: { bodyText: text, bodytext: text },
          },
        },
      }),
    ).toThrow(new TypeError(twinRefusal("itemTwins", "cards.bodyText", "cards.bodytext")));
  });

  it("is refused when a registry is built from a registration made by hand", () => {
    const badShapeTwins = {
      ...cardGridComponent,
      type: "handMadeTwins",
      fields: { ...cardGridComponent.fields, Title2: text, title2: text },
    };
    const twins = {
      ...cardGridComponent,
      type: "handMadeTwins",
      fields: { ...cardGridComponent.fields, titleTwo: text, titletwo: text },
    };

    expect(() =>
      createPageComponentRegistry(foundationPageComponentRegistry, [twins]),
    ).toThrow(new TypeError(twinRefusal("handMadeTwins", "titleTwo", "titletwo")));
    // A key that is not the field key shape is refused first.
    expect(() =>
      createPageComponentRegistry(foundationPageComponentRegistry, [badShapeTwins]),
    ).toThrow(/page_component_field_key_invalid: component "handMadeTwins", key "Title2"/u);
  });

  it("refuses a list field that is a case twin of the item id the list gets", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "idTwin",
        label: "Id twin",
        fields: {
          cards: {
            control: "array",
            label: "Cards",
            defaultValue: [{ iD: "Text" }],
            fields: { iD: text },
          },
        },
      }),
    ).toThrow(
      new TypeError(
        twinRefusal("idTwin", "cards.id", "cards.iD").replace(
          '"cards.id" and',
          '"cards.id" (the id each list item gets) and',
        ),
      ),
    );
  });

  it("allows the same key in a list item and at the top level", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "sameKeyInList",
        label: "Same key",
        fields: {
          title: text,
          cards: {
            control: "array",
            label: "Cards",
            defaultValue: [{ title: "Text" }],
            fields: { title: text },
          },
        },
      }),
    ).not.toThrow();
  });

  it("allows the same key in two different objects", () => {
    expect(() =>
      createRegisteredPageComponent({
        type: "sameKeyTwoLevels",
        label: "Same key",
        fields: {
          title: text,
          details: {
            control: "object",
            label: "Details",
            defaultValue: { title: "Text" },
            fields: { title: text },
          },
        },
      }),
    ).not.toThrow();
  });
});

describe("two items of one section with the same id", () => {
  function withDuplicateItemIds(): SiteDefinition {
    const definition = withCardGrids();
    const home = homePage(definition);
    return {
      ...definition,
      pages: definition.pages.map((page) =>
        page.id !== home.id
          ? page
          : {
              ...page,
              sections: page.sections.map((section) => {
                if (section.id !== "section_cards" || section.type !== "registered") {
                  return section;
                }
                const cards = section.props.cards as Array<Record<string, unknown>>;
                return {
                  ...section,
                  props: {
                    ...section.props,
                    cards: cards.map((card) => ({ ...card, id: "section_cards_item_1" })),
                  },
                };
              }),
            },
      ),
    };
  }

  it("is refused by the section's validation", () => {
    const section = homePage(withDuplicateItemIds()).sections.find(
      ({ id }) => id === "section_cards",
    );

    expect(cardGridComponent.validate(section)).toEqual({
      ok: false,
      errors: {
        "section_cards.props": "Give each item its own id: section_cards_item_1 is used twice.",
      },
    });
    expect(isSiteDefinitionWithPageComponents(withDuplicateItemIds(), registry)).toBe(
      false,
    );
  });

  it("is named by the duplicate field path guard when it gets the registry", () => {
    expect(() => requireUniqueSiteFieldPaths(withDuplicateItemIds())).not.toThrow();
    expect(() => requireUniqueSiteFieldPaths(withDuplicateItemIds(), registry)).toThrow(
      expect.objectContaining({
        name: "DuplicateEditableSiteFieldPathError",
        path: "section_cards.props.cards.section_cards_item_1.title",
      }),
    );
  });

  it("refuses an edit batch with the path, before any write", () => {
    expect(() =>
      applySiteDefinitionEdits(
        withDuplicateItemIds(),
        [{ path: "section_cards.props.title", value: "Our new work" }],
        (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
        registry,
      ),
    ).toThrow(
      expect.objectContaining({
        path: "section_cards.props.cards.section_cards_item_1.title",
      }),
    );
  });
});

describe("an item id that would make an unclear path", () => {
  // This list declares its own `id` field. Item "a" has the text
  // `a.body.title`, and item "a.body" would have the text `title`: both at
  // `section_ids.props.cards.a.body.title`.
  const declaredIdComponent = createRegisteredPageComponent({
    type: "declaredIdCards",
    label: "Declared id cards",
    fields: {
      cards: {
        control: "array",
        label: "Cards",
        fields: {
          id: { control: "text", label: "Card id", defaultValue: "a", editable: false },
          title: { control: "text", label: "Title", defaultValue: "A card" },
          body: {
            control: "object",
            label: "Body",
            fields: { title: { control: "text", label: "Title", defaultValue: "Inner" } },
            defaultValue: { title: "Inner" },
          },
        },
        defaultValue: [{ id: "a", title: "A card", body: { title: "Inner" } }],
      },
    },
  });
  const declaredIdRegistry = createPageComponentRegistry(
    foundationPageComponentRegistry,
    [declaredIdComponent],
  );
  const section = {
    ...declaredIdComponent.createDefault("section_ids"),
    props: {
      cards: [
        { id: "a", title: "First", body: { title: "Inner" } },
        { id: "a.body", title: "Second", body: { title: "Other" } },
      ],
    },
  };
  const definition: SiteDefinition = {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id !== homePage(referenceSiteDefinition).id
        ? page
        : { ...page, sections: [...page.sections, section] },
    ),
  };

  it("is refused by the section's validation when the list declares its own id", () => {
    expect(declaredIdComponent.validate(section)).toEqual({
      ok: false,
      errors: {
        "section_ids.props.cards.1":
          'Give this item an id that starts with a lowercase letter and holds only lowercase letters, digits and "_".',
      },
    });
  });

  it("gives no field path to that item", () => {
    const paths = listEditableSiteFields(definition, declaredIdRegistry).map(
      ({ path }) => path,
    );

    expect(paths.filter((path) => path.startsWith("section_ids."))).toEqual([
      "section_ids.props.cards.a.title",
      "section_ids.props.cards.a.body.title",
    ]);
  });
});

describe("text inside a list inside a list item", () => {
  const linkGroupsComponent = createRegisteredPageComponent({
    type: "linkGroups",
    label: "Link groups",
    fields: {
      groups: {
        control: "array",
        label: "Groups",
        fields: {
          heading: { control: "text", label: "Heading", defaultValue: "A group" },
          note: { control: "richText", label: "Note", defaultValue: paragraph("A note.") },
          links: {
            control: "array",
            label: "Links",
            fields: {
              label: { control: "text", label: "Label", defaultValue: "A link" },
              href: { control: "url", label: "Address", defaultValue: "mailto:hello@example.com" },
            },
            defaultValue: [{ label: "A link", href: "mailto:hello@example.com" }],
          },
        },
        defaultValue: [
          {
            heading: "First group",
            note: paragraph("First note."),
            links: [
              { label: "First link", href: "mailto:hello@example.com" },
              { label: "Second link", href: "mailto:hello@example.com" },
            ],
          },
          {
            heading: "Second group",
            note: paragraph("Second note."),
            links: [{ label: "Third link", href: "mailto:hello@example.com" }],
          },
        ],
      },
    },
  });
  const nestedRegistry = createPageComponentRegistry(foundationPageComponentRegistry, [
    linkGroupsComponent,
  ]);
  const home = homePage(referenceSiteDefinition);
  const definition: SiteDefinition = {
    ...referenceSiteDefinition,
    pages: referenceSiteDefinition.pages.map((page) =>
      page.id !== home.id
        ? page
        : {
            ...page,
            sections: [...page.sections, linkGroupsComponent.createDefault("section_links")],
          },
    ),
  };

  it("gives each nested item's text a path through both item ids", () => {
    expect(isSiteDefinitionWithPageComponents(definition, nestedRegistry)).toBe(true);
    const fields = listEditableSiteFields(definition, nestedRegistry).filter(({ path }) =>
      path.startsWith("section_links."),
    );

    expect(fields.map(({ path, label }) => [path, label])).toEqual([
      ["section_links.props.groups.section_links_item_1.heading", "Groups 1: Heading"],
      ["section_links.props.groups.section_links_item_1.note", "Groups 1: Note"],
      [
        "section_links.props.groups.section_links_item_1.links.section_links_item_2.label",
        "Groups 1: Links 1: Label",
      ],
      [
        "section_links.props.groups.section_links_item_1.links.section_links_item_3.label",
        "Groups 1: Links 2: Label",
      ],
      ["section_links.props.groups.section_links_item_4.heading", "Groups 2: Heading"],
      ["section_links.props.groups.section_links_item_4.note", "Groups 2: Note"],
      [
        "section_links.props.groups.section_links_item_4.links.section_links_item_5.label",
        "Groups 2: Links 1: Label",
      ],
    ]);
    expect(sectionTypeTextFields(linkGroupsComponent).map(({ path }) => path)).toEqual([
      "<sectionId>.props.groups.<itemId>.heading",
      "<sectionId>.props.groups.<itemId>.note",
      "<sectionId>.props.groups.<itemId>.links.<itemId>.label",
    ]);
  });

  it("writes one nested link label by path", () => {
    const result = applySiteDefinitionEdits(
      definition,
      [
        {
          path: "section_links.props.groups.section_links_item_4.links.section_links_item_5.label",
          value: "Renamed link",
        },
      ],
      (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, nestedRegistry),
      nestedRegistry,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const section = homePage(result.definition).sections.find(
      ({ id }) => id === "section_links",
    ) as RegisteredPageSection;
    const groups = section.props.groups as Array<{ links: Array<{ label: string }> }>;
    expect(groups.map(({ links }) => links.map(({ label }) => label))).toEqual([
      ["First link", "Second link"],
      ["Renamed link"],
    ]);
  });

  it("publishes a nested rich-text prop as a file named by its path", () => {
    const files = serializeSiteDefinitionRichTextForPublication(definition, nestedRegistry)
      .filter(({ fieldPath }) => fieldPath.startsWith("section_links."))
      .map(({ filePath, markdown }) => [filePath, markdown]);

    expect(files).toEqual([
      [
        "content/rich-text/section_links/props/groups/section_links_item_1/note.md",
        "First note\\.\n",
      ],
      [
        "content/rich-text/section_links/props/groups/section_links_item_4/note.md",
        "Second note\\.\n",
      ],
    ]);
  });
});

describe("published rich-text files of a registered section", () => {
  it("publishes a registered rich-text prop on the same path rule as other rich text", () => {
    const files = serializeSiteDefinitionRichTextForPublication(withCardGrids(), registry).map(
      ({ fieldPath, filePath, markdown }) => ({ fieldPath, filePath, markdown }),
    );

    expect(files).toEqual(
      expect.arrayContaining([
        {
          fieldPath: "section_cards.props.story",
          filePath: "content/rich-text/section_cards/props/story.md",
          markdown: "A long story\\.\n",
        },
        {
          fieldPath: "page_about.about_cards.props.story",
          filePath: "content/rich-text/page_about/about_cards/props/story.md",
          markdown: "A long story\\.\n",
        },
      ]),
    );
  });

  it("keeps the file set of a site with no registry the same as before", () => {
    expect(
      serializeSiteDefinitionRichTextForPublication(withCardGrids()).some(({ fieldPath }) =>
        fieldPath.includes(".props."),
      ),
    ).toBe(false);
  });
});
