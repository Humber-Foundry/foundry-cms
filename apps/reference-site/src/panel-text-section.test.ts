import { describe, expect, it } from "vitest";

import { homePage, type PageSection, type SiteDefinition } from "@humber-foundry/site-definition";

import {
  asRegisteredPageSection,
  attentionStoryComponent,
  connectorCardsComponent,
  createPuckField,
  installedPageComponentRegistry,
} from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { definitionToPuckData, puckDataToDefinition } from "./page-composition-puck";
import { sectionAsSaveBuildsIt } from "./panel-text-section";

/**
 * The side-panel check builds the section the way the save builds it
 * (#506). A new list item in Puck's data has no id, and the check stops at
 * an item with no id, so it would never check the item's texts.
 */

const cards = installedPageComponentRegistry.components.connectorCards!;

/** A connector cards section as Puck holds it, with one new card at the end. */
function withNewCard(newCard: Record<string, unknown>): PageSection {
  return {
    id: "section_cards",
    type: "registered",
    component: "connectorCards",
    props: {
      eyebrow: "Connectors",
      title: "Bring the right people into the room",
      introduction: "Good work grows through generous relationships.",
      cards: [
        { id: "card_first", title: "Ideas to people", body: "Find the collaborators." },
        newCard,
      ],
    },
  } as unknown as PageSection;
}

describe("sectionAsSaveBuildsIt (#506)", () => {
  it("gives a new list item an id, so the check finds no fault in a complete item", () => {
    const built = sectionAsSaveBuildsIt(
      cards,
      withNewCard({ title: "A thoughtful connection", body: "Name who should meet." }),
    );
    const items = (built as unknown as { props: { cards: Array<Record<string, unknown>> } }).props
      .cards;
    expect(items[0]!.id).toBe("card_first");
    expect(typeof items[1]!.id).toBe("string");
    expect(items[1]!.id).not.toBe("card_first");
    expect(installedPageComponentRegistry.validate(built)).toEqual({ ok: true });
  });

  it("lets the check reach the texts of a new list item", () => {
    const built = sectionAsSaveBuildsIt(cards, withNewCard({ title: "", body: "Name who should meet." }));
    const result = installedPageComponentRegistry.validate(built);
    expect(result.ok).toBe(false);
    expect(result.ok ? {} : result.errors).toEqual({
      "section_cards.props.cards.1.title": "Enter at least one visible character.",
    });
  });

  it("keeps only the fields a list item declares", () => {
    const built = sectionAsSaveBuildsIt(
      cards,
      withNewCard({ title: "A title", body: "A body", stray: "not a field" }),
    );
    const items = (built as unknown as { props: { cards: Array<Record<string, unknown>> } }).props
      .cards;
    expect(Object.keys(items[1]!).sort()).toEqual(["body", "id", "title"]);
  });

  it("does not change the section it is given", () => {
    const section = withNewCard({ title: "A title", body: "A body" });
    const copy = structuredClone(section);
    sectionAsSaveBuildsIt(cards, section);
    expect(section).toEqual(copy);
  });
});

/** The installed site with `section` at the end of the home page. */
function withSection(section: PageSection): SiteDefinition {
  const home = homePage(installedSiteDefinition);
  return {
    ...installedSiteDefinition,
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [...candidate.sections, section] }
        : candidate,
    ),
  };
}

describe("sectionAsSaveBuildsIt and the save's build (#506)", () => {
  it.each([
    { name: "connector cards", section: connectorCardsComponent.createDefault("section_cards"), list: "cards" },
    { name: "attention story notes", section: attentionStoryComponent.createDefault("section_story"), list: "notes" },
  ])("give the same section for $name with a new item from Add item", ({ section, list }) => {
    const site = withSection(section);
    const page = homePage(site);
    const data = definitionToPuckData(page, installedPageComponentRegistry);
    const item = data.content.find(({ props }) => props.id === section.id);
    if (item === undefined) throw new Error(`no ${section.id} in the Puck data`);
    const registration = installedPageComponentRegistry.components[item.type]!;
    // The item Puck's "Add item" makes, with one of its texts changed.
    const addItem = (createPuckField(registration.fields[list]!) as {
      defaultItemProps: (index: number) => Record<string, unknown>;
    }).defaultItemProps;
    const items = item.props[list] as ReadonlyArray<Record<string, unknown>>;
    const newItem = addItem(items.length);
    const firstText = Object.keys(newItem).find((key) => typeof newItem[key] === "string")!;
    item.props = {
      ...item.props,
      [list]: [...items, { ...newItem, [firstText]: "A text the Owner typed" }],
    };

    const saved = puckDataToDefinition(site, page, data, installedPageComponentRegistry);
    if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
    const savedSection = homePage(saved.definition).sections.find(({ id }) => id === section.id);
    const checked = sectionAsSaveBuildsIt(
      registration,
      asRegisteredPageSection(item.type, item.props, page.id),
    );
    expect(checked).toEqual(savedSection);
    expect(installedPageComponentRegistry.validate(checked)).toEqual({ ok: true });
  });
});
