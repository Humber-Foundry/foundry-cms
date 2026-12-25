import { describe, expect, it } from "vitest";

import {
  homePage,
  createPageComponentRegistry,
  createPageComponentRegistryFromRegistrations,
  createRegisteredPageComponent,
  mergePageComponentFieldEdit,
  foundationPageComponentRegistry,
  isSiteDefinitionWithPageComponents,
  applyPageComposition,
  toPageComposition,
  referenceSiteDefinition,
  type RegisteredPageSection,
} from "./index";

const story = createRegisteredPageComponent({
  type: "imageCopyStory",
  label: "Image and copy story",
  fields: {
    eyebrow: {
      control: "text",
      label: "Eyebrow",
      defaultValue: "A shared practice",
    },
    title: {
      control: "text",
      label: "Title",
      defaultValue: "Make room for a better question",
    },
    body: {
      control: "textarea",
      label: "Body",
      defaultValue: "A generous workshop starts with curiosity.",
    },
    imageSrc: {
      control: "image",
      label: "Image",
      defaultValue: "/workshop.svg",
    },
    imageAlt: {
      control: "text",
      label: "Image description",
      defaultValue: "People sharing ideas around a workshop table",
    },
  },
});

const registry = createPageComponentRegistry(
  foundationPageComponentRegistry,
  [story],
);

if (false) {
  createRegisteredPageComponent({
    type: "typedDefaultProof",
    label: "Typed default proof",
    fields: {
      panel: {
        control: "object",
        label: "Panel",
        fields: {
          title: { control: "text", label: "Title", defaultValue: "Title" },
          body: { control: "textarea", label: "Body", defaultValue: "Body" },
        },
        // @ts-expect-error A nested default must provide every registered field.
        defaultValue: { title: "Missing the body" },
      },
    },
  });
}

