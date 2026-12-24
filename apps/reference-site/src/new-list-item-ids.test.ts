import { describe, expect, it } from "vitest";

import {
  assignRegisteredItemIds,
  projectedItemIdPattern,
  type PageComponentRegistration,
} from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import {
  newListItemId,
  randomItemIdPart,
  registeredFieldOf,
  withNewListItemIds,
} from "./new-list-item-ids";

/**
 * A list item that the Owner makes in the side panel gets its own id once
 * (#506). The id is `<sectionId>_item_r` and a random part, and it is never
 * one of the numbered ids the save gives.
 */

type Field = PageComponentRegistration["fields"][string];

const sectionId = "section_cards";
const cardsField = installedPageComponentRegistry.components.connectorCards!.fields.cards!;

/** A random part that gives the parts in `parts`, one per call. */
function partsInOrder(...parts: string[]): () => string {
  let index = 0;
  return () => parts[index++] ?? "ffffffffffffffff";
}

/** A list field whose items hold a list of cells, as a test shape. */
const rowsField = {
  control: "array",
  label: "Rows",
  defaultValue: [],
  fields: {
    title: { control: "text", label: "Title", defaultValue: "Row" },
    cells: {
      control: "array",
      label: "Cells",
      defaultValue: [],
      fields: { text: { control: "text", label: "Text", defaultValue: "Cell" } },
    },
  },
} as unknown as Field;

describe("the id of a new list item (#506)", () => {
  it("makes a random part of 16 lowercase hex characters, new each time", () => {
    const first = randomItemIdPart();
    expect(first).toMatch(/^[0-9a-f]{16}$/u);
    expect(randomItemIdPart()).not.toBe(first);
  });

  it("names the section, and has the shape of an item id", () => {
    const id = newListItemId(sectionId, new Set(), () => "0123456789abcdef");
    expect(id).toBe("section_cards_item_r0123456789abcdef");
    expect(projectedItemIdPattern.test(id)).toBe(true);
  });

  it("never gives an id that is taken", () => {
    const taken = new Set(["section_cards_item_r0000000000000001"]);
    const id = newListItemId(sectionId, taken, partsInOrder("0000000000000001", "0000000000000002"));
    expect(id).toBe("section_cards_item_r0000000000000002");
  });

  it("gives the same list back when every item has its own valid id", () => {
    const cards = [
      { id: "section_cards_item_1", title: "One", body: "First" },
      { id: "section_cards_item_r0123456789abcdef", title: "Two", body: "Second" },
    ];
    expect(withNewListItemIds(sectionId, cardsField, cards)).toBe(cards);
  });

  it("gives a new item a new id, not the next free number, and keeps the other items", () => {
    const first = { id: "section_cards_item_1", title: "One", body: "First" };
    const cards = [first, { title: "New", body: "Card" }];
    const next = withNewListItemIds(sectionId, cardsField, cards, () => "00000000000000aa") as Array<
      Record<string, unknown>
    >;
    expect(next[0]).toBe(first);
    expect(next[1]).toEqual({ id: "section_cards_item_r00000000000000aa", title: "New", body: "Card" });
    expect(next[1]!.id).not.toBe("section_cards_item_2");
    expect(cards[1]).toEqual({ title: "New", body: "Card" });
  });

  it("gives the later of two items with one id a new id, as after Duplicate", () => {
    const cards = [
      { id: "section_cards_item_1", title: "One", body: "First" },
      { id: "section_cards_item_1", title: "One", body: "First" },
    ];
    const next = withNewListItemIds(sectionId, cardsField, cards, () => "00000000000000bb") as Array<
      Record<string, unknown>
    >;
    expect(next.map(({ id }) => id)).toEqual(["section_cards_item_1", "section_cards_item_r00000000000000bb"]);
  });

  it("gives an item with an id of the wrong shape a new id", () => {
    const next = withNewListItemIds(
      sectionId,
      cardsField,
      [{ id: "Card-1", title: "One", body: "First" }],
      () => "00000000000000cc",
    ) as Array<Record<string, unknown>>;
    expect(next[0]!.id).toBe("section_cards_item_r00000000000000cc");
  });

  it("does not change a list that declares its own id", () => {
    const field = {
      ...cardsField,
      fields: { ...(cardsField as { fields: object }).fields, id: { control: "text", label: "Id", defaultValue: "" } },
    } as unknown as Field;
    const items = [{ title: "No id" }];
    expect(withNewListItemIds(sectionId, field, items)).toBe(items);
  });

  it("gives the items of a list inside a duplicated item new ids too", () => {
    const row = {
      id: "section_rows_item_1",
      title: "Row",
      cells: [{ id: "section_rows_item_2", text: "Cell" }],
    };
    const next = withNewListItemIds(
      "section_rows",
      rowsField,
      [row, structuredClone(row)],
      partsInOrder("00000000000000d1", "00000000000000d2"),
    ) as Array<{ id: string; cells: Array<{ id: string }> }>;
    expect(next[0]).toBe(row);
    expect(next[1]!.id).toBe("section_rows_item_r00000000000000d1");
    expect(next[1]!.cells[0]!.id).toBe("section_rows_item_r00000000000000d2");
  });

  it("keeps its ids through the save's id step", () => {
    const cards = withNewListItemIds(
      sectionId,
      cardsField,
      [{ id: "section_cards_item_1", title: "One", body: "First" }, { title: "New", body: "Card" }],
      () => "00000000000000ee",
    );
    const section = {
      id: sectionId,
      type: "registered",
      component: "connectorCards",
      props: { cards: structuredClone(cards) as Array<{ id: string }> },
    };
    assignRegisteredItemIds(section);
    expect(section.props.cards.map(({ id }) => id)).toEqual([
      "section_cards_item_1",
      "section_cards_item_r00000000000000ee",
    ]);
  });

  it("finds the registered field that Puck's field name names", () => {
    const fields = { rows: rowsField } as unknown as PageComponentRegistration["fields"];
    expect(registeredFieldOf(fields, "rows")).toBe(rowsField);
    expect(registeredFieldOf(fields, "rows[2].cells")).toBe(
      (rowsField as unknown as { fields: { cells: Field } }).fields.cells,
    );
    expect(registeredFieldOf(fields, "columns")).toBeUndefined();
  });
});
