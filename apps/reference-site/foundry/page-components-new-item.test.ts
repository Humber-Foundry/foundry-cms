import { describe, expect, it } from "vitest";

import type { PageComponentField } from "@humber-foundry/site-definition";

import { createPuckField, installedPageComponentRegistry } from "./page-components";

/**
 * A new list item starts with example text, as a new section does (#506).
 * Puck's "Add item" button reads `defaultItemProps`. An item with an empty
 * field would fail the section's check, and then every change on the page
 * would fail with it.
 */

type PuckArrayField = Readonly<{ defaultItemProps?: (index: number) => Record<string, unknown> }>;

function newItem(field: PageComponentField): Record<string, unknown> {
  const puckField = createPuckField(field) as PuckArrayField;
  expect(typeof puckField.defaultItemProps).toBe("function");
  return puckField.defaultItemProps!(0);
}

/** A list whose items hold a text, a long text, a choice and a link object. */
const linkList: PageComponentField = {
  control: "array",
  label: "Links",
  fields: {
    title: { control: "text", label: "Title", defaultValue: "A link" },
    body: { control: "textarea", label: "Body", defaultValue: "Why to follow it." },
    tone: {
      control: "select",
      label: "Tone",
      defaultValue: "green",
      options: [
        { label: "Green", value: "green" },
        { label: "Yellow", value: "yellow" },
      ],
    },
    link: {
      control: "object",
      label: "Link",
      defaultValue: { label: "Old label", href: "mailto:old@example.com" },
      fields: {
        label: { control: "text", label: "Label", defaultValue: "Read more" },
        href: { control: "url", label: "Address", defaultValue: "mailto:hello@example.com" },
      },
    },
  },
  defaultValue: [],
};

describe("a new list item in the side panel (#506)", () => {
  it("starts with the default text of each field, also inside an object", () => {
    expect(newItem(linkList)).toEqual({
      title: "A link",
      body: "Why to follow it.",
      tone: "green",
      link: { label: "Read more", href: "mailto:hello@example.com" },
    });
  });

  it("gives each new item its own objects", () => {
    const puckField = createPuckField(linkList) as PuckArrayField;
    const first = puckField.defaultItemProps!(0);
    const second = puckField.defaultItemProps!(1);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(second.link).not.toBe(first.link);
  });

  it("gives no id: the save gives the item its id", () => {
    expect(Object.hasOwn(newItem(linkList), "id")).toBe(false);
  });

  it.each([
    { component: "connectorCards", list: "cards" },
    { component: "attentionStory", list: "notes" },
  ])("starts a new item of the installed $component $list with every field the item declares", ({ component, list }) => {
    const field = installedPageComponentRegistry.components[component]!.fields[list]!;
    if (field.control !== "array") throw new Error(`${list} is not a list`);
    expect(Object.keys(newItem(field)).sort()).toEqual(Object.keys(field.fields).sort());
  });
});