describe("installation-owned page component registry", () => {
  it("uses complete registry schemas to validate foundation components", () => {
    for (const registration of Object.values(
      foundationPageComponentRegistry.components,
    )) {
      expect(Object.keys(registration.fields).length).toBeGreaterThan(0);
      expect(registration.editableFields.length).toBeGreaterThan(0);
    }
    const invalidHero = {
      ...homePage(referenceSiteDefinition).sections[0],
      primaryAction: {
        id: "hero_action",
        label: "Unsafe",
        href: "javascript:alert(1)",
      },
    };
    expect(foundationPageComponentRegistry.validate(invalidHero)).toMatchObject({
      ok: false,
      errors: {
        "section_hero.primaryAction.href":
          "Use a safe page, email, or HTTPS URL.",
      },
    });
  });

  it("provides typed defaults and editable metadata for a registered component", () => {
    const section = registry.createDefault(
      "imageCopyStory",
      "section_story",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );

    expect(section).toEqual({
      id: "section_story",
      type: "registered",
      component: "imageCopyStory",
      props: {
        eyebrow: "A shared practice",
        title: "Make room for a better question",
        body: "A generous workshop starts with curiosity.",
        imageSrc: "/workshop.svg",
        imageAlt: "People sharing ideas around a workshop table",
      },
    });
    expect(registry.components.imageCopyStory.editableFields).toEqual([
      "eyebrow",
      "title",
      "body",
      "imageSrc",
      "imageAlt",
    ]);
  });

  it("validates an installed definition through its registry and fails closed elsewhere", () => {
    const definition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [
            ...homePage(referenceSiteDefinition).sections,
            registry.createDefault(
              "imageCopyStory",
              "section_story",
              {
                definition: referenceSiteDefinition,
                page: homePage(referenceSiteDefinition),
              },
            ),
          ],
        },
      ],
    };

    expect(isSiteDefinitionWithPageComponents(definition, registry)).toBe(true);
    expect(
      isSiteDefinitionWithPageComponents(
        {
          ...definition,
          pages: [
            {
              ...homePage(definition),
              sections: [
                ...homePage(definition).sections.slice(0, -1),
                {
                  id: "section_unknown",
                  type: "registered",
                  component: "notInstalled",
                  props: { title: "Unsafe" },
                },
              ],
            },
          ],
        },
        registry,
      ),
    ).toBe(false);
    expect(isSiteDefinitionWithPageComponents(definition)).toBe(false);
  });

  it("rejects unknown fields, blank required values, and unsafe image sources", () => {
    const valid = registry.createDefault(
      "imageCopyStory",
      "section_story",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    if (valid.type !== "registered") throw new Error("expected_registered_component");
    const invalid = {
      ...valid,
      props: {
        ...valid.props,
        title: " ",
        imageSrc: "javascript:alert(1)",
        extra: "not registered",
      },
    };

    expect(registry.validate(invalid)).toEqual({
      ok: false,
      errors: {
        "section_story.props": "Use only fields registered by this component.",
        "section_story.props.imageSrc": "Use a safe site image path or HTTPS image URL.",
        "section_story.props.title": "Enter at least one visible character.",
      },
    });
  });

  it("protects registered properties marked non-editable", () => {
    const themedStory = createRegisteredPageComponent({
      type: "themedStory",
      label: "Themed story",
      fields: {
        title: { control: "text", label: "Title", defaultValue: "A story" },
        theme: {
          control: "select",
          label: "Theme",
          defaultValue: "warm",
          options: [
            { label: "Warm", value: "warm" },
            { label: "Cool", value: "cool" },
          ],
          editable: false,
        },
      },
    });
    const themedRegistry = createPageComponentRegistry(
      foundationPageComponentRegistry,
      [themedStory],
    );
    const initial = themedRegistry.createDefault(
      "themedStory",
      "section_themed_story",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    if (initial.type !== "registered") throw new Error("expected_registered_component");
    const inserted = applyPageComposition(
      referenceSiteDefinition,
      homePage(referenceSiteDefinition),
      {
        ...toPageComposition(homePage(referenceSiteDefinition)),
        components: [...homePage(referenceSiteDefinition).sections, initial],
      },
      themedRegistry,
    );
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    const changedTheme = {
      ...initial,
      props: { ...initial.props, theme: "cool" },
    };
    const changed = applyPageComposition(
      inserted.definition,
      homePage(inserted.definition),
      {
        ...toPageComposition(homePage(inserted.definition)),
        components: [
          ...homePage(inserted.definition).sections.slice(0, -1),
          changedTheme,
        ],
      },
      themedRegistry,
    );
    expect(changed).toMatchObject({
      ok: false,
      errors: {
        "section_themed_story.props":
          "This component scaffolding is protected by the Site Definition.",
      },
    });
  });

  it("protects nested non-editable fields inside an editable object", () => {
    const profile = createRegisteredPageComponent({
      type: "profileCard",
      label: "Profile card",
      fields: {
        profile: {
          control: "object",
          label: "Profile",
          fields: {
            name: { control: "text", label: "Name", defaultValue: "A person" },
            internalId: {
              control: "text",
              label: "Internal identifier",
              defaultValue: "profile_default",
              editable: false,
            },
          },
          defaultValue: {
            name: "A person",
            internalId: "profile_default",
          },
        },
      },
    });
    const profileRegistry = createPageComponentRegistry(
      foundationPageComponentRegistry,
      [profile],
    );
    const installed = {
      ...profile.createDefault("section_profile"),
      props: {
        profile: { name: "Installed name", internalId: "profile_installed" },
      },
    } as const;
    const definition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...homePage(referenceSiteDefinition),
          sections: [...homePage(referenceSiteDefinition).sections, installed],
        },
      ],
    };
    const changed = {
      ...installed,
      props: {
        profile: { name: "Edited name", internalId: "profile_tampered" },
      },
    } as const;

    expect(applyPageComposition(
      definition,
      homePage(definition),
      {
        ...toPageComposition(homePage(definition)),
        components: [...homePage(definition).sections.slice(0, -1), changed],
      },
      profileRegistry,
    )).toMatchObject({
      ok: false,
      errors: {
        "section_profile.props":
          "This component scaffolding is protected by the Site Definition.",
      },
    });
  });

  it("applies insert, edit, reorder, duplicate, and removal through the installed registry", () => {
    const first = registry.createDefault(
      "imageCopyStory",
      "section_story",
      {
        definition: referenceSiteDefinition,
        page: homePage(referenceSiteDefinition),
      },
    );
    if (first.type !== "registered") throw new Error("expected_registered_component");
    const inserted = applyPageComposition(
      referenceSiteDefinition,
      homePage(referenceSiteDefinition),
      {
        ...toPageComposition(homePage(referenceSiteDefinition)),
        components: [first, ...homePage(referenceSiteDefinition).sections],
      },
      registry,
    );
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;

    const duplicate = {
      ...first,
      id: "section_story_copy",
      props: { ...first.props, title: "A copied story" },
    };
    const changed = applyPageComposition(
      inserted.definition,
      homePage(inserted.definition),
      {
        ...toPageComposition(homePage(inserted.definition)),
        components: [
          duplicate,
          ...homePage(inserted.definition).sections.filter(
            ({ id }) => id !== "section_story",
          ),
        ],
      },
      registry,
    );
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(homePage(changed.definition).sections[0]).toMatchObject({
      id: "section_story_copy",
      type: "registered",
      component: "imageCopyStory",
      props: { title: "A copied story" },
    });
    expect(homePage(changed.definition).sections.some(({ id }) => id === "section_story")).toBe(false);
  });
});

