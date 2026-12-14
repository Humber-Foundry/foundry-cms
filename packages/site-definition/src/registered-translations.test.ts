import { describe, expect, it } from "vitest";

import {
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  languageView,
  listTranslatableSiteFields,
  referenceSiteDefinition,
  type RegisteredPageSection,
  type SiteDefinition,
} from "./index";

/**
 * The text of an installation-registered section in the language view, when
 * the caller gives the component registry (ADR-0059 section 3, ADR-0061).
 */
const cardGridComponent = createRegisteredPageComponent({
  type: "cardGrid",
  label: "Card grid",
  fields: {
    title: { control: "text", label: "Title", defaultValue: "Our work" },
    summary: { control: "textarea", label: "Summary", defaultValue: "What we do." },
    tone: {
      control: "select",
      label: "Tone",
      defaultValue: "calm",
      options: [{ label: "Calm", value: "calm" }],
    },
  },
});

const registry = createPageComponentRegistry(foundationPageComponentRegistry, [
  cardGridComponent,
]);

const homeId = homePage(referenceSiteDefinition).id;

/** A two-language site whose home page has a card grid with French text in its title. */
function siteWithTranslatedTitle(): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  return {
    ...referenceSiteDefinition,
    site: {
      ...referenceSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
    },
    pages: [
      {
        ...home,
        sections: [...home.sections, cardGridComponent.createDefault("section_cards")],
        translations: {
          fr: { "section_cards.props.title": { value: "Notre travail", basis: "Our work" } },
        },
      },
    ],
  };
}

function cardGrid(definition: SiteDefinition): RegisteredPageSection {
  return homePage(definition).sections.find(
    (section): section is RegisteredPageSection => section.id === "section_cards",
  )!;
}

describe("registered text in the language view", () => {
  it("lists the text props of a registered section as translatable fields with the registry", () => {
    const paths = listTranslatableSiteFields(siteWithTranslatedTitle(), registry)
      .map(({ path }) => path)
      .filter((path) => path.startsWith("section_cards."));
    expect(paths).toEqual(["section_cards.props.title", "section_cards.props.summary"]);
    expect(
      listTranslatableSiteFields(siteWithTranslatedTitle()).some(({ path }) =>
        path.startsWith("section_cards."),
      ),
    ).toBe(false);
  });

  it("puts a registered translation into the props", () => {
    const view = languageView(siteWithTranslatedTitle(), "fr", registry);
    expect(cardGrid(view.definition).props.title).toBe("Notre travail");
    expect(cardGrid(view.definition).props.summary).toBe("What we do.");
  });

  it("lists untranslated registered text as default-language text", () => {
    const view = languageView(siteWithTranslatedTitle(), "fr", registry);
    expect(view.defaultTextPaths.has("section_cards.props.summary")).toBe(true);
    expect(view.defaultTextPaths.has("section_cards.props.title")).toBe(false);
  });

  it("keeps registered text as stored without the registry", () => {
    const view = languageView(siteWithTranslatedTitle(), "fr");
    expect(cardGrid(view.definition).props.title).toBe("Our work");
    expect(view.defaultTextPaths.has("section_cards.props.summary")).toBe(false);
    expect(homePage(view.definition).id).toBe(homeId);
  });
});
