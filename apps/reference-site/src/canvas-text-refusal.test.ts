import { describe, expect, it } from "vitest";

import type { PageSection } from "@humber-foundry/site-definition";

import { installedPageComponentRegistry } from "../foundry/page-components";
import { canvasTextRefusal } from "./canvas-text-refusal";

/**
 * Why a canvas text is refused (#488). The canvas checks the whole section
 * with its registration's `validate`. Every text edited in place is a
 * `text` or `textarea` field, so the only refusal is a text that is empty
 * or holds only white space. `canvasTextRefusal` gives the sentence for the
 * edited text from that check.
 */

const registry = installedPageComponentRegistry;
const blank = "Enter at least one visible character.";

/** A default section of one kind, with one text changed. */
function sectionWith(
  type: string,
  id: string,
  change: (section: Record<string, unknown>) => void,
): PageSection {
  const section = structuredClone(registry.createDefault(type, id)) as unknown as Record<string, unknown>;
  change(section);
  return section as unknown as PageSection;
}

/** A registered section's props, for a change. */
function props(section: Record<string, unknown>): Record<string, unknown> {
  return section.props as Record<string, unknown>;
}

describe("canvasTextRefusal (#488)", () => {
  it.each([
    {
      name: "an empty hero title (typed section)",
      section: () => sectionWith("hero", "section_hero", (s) => { s.title = ""; }),
      key: "section_hero.title",
      expected: blank,
    },
    {
      name: "a hero summary of only spaces and a line break (typed section, more lines)",
      section: () => sectionWith("hero", "section_hero", (s) => { s.summary = "  \n "; }),
      key: "section_hero.summary",
      expected: blank,
    },
    {
      name: "an empty proof attribution (typed section)",
      section: () => sectionWith("proof", "section_proof", (s) => { s.attribution = ""; }),
      key: "section_proof.attribution",
      expected: blank,
    },
    {
      name: "an empty call-to-action title",
      section: () => sectionWith("callToAction", "section_contact", (s) => { s.title = ""; }),
      key: "section_contact.title",
      expected: blank,
    },
    {
      name: "an empty registered section title",
      section: () => sectionWith("attentionStory", "section_story", (s) => { props(s).title = ""; }),
      key: "section_story.props.title",
      expected: blank,
    },
    {
      name: "a registered list item's text of only spaces",
      section: () =>
        sectionWith("attentionStory", "section_story", (s) => {
          const notes = props(s).notes as Array<Record<string, unknown>>;
          notes[0]!.body = "   ";
        }),
      key: "section_story.props.notes.0.body",
      expected: blank,
    },
    {
      name: "a hero title with visible text",
      section: () => sectionWith("hero", "section_hero", (s) => { s.title = "A new title"; }),
      key: "section_hero.title",
      expected: null,
    },
    {
      name: "a text of punctuation only, stored as typed",
      section: () => sectionWith("hero", "section_hero", (s) => { s.eyebrow = ","; }),
      key: "section_hero.eyebrow",
      expected: null,
    },
    {
      name: "a valid edited text in a section that another field makes invalid",
      section: () =>
        sectionWith("hero", "section_hero", (s) => {
          s.title = "A new title";
          s.eyebrow = "";
        }),
      key: "section_hero.title",
      expected: "This text cannot be stored here.",
    },
  ])("gives the sentence for $name", ({ section, key, expected }) => {
    expect(canvasTextRefusal(registry.validate(section()), key)).toBe(expected);
  });
});

describe("canvasTextRefusal with the side panel's fallback reason (#506)", () => {
  it("gives the fallback for a valid text in a section that another field makes invalid", () => {
    const section = sectionWith("proof", "section_proof", (s) => {
      s.attribution = "A source";
      s.quote = "";
    });
    expect(
      canvasTextRefusal(
        registry.validate(section),
        "section_proof.attribution",
        "This text cannot be stored in this field.",
      ),
    ).toBe("This text cannot be stored in this field.");
  });

  it("gives the reason of the edited text, not the fallback, when that text is refused", () => {
    const section = sectionWith("proof", "section_proof", (s) => { s.attribution = " "; });
    expect(
      canvasTextRefusal(
        registry.validate(section),
        "section_proof.attribution",
        "This text cannot be stored in this field.",
      ),
    ).toBe(blank);
  });
});