describe("the contact form component", () => {
  const registration = foundationPageComponentRegistry.components.contactForm!;

  it("is registered for every installation", () => {
    expect(foundationPageComponentRegistry.allowedComponents).toContain(
      "contactForm",
    );
    expect(registration.label).toBe("Contact form");
  });

  it("scaffolds a block that names the declared form", () => {
    const section = foundationPageComponentRegistry.createDefault(
      "contactForm",
      "section_contact_form",
    );
    expect(section).toEqual({
      id: "section_contact_form",
      type: "registered",
      component: "contactForm",
      props: {
        formId: "contact",
        title: "Send a message",
        body: "Tell us what you need. Leave your email address and we will write back.",
        actionLabel: "Send message",
      },
    });
    expect(registration.validate(section).ok).toBe(true);
  });

  it("lets the owner write the words and keeps the form fixed", () => {
    expect(registration.editableFields).toEqual([
      "title",
      "body",
      "actionLabel",
    ]);
    const section = foundationPageComponentRegistry.createDefault(
      "contactForm",
      "section_contact_form",
    ) as { props: Record<string, unknown> };
    expect(
      mergePageComponentFieldEdit(
        registration.fields.formId!,
        section.props.formId,
        "somebody_elses_form",
      ),
    ).toBe("contact");
  });

  it("refuses a block with a field the component did not register", () => {
    expect(
      registration.validate({
        id: "section_contact_form",
        type: "registered",
        component: "contactForm",
        props: {
          formId: "contact",
          title: "Send a message",
          body: "Say hello.",
          actionLabel: "Send message",
          recipient: "someone@example.com",
        },
      }).ok,
    ).toBe(false);
  });
});

describe("item ids in registered arrays", () => {
  const cards = createRegisteredPageComponent({
    type: "cardList",
    label: "Card list",
    fields: {
      title: { control: "text", label: "Title", defaultValue: "Cards" },
      cards: {
        control: "array",
        label: "Cards",
        fields: {
          title: { control: "text", label: "Title", defaultValue: "A card" },
        },
        defaultValue: [{ title: "First" }, { title: "Second" }],
      },
    },
  });

  it("gives each default item a stable id from the section id", () => {
    const section = cards.createDefault("section_cards") as RegisteredPageSection;

    expect(section.props.cards).toStrictEqual([
      { id: "section_cards_item_1", title: "First" },
      { id: "section_cards_item_2", title: "Second" },
    ]);
    expect(cards.validate(section)).toStrictEqual({ ok: true });
  });

  it("refuses an item with no id or a malformed id", () => {
    const section = cards.createDefault("section_cards") as RegisteredPageSection;

    for (const id of [undefined, "Not an id", 7]) {
      const item = { title: "First", ...(id === undefined ? {} : { id }) };
      expect(
        cards.validate({
          ...section,
          props: { ...section.props, cards: [item] },
        }).ok,
      ).toBe(false);
    }
  });

  it("gives and requires an id on the items of a nested array", () => {
    const rows = createRegisteredPageComponent({
      type: "rowList",
      label: "Row list",
      fields: {
        panel: {
          control: "object",
          label: "Panel",
          fields: {
            links: {
              control: "array",
              label: "Links",
              fields: {
                label: { control: "text", label: "Label", defaultValue: "A" },
              },
              defaultValue: [{ label: "Panel link" }],
            },
          },
          defaultValue: { links: [{ label: "Panel link" }] },
        },
        rows: {
          control: "array",
          label: "Rows",
          fields: {
            cells: {
              control: "array",
              label: "Cells",
              fields: {
                label: { control: "text", label: "Label", defaultValue: "A" },
              },
              defaultValue: [{ label: "Cell" }],
            },
          },
          defaultValue: [{ cells: [{ label: "Cell" }] }],
        },
      },
    });
    const section = rows.createDefault("section_rows") as RegisteredPageSection;
    const props = section.props as Record<string, any>;

    expect(props.panel.links[0].id).toBe("section_rows_item_1");
    expect(props.rows[0].id).toBe("section_rows_item_2");
    expect(props.rows[0].cells[0].id).toBe("section_rows_item_3");
    expect(rows.validate(section)).toStrictEqual({ ok: true });

    const withoutCellId = structuredClone(section);
    delete (withoutCellId.props as Record<string, any>).rows[0].cells[0].id;
    expect(rows.validate(withoutCellId).ok).toBe(false);
  });

  it("keeps a submitted item id through an editor merge", () => {
    const field = cards.fields.cards;

    expect(
      mergePageComponentFieldEdit(
        field,
        [{ id: "section_cards_item_1", title: "First" }],
        [{ id: "section_cards_item_2", title: "Moved" }, { title: "New" }],
      ),
    ).toStrictEqual([
      { id: "section_cards_item_2", title: "Moved" },
      { title: "New" },
    ]);
  });
});

