import { describe, expect, it } from "vitest";

import * as siteDefinition from "./index";
import {
  contentMergeConflicts,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  mergeContent,
  mergeContentStep,
  referenceSiteDefinition,
  updateEditableSiteField,
  withSiteHiddenLanguages,
  type ContentMergeDrafts,
  type SiteDefinition,
} from "./index";

/**
 * The content merge walk takes plain drafts and a registry (ADR-0076). The
 * editor's own tests and the old/new comparison in the reference site
 * cover the merge rules. These tests show that the walk runs in the
 * package, with the foundation registry, and with no editor state.
 */

const registry = foundationPageComponentRegistry;
const title = "section_hero.title";
const eyebrow = "section_hero.eyebrow";

function withText(
  definition: SiteDefinition,
  path: string,
  value: string,
): SiteDefinition {
  const next = updateEditableSiteField(definition, { path, value }, registry);
  expect(next, `${path} takes "${value}"`).not.toBeNull();
  return next!;
}

function text(definition: SiteDefinition, path: string): string | undefined {
  return listEditableSiteFields(definition, registry).find(
    (field) => field.path === path,
  )?.value;
}

function drafts(
  working: SiteDefinition,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ContentMergeDrafts {
  return {
    base: referenceSiteDefinition,
    ...(sent === undefined ? {} : { sent }),
    working,
    incoming,
    registry,
  };
}

describe("the content merge walk", () => {
  it("keeps the Owner's text and the other tab's text when they changed different fields", () => {
    const merged = mergeContent(
      drafts(
        withText(referenceSiteDefinition, title, "Owner title"),
        withText(referenceSiteDefinition, eyebrow, "Other eyebrow"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(merged.leftOut).toEqual([]);
    expect(text(merged.definition, title)).toBe("Owner title");
    expect(text(merged.definition, eyebrow)).toBe("Other eyebrow");
  });

  it("names a field both tabs changed in different ways as a conflict", () => {
    const conflicts = contentMergeConflicts(
      drafts(
        withText(referenceSiteDefinition, title, "Owner title"),
        withText(referenceSiteDefinition, title, "Other title"),
      ),
    );

    expect(conflicts).toEqual({
      pages: [],
      fields: [title],
      translations: [],
      hasConflict: true,
    });
  });

  it("does not count the sent draft's value as a change made elsewhere", () => {
    const sent = withText(referenceSiteDefinition, title, "Sent title");
    const working = withText(sent, title, "Typed during the save");

    expect(contentMergeConflicts(drafts(working, sent, sent)).hasConflict).toBe(
      false,
    );
  });

  it("drops an Undo step that conflicts, and merges one that does not", () => {
    const incoming = withText(referenceSiteDefinition, title, "Other title");

    expect(
      mergeContentStep(
        drafts(withText(referenceSiteDefinition, title, "Old step"), incoming),
      ),
    ).toBeNull();
    const step = mergeContentStep(
      drafts(withText(referenceSiteDefinition, eyebrow, "Old step"), incoming),
    );
    expect(step).not.toBeNull();
    expect(text(step!, eyebrow)).toBe("Old step");
    expect(text(step!, title)).toBe("Other title");
  });

  it("keeps only the site's languages in a section's hidden languages", () => {
    const section = { id: "section_hero", type: "hero" };
    // Another tab took Spanish off the site (#376). A value that is not a
    // language tag is not kept either.
    expect(
      withSiteHiddenLanguages({ ...section, hiddenIn: ["fr", "es", 7] }, ["en", "fr"]),
    ).toEqual({ ...section, hiddenIn: ["fr"] });
    expect(withSiteHiddenLanguages({ ...section, hiddenIn: ["es"] }, ["en", "fr"])).toEqual(
      section,
    );
    expect(withSiteHiddenLanguages({ ...section, hiddenIn: [] }, ["en", "fr"])).toEqual(section);
    const shown = { ...section };
    expect(withSiteHiddenLanguages(shown, ["en"])).toBe(shown);
  });

  it("does not make the package's canonical JSON text public", () => {
    expect("canonicalJson" in siteDefinition).toBe(false);
  });
});

/**
 * The values of a registered section that are not text (#547): a photo, a
 * url, a choice, a link, a prop the Owner cannot change, a list whose items
 * hold a text, a choice and a photo, and a list whose items hold only a
 * photo. Each value is one part, and a list is an item set and an order by
 * item id.
 */
const story = createRegisteredPageComponent({
  type: "mergeStory",
  label: "Story",
  fields: {
    title: { control: "text", label: "Title", defaultValue: "A story" },
    photo: { control: "image", label: "Photo", defaultValue: "/foundry-workshop.svg" },
    link: { control: "url", label: "Link", defaultValue: "https://example.com/a" },
    target: { control: "siteHref", label: "Button link", defaultValue: "#top" },
    paper: {
      control: "select",
      label: "Paper",
      defaultValue: "green",
      options: [
        { label: "Green paper", value: "green" },
        { label: "Yellow paper", value: "yellow" },
      ],
    },
    locked: {
      control: "url",
      label: "Locked link",
      defaultValue: "https://example.com/locked",
      editable: false,
    },
    notes: {
      control: "array",
      label: "Notes",
      fields: {
        body: { control: "text", label: "Note", defaultValue: "A note" },
        tone: {
          control: "select",
          label: "Tone",
          defaultValue: "green",
          options: [
            { label: "Green paper", value: "green" },
            { label: "Yellow paper", value: "yellow" },
          ],
        },
        picture: { control: "image", label: "Picture", defaultValue: "/foundry-workshop.svg" },
      },
      defaultValue: [
        { body: "First", tone: "green", picture: "/foundry-workshop.svg" },
        { body: "Second", tone: "green", picture: "/foundry-workshop.svg" },
        { body: "Third", tone: "green", picture: "/foundry-workshop.svg" },
      ],
    },
    pictures: {
      control: "array",
      label: "Pictures",
      fields: {
        picture: { control: "image", label: "Picture", defaultValue: "/foundry-workshop.svg" },
      },
      defaultValue: [{ picture: "/foundry-workshop.svg" }, { picture: "/foundry-gathering.svg" }],
    },
  },
});
const storyRegistry = createPageComponentRegistry(foundationPageComponentRegistry, [story]);
const storyId = "section_story";
const [note1, note2, note3] = [1, 2, 3].map((position) => `${storyId}_item_${position}`) as [
  string,
  string,
  string,
];
const notesPath = `${storyId}.props.notes`;
const picturesPath = `${storyId}.props.pictures`;
const storySite: SiteDefinition = {
  ...referenceSiteDefinition,
  pages: referenceSiteDefinition.pages.map((page) =>
    page.id === homePage(referenceSiteDefinition).id
      ? {
          ...page,
          sections: [...page.sections, storyRegistry.createDefault("mergeStory", storyId)],
        }
      : page,
  ),
} as SiteDefinition;

type Props = Readonly<Record<string, unknown>>;
type Note = Readonly<{ id: string; body: string; tone: string; picture: string }>;
type Notes = ReadonlyArray<Note>;

/** The story section's props. */
function storyProps(definition: SiteDefinition): Props {
  const section = homePage(definition).sections.find(({ id }) => id === storyId);
  return section?.type === "registered" ? section.props : {};
}

/** `definition` with the story section's props changed. */
function withStory(definition: SiteDefinition, change: (props: Props) => Props): SiteDefinition {
  const home = homePage(definition);
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id !== home.id
        ? page
        : {
            ...page,
            sections: page.sections.map((section) =>
              section.id === storyId && section.type === "registered"
                ? { ...section, props: change(section.props) }
                : section,
            ),
          },
    ),
  } as SiteDefinition;
}

const withValue = (definition: SiteDefinition, key: string, value: unknown) =>
  withStory(definition, (props) => ({ ...props, [key]: value }));
const notesOf = (definition: SiteDefinition) => (storyProps(definition).notes ?? []) as Notes;
const withNotes = (definition: SiteDefinition, change: (notes: Notes) => Notes) =>
  withStory(definition, (props) => ({ ...props, notes: change(props.notes as Notes) }));
const withNote = (definition: SiteDefinition, id: string, change: Partial<Note>) =>
  withNotes(definition, (notes) =>
    notes.map((note) => (note.id === id ? { ...note, ...change } : note)),
  );
const withTone = (definition: SiteDefinition, id: string, tone: string) =>
  withNote(definition, id, { tone });
const withoutNote = (definition: SiteDefinition, id: string) =>
  withNotes(definition, (notes) => notes.filter((note) => note.id !== id));
const withNoteAfter = (definition: SiteDefinition, after: string, id: string) =>
  withNotes(definition, (notes) =>
    notes.flatMap((note) =>
      note.id === after
        ? [note, { id, body: `Note ${id}`, tone: "green", picture: "/foundry-workshop.svg" }]
        : [note],
    ),
  );
const reversed = (definition: SiteDefinition) =>
  withNotes(definition, (notes) => [...notes].reverse());
const withStoryTitle = (definition: SiteDefinition, value: string) =>
  withValue(definition, "title", value);
const ids = (definition: SiteDefinition) => notesOf(definition).map(({ id }) => id);
type Picture = Readonly<{ id: string; picture: string }>;
const picturesOf = (definition: SiteDefinition) =>
  (storyProps(definition).pictures ?? []) as ReadonlyArray<Picture>;
const withPictures = (
  definition: SiteDefinition,
  change: (pictures: ReadonlyArray<Picture>) => ReadonlyArray<Picture>,
) =>
  withStory(definition, (props) => ({
    ...props,
    pictures: change(props.pictures as ReadonlyArray<Picture>),
  }));

function storyDrafts(
  working: SiteDefinition,
  incoming: SiteDefinition,
  sent?: SiteDefinition,
): ContentMergeDrafts {
  return {
    base: storySite,
    ...(sent === undefined ? {} : { sent }),
    working,
    incoming,
    registry: storyRegistry,
  };
}

describe("the merge walk with a registered section's photo, url, choice and list (#547)", () => {
  it("is a valid site before any change", () => {
    expect(isSiteDefinitionWithPageComponents(storySite, storyRegistry)).toBe(true);
    expect(ids(storySite)).toEqual([note1, note2, note3]);
  });

  it.each([
    ["photo", "/foundry-gathering.svg"],
    ["link", "https://example.com/b"],
    ["paper", "yellow"],
    ["target", "#contact"],
  ])("keeps the Owner's %s when the other tab changed a text", (key, value) => {
    const merged = mergeContent(
      storyDrafts(withValue(storySite, key, value), withStoryTitle(storySite, "Their title")),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(storyProps(merged.definition)[key], `the Owner's ${key}`).toBe(value);
    expect(storyProps(merged.definition).title).toBe("Their title");
  });

  it("names a photo both tabs changed in different ways as a conflict", () => {
    const conflicts = contentMergeConflicts(
      storyDrafts(
        withValue(storySite, "photo", "/foundry-gathering.svg"),
        withValue(storySite, "photo", "/foundry-workshop-two.svg"),
      ),
    );

    expect(conflicts.fields).toEqual([`${storyId}.props.photo`]);
    expect(conflicts.hasConflict).toBe(true);
  });

  it("takes the other tab's photo when only the other tab changed it", () => {
    const merged = mergeContent(
      storyDrafts(
        withStoryTitle(storySite, "My title"),
        withValue(storySite, "photo", "/foundry-gathering.svg"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(storyProps(merged.definition).photo).toBe("/foundry-gathering.svg");
    expect(storyProps(merged.definition).title).toBe("My title");
  });

  it("never counts a prop the Owner cannot change as the Owner's change", () => {
    const merged = mergeContent(
      storyDrafts(
        withValue(storySite, "locked", "https://example.com/mine"),
        withValue(storySite, "locked", "https://example.com/theirs"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(storyProps(merged.definition).locked).toBe("https://example.com/theirs");
  });

  it("keeps an item the Owner added and the other tab's choice in another item", () => {
    const merged = mergeContent(
      storyDrafts(
        withNoteAfter(storySite, note3, "note_mine"),
        withTone(storySite, note1, "yellow"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(ids(merged.definition)).toEqual([note1, note2, note3, "note_mine"]);
    expect(notesOf(merged.definition)[0]?.tone, "the other tab's choice").toBe("yellow");
  });

  it("keeps an item the Owner removed removed", () => {
    const merged = mergeContent(
      storyDrafts(withoutNote(storySite, note2), withStoryTitle(storySite, "Their title")),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(ids(merged.definition)).toEqual([note1, note3]);
  });

  it("keeps the Owner's order of the items when the other tab changed a text", () => {
    const merged = mergeContent(
      storyDrafts(reversed(storySite), withStoryTitle(storySite, "Their title")),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(ids(merged.definition)).toEqual([note3, note2, note1]);
  });

  it("names the list as a conflict when both tabs changed its order in different ways", () => {
    const conflicts = contentMergeConflicts(
      storyDrafts(
        reversed(storySite),
        withNotes(storySite, ([first, second, third]) => [second!, first!, third!]),
      ),
    );

    expect(conflicts.fields).toEqual([notesPath]);
  });

  it("keeps an item one tab added when both tabs changed the order in the same way", () => {
    const added = withNoteAfter(reversed(storySite), note1, "note_new");
    for (const [name, working, incoming] of [
      ["the other tab added it", reversed(storySite), added],
      ["the Owner added it", added, reversed(storySite)],
    ] as const) {
      const merged = mergeContent(storyDrafts(working, incoming));

      expect(merged.conflicts.fields, `${name}: no conflict`).toEqual([]);
      expect(merged.conflicts.hasConflict, `${name}: no conflict`).toBe(false);
      expect(ids(merged.definition), `${name}: the item is kept`).toEqual([
        note3,
        note2,
        note1,
        "note_new",
      ]);
    }
  });

  it("keeps the Owner's order and the other tab's new item after the item before it", () => {
    const merged = mergeContent(
      storyDrafts(reversed(storySite), withNoteAfter(storySite, note1, "note_theirs")),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(ids(merged.definition)).toEqual([note3, note2, note1, "note_theirs"]);
  });

  it("puts the other tab's new item first when both tabs added an item after the same item", () => {
    const merged = mergeContent(
      storyDrafts(
        withNoteAfter(storySite, note1, "note_mine"),
        withNoteAfter(storySite, note1, "note_theirs"),
      ),
    );

    expect(merged.conflicts.hasConflict).toBe(false);
    expect(ids(merged.definition)).toEqual([note1, "note_theirs", "note_mine", note2, note3]);
  });

  it("compares a list whole when no item has a usable id", () => {
    const base = withNotes(storySite, (notes) =>
      notes.map((note, index) => (index === 0 ? { ...note, id: "" } : note)),
    );
    const site = (definition: SiteDefinition) => ({ ...storyDrafts(definition, base), base });
    const mine = reversed(base);
    const theirs = withNotes(base, (notes) => notes.slice(1));

    const merged = mergeContent({ ...site(mine), incoming: withStoryTitle(base, "Their title") });
    expect(notesOf(merged.definition), "the Owner's list").toEqual(notesOf(mine));
    expect(
      contentMergeConflicts({ ...site(mine), incoming: theirs }).fields,
      "both changed it",
    ).toEqual([notesPath]);
  });

  // A repeated id reaches the list rule only for a list whose items hold no
  // text: with a text, listEditableSiteFields refuses the draft first.
  it("compares a list whole when two items share an id", () => {
    const [first] = picturesOf(storySite).map(({ id }) => id);
    const base = withPictures(storySite, (pictures) =>
      pictures.map((picture) => ({ ...picture, id: first! })),
    );
    const site = (definition: SiteDefinition) => ({ ...storyDrafts(definition, base), base });
    const mine = withPictures(base, (pictures) => [...pictures].reverse());
    const theirs = withPictures(base, (pictures) => pictures.slice(1));

    const merged = mergeContent({ ...site(mine), incoming: withStoryTitle(base, "Their title") });
    expect(picturesOf(merged.definition), "the Owner's list").toEqual(picturesOf(mine));
    expect(
      contentMergeConflicts({ ...site(mine), incoming: theirs }).fields,
      "both changed it",
    ).toEqual([picturesPath]);
  });

  it("names a choice a conflict when the Owner removed its item and another tab changed it", () => {
    const working = withoutNote(storySite, note1);

    expect(
      contentMergeConflicts(storyDrafts(working, withTone(storySite, note1, "yellow"))).fields,
    ).toEqual([`${notesPath}.${note1}.tone`]);
    // A text in that item was already a conflict.
    const body = withNote(storySite, note1, { body: "Theirs" });
    expect(contentMergeConflicts(storyDrafts(working, body)).fields).toEqual([
      `${notesPath}.${note1}.body`,
    ]);
  });

  it("names a choice a conflict when the Owner changed it and another tab removed its item", () => {
    const incoming = withoutNote(storySite, note1);

    expect(
      contentMergeConflicts(storyDrafts(withTone(storySite, note1, "yellow"), incoming)).fields,
    ).toEqual([`${notesPath}.${note1}.tone`]);
    const body = withNote(storySite, note1, { body: "Mine" });
    expect(contentMergeConflicts(storyDrafts(body, incoming)).fields).toEqual([
      `${notesPath}.${note1}.body`,
    ]);
  });

  it("names a photo a conflict when the Owner changed it and another tab removed its item", () => {
    const working = withNote(storySite, note1, { picture: "/foundry-gathering.svg" });
    const drafts = storyDrafts(working, withoutNote(storySite, note1));

    expect(contentMergeConflicts(drafts).fields).toEqual([`${notesPath}.${note1}.picture`]);
    expect(mergeContent(drafts).conflicts.hasConflict, "never a silent loss").toBe(true);
  });

  it("names an item as a conflict when one tab added it and the other removed the section", () => {
    const withoutStory = {
      ...storySite,
      pages: storySite.pages.map((page) => ({
        ...page,
        sections: page.sections.filter(({ id }) => id !== storyId),
      })),
    } as SiteDefinition;
    const added = withNoteAfter(storySite, note3, "note_new");

    expect(contentMergeConflicts(storyDrafts(added, withoutStory)).fields).toContain(
      `${notesPath}.note_new`,
    );
    expect(contentMergeConflicts(storyDrafts(withoutStory, added)).fields).toContain(
      `${notesPath}.note_new`,
    );
  });
});
