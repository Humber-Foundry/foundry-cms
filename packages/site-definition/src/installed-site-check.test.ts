import { describe, expect, it } from "vitest";

import {
  createPageComponentRegistry,
  createReferenceSiteDefinition,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  installedSiteDefinitionError,
  referenceSiteDefinition,
  type PageSection,
  type RegisteredPageSection,
  type SiteDefinition,
} from "./index";

/**
 * The build message when a developer's change to a component makes the
 * installed site definition fail the component check (#546). The message
 * names the section, its component, its page by address and id, and the
 * fields that fail. It never names a page by its title.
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

const cardListComponent = createRegisteredPageComponent({
  type: "cardList",
  label: "Card list",
  fields: {
    cards: {
      control: "array",
      label: "Cards",
      fields: { title: { control: "text", label: "Title", defaultValue: "A card" } },
      defaultValue: [{ title: "A card" }],
    },
  },
});

const registry = createPageComponentRegistry(foundationPageComponentRegistry, [
  cardGridComponent,
  cardListComponent,
]);

const homeId = homePage(referenceSiteDefinition).id;
const fix = "Fix the installed site definition before you deploy.";

/** The reference site with card grids on its home page, each changed by `props`. */
function siteWithCards(
  ...cards: ReadonlyArray<(props: Record<string, unknown>) => Record<string, unknown>>
): SiteDefinition {
  const home = homePage(referenceSiteDefinition);
  const sections = cards.map((change, index) => {
    const section = cardGridComponent.createDefault(
      `section_cards_${index + 1}`,
    ) as RegisteredPageSection;
    return { ...section, props: change({ ...section.props }) } as PageSection;
  });
  return {
    ...referenceSiteDefinition,
    pages: [{ ...home, sections: [...home.sections, ...sections] }],
  };
}

function withoutKey(key: string) {
  return (props: Record<string, unknown>) => {
    const { [key]: _removed, ...rest } = props;
    return rest;
  };
}