describe("the Recent posts component (#272)", () => {
  const withDefaultLanguage = (tag: string) => ({
    definition: {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { ...referenceSiteDefinition.site.languages, default: tag, available: [tag] },
      },
    },
    page: homePage(referenceSiteDefinition),
  });

  it("is a foundation component with a heading, a number of posts and a link text", () => {
    const registration = foundationPageComponentRegistry.components.recentPosts;
    expect(registration?.label, "the Recent posts registration").toBe("Recent posts");
    expect(registration!.editableFields).toEqual(["heading", "count", "linkLabel"]);
    expect(registration!.fields.heading?.label).toBe("Heading");
    expect(registration!.fields.count?.label).toBe("Number of posts");
    expect(registration!.fields.linkLabel?.label).toBe("Link text");
  });

  const isRegistered = () =>
    expect(foundationPageComponentRegistry.allowedComponents, "the Recent posts section is registered").toContain(
      "recentPosts",
    );

  it("starts with three posts and takes a number from 1 to 6 only", () => {
    isRegistered();
    const section = foundationPageComponentRegistry.createDefault(
      "recentPosts",
      "section_recent_posts",
    ) as RegisteredPageSection;
    expect(section.props.count, "the default number of posts").toBe("3");
    const registration = foundationPageComponentRegistry.components.recentPosts!;
    for (const count of ["1", "6"]) {
      expect(registration.validate({ ...section, props: { ...section.props, count } }).ok, count).toBe(true);
    }
    for (const count of ["0", "7", 3]) {
      expect(registration.validate({ ...section, props: { ...section.props, count } }).ok, String(count)).toBe(false);
    }
  });

  it("starts with the words of the site's default language", () => {
    isRegistered();
    const words = (context?: ReturnType<typeof withDefaultLanguage>) => {
      const section = foundationPageComponentRegistry.createDefault(
        "recentPosts",
        "section_recent_posts",
        context,
      ) as RegisteredPageSection;
      return [section.props.heading, section.props.linkLabel];
    };
    expect(words(withDefaultLanguage("fr")), "a French site").toEqual(["Derniers articles", "Tous les articles"]);
    expect(words(withDefaultLanguage("fr-CA")), "a regional French site").toEqual([
      "Derniers articles",
      "Tous les articles",
    ]);
    expect(words(withDefaultLanguage("en")), "an English site").toEqual(["Latest posts", "All posts"]);
    expect(words(withDefaultLanguage("de")), "another language").toEqual(["Latest posts", "All posts"]);
    expect(words(), "no site context").toEqual(["Latest posts", "All posts"]);
  });

  it("is added to an installation's registry that does not register it", () => {
    const installed = createPageComponentRegistryFromRegistrations([story]);
    expect(installed.allowedComponents, "the installation's components").toEqual([
      "imageCopyStory",
      "recentPosts",
    ]);
    expect(installed.components.recentPosts).toBe(
      foundationPageComponentRegistry.components.recentPosts,
    );
  });

  it("keeps the installation's own registration of it", () => {
    isRegistered();
    const own = { ...foundationPageComponentRegistry.components.recentPosts!, label: "Our posts" };
    const installed = createPageComponentRegistryFromRegistrations([own, story]);
    expect(installed.allowedComponents, "the installation's components").toEqual([
      "recentPosts",
      "imageCopyStory",
    ]);
    expect(installed.components.recentPosts?.label).toBe("Our posts");
  });

  it("adds no other foundation component to an installation's registry (guard)", () => {
    const installed = createPageComponentRegistryFromRegistrations([story]);
    for (const type of ["hero", "services", "proof", "callToAction", "contactForm"]) {
      expect(installed.allowedComponents, type).not.toContain(type);
    }
  });
});
