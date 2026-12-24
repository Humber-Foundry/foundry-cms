import { describe, expect, it } from "vitest";

import type { PageSection } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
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