function loadError(definition: SiteDefinition): string {
  try {
    createReferenceSiteDefinition(JSON.parse(JSON.stringify(definition)), registry);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the load did not stop");
}

describe("the build message for a component change (#546)", () => {
  it("names a field the component no longer registers", () => {
    expect(loadError(siteWithCards((props) => ({ ...props, note: "Old text" })))).toBe(
      `installed_site_definition_invalid: Section "section_cards_1" (component cardGrid) on page / (${homeId}) fails its check. Fields that are not registered: note. ${fix}`,
    );
  });

  it("names a registered field the section does not hold", () => {
    expect(loadError(siteWithCards(withoutKey("summary")))).toBe(
      `installed_site_definition_invalid: Section "section_cards_1" (component cardGrid) on page / (${homeId}) fails its check. Registered fields that are missing: summary. ${fix}`,
    );
  });

  it("names a value that a stricter rule refuses, with the check's own sentence", () => {
    expect(loadError(siteWithCards((props) => ({ ...props, tone: "bright" })))).toBe(
      `installed_site_definition_invalid: Section "section_cards_1" (component cardGrid) on page / (${homeId}) fails its check. props.tone: Choose a value registered for this component. ${fix}`,
    );
  });

  it("names the first failing section and counts the others", () => {
    const note = (props: Record<string, unknown>) => ({ ...props, note: "Old text" });
    expect(loadError(siteWithCards(note, (props) => props, note, note))).toBe(
      `installed_site_definition_invalid: Section "section_cards_1" (component cardGrid) on page / (${homeId}), and 2 more sections, fail their check. Fields that are not registered: note. ${fix}`,
    );
  });

  it("names a translation stored at a field the component no longer has", () => {
    const site = siteWithCards((props) => props);
    const home = homePage(site);
    const translated: SiteDefinition = {
      ...site,
      site: {
        ...site.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "prefixed" },
      },
      pages: [
        {
          ...home,
          translations: {
            fr: { "section_cards_1.props.note": { value: "Ancien texte" } },
          },
        },
      ],
    };
    expect(loadError(translated)).toBe(
      `installed_site_definition_invalid: The fr translation at section_cards_1.props.note is not at a registered text field of section "section_cards_1" (component cardGrid) on page /en/ (${homeId}). ${fix}`,
    );
  });

  it("never names a page by its title", () => {
    const message = loadError(siteWithCards((props) => ({ ...props, note: "Old text" })));
    expect(message).not.toContain(homePage(referenceSiteDefinition).title);
  });

  it("loads a site that passes the check, with or without the registry", () => {
    const site = siteWithCards((props) => props);
    expect(createReferenceSiteDefinition(JSON.parse(JSON.stringify(site)), registry)).toEqual(
      createReferenceSiteDefinition(JSON.parse(JSON.stringify(site))),
    );
  });

  it("does not check components when no registry is given, as before", () => {
    const site = siteWithCards((props) => ({ ...props, note: "Old text" }));
    expect(() => createReferenceSiteDefinition(JSON.parse(JSON.stringify(site)))).not.toThrow();
  });

  it("gives the bare code, as before, when no registry is given", () => {
    expect(
      installedSiteDefinitionError(siteWithCards((props) => ({ ...props, note: "Old text" })))
        .message,
    ).toBe("installed_site_definition_invalid");
  });
  it("names a field that a list item holds and the list does not register", () => {
    const home = homePage(referenceSiteDefinition);
    const list = cardListComponent.createDefault("section_list") as RegisteredPageSection;
    const [card] = list.props.cards as ReadonlyArray<Record<string, unknown>>;
    const site: SiteDefinition = {
      ...referenceSiteDefinition,
      pages: [
        {
          ...home,
          sections: [
            ...home.sections,
            { ...list, props: { cards: [{ ...card, note: "Old text" }] } } as PageSection,
          ],
        },
      ],
    };
    expect(loadError(site)).toBe(
      `installed_site_definition_invalid: Section "section_list" (component cardList) on page / (${homeId}) fails its check. props.cards.0: Fields that are not registered: note. ${fix}`,
    );
  });

  it("names a section hidden in a language that fails its check with that language's translation", () => {
    const site = siteWithCards((props) => props);
    const home = homePage(site);
    const hidden: SiteDefinition = {
      ...site,
      site: {
        ...site.site,
        languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
      },
      pages: [
        {
          ...home,
          sections: home.sections.map((section) =>
            section.id === "section_cards_1" ? { ...section, hiddenIn: ["fr"] } : section,
          ),
          translations: { fr: { "section_cards_1.props.title": { value: "" } } },
        },
      ],
    };
    expect(loadError(hidden)).toBe(
      `installed_site_definition_invalid: With its fr translation, Section "section_cards_1" (component cardGrid) on page / (${homeId}) fails its check. props.title: Enter at least one visible character. ${fix}`,
    );
  });

  it("names a page by its address with the language on a site with language addresses", () => {
    const home = homePage(referenceSiteDefinition);
    const card = cardGridComponent.createDefault("section_cards_about") as RegisteredPageSection;
    const about = {
      ...home,
      id: "page_about",
      slug: "about",
      // The home page's photos name the home page, so the copy holds none.
      media: undefined,
      sections: [{ ...card, props: { ...card.props, note: "Old text" } } as PageSection],
    };
    const site: SiteDefinition = {
      ...referenceSiteDefinition,
      site: {
        ...referenceSiteDefinition.site,
        languages: { default: "en", available: ["en"], addressMode: "prefixed" },
      },
      pages: [home, about],
    };
    expect(loadError(site)).toBe(
      `installed_site_definition_invalid: Section "section_cards_about" (component cardGrid) on page /en/about (page_about) fails its check. Fields that are not registered: note. ${fix}`,
    );
  });
});
