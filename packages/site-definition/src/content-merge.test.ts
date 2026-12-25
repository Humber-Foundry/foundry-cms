import { describe, expect, it } from "vitest";

import * as siteDefinition from "./index";
import {
  addPageToDefinition,
  createPageComponentRegistry,
  createRegisteredPageComponent,
  foundationPageComponentRegistry,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  mergeContent,
  mergeContentStep,
  mintedPageId,
  pruneTranslations,
  referenceSiteDefinition,
  setTranslationEntry,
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
    const conflicts = mergeContent(
      drafts(
        withText(referenceSiteDefinition, title, "Owner title"),
        withText(referenceSiteDefinition, title, "Other title"),
      ),
    ).conflicts;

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

    expect(mergeContent(drafts(working, sent, sent)).conflicts.hasConflict).toBe(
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
    const conflicts = mergeContent(
      storyDrafts(
        withValue(storySite, "photo", "/foundry-gathering.svg"),
        withValue(storySite, "photo", "/foundry-workshop-two.svg"),
      ),
    ).conflicts;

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
    const conflicts = mergeContent(
      storyDrafts(
        reversed(storySite),
        withNotes(storySite, ([first, second, third]) => [second!, first!, third!]),
      ),
    ).conflicts;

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
      mergeContent({ ...site(mine), incoming: theirs }).conflicts.fields,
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
      mergeContent({ ...site(mine), incoming: theirs }).conflicts.fields,
      "both changed it",
    ).toEqual([picturesPath]);
  });

  it("names a choice a conflict when the Owner removed its item and another tab changed it", () => {
    const working = withoutNote(storySite, note1);

    expect(
      mergeContent(storyDrafts(working, withTone(storySite, note1, "yellow"))).conflicts.fields,
    ).toEqual([`${notesPath}.${note1}.tone`]);
    // A text in that item was already a conflict.
    const body = withNote(storySite, note1, { body: "Theirs" });
    expect(mergeContent(storyDrafts(working, body)).conflicts.fields).toEqual([
      `${notesPath}.${note1}.body`,
    ]);
  });

  it("names a choice a conflict when the Owner changed it and another tab removed its item", () => {
    const incoming = withoutNote(storySite, note1);

    expect(
      mergeContent(storyDrafts(withTone(storySite, note1, "yellow"), incoming)).conflicts.fields,
    ).toEqual([`${notesPath}.${note1}.tone`]);
    const body = withNote(storySite, note1, { body: "Mine" });
    expect(mergeContent(storyDrafts(body, incoming)).conflicts.fields).toEqual([
      `${notesPath}.${note1}.body`,
    ]);
  });

  it("names a photo a conflict when the Owner changed it and another tab removed its item", () => {
    const working = withNote(storySite, note1, { picture: "/foundry-gathering.svg" });
    const drafts = storyDrafts(working, withoutNote(storySite, note1));

    expect(mergeContent(drafts).conflicts.fields).toEqual([`${notesPath}.${note1}.picture`]);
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

    expect(mergeContent(storyDrafts(added, withoutStory)).conflicts.fields).toContain(
      `${notesPath}.note_new`,
    );
    expect(mergeContent(storyDrafts(withoutStory, added)).conflicts.fields).toContain(
      `${notesPath}.note_new`,
    );
  });
});

/**
 * A registered section whose merged lists can fail the final check, though
 * each side's draft passes it (#547): a list with a smallest and a largest
 * number of items, and a second list with a largest number. One item id may
 * be used only once in the section's props, also across its two lists.
 */
const cards = createRegisteredPageComponent({
  type: "mergeCards",
  label: "Cards",
  fields: {
    heading: { control: "text", label: "Heading", defaultValue: "Cards" },
    cards: {
      control: "array",
      label: "Cards",
      minItems: 1,
      maxItems: 3,
      fields: { body: { control: "text", label: "Card", defaultValue: "A card" } },
      defaultValue: [{ body: "One" }, { body: "Two" }],
    },
    badges: {
      control: "array",
      label: "Badges",
      maxItems: 2,
      fields: {
        picture: { control: "image", label: "Badge", defaultValue: "/foundry-workshop.svg" },
      },
      defaultValue: [{ picture: "/foundry-workshop.svg" }],
    },
  },
});
const cardsRegistry = createPageComponentRegistry(foundationPageComponentRegistry, [cards]);
const cardsId = "section_cards";
const cardsPath = `${cardsId}.props.cards`;
const badgesPath = `${cardsId}.props.badges`;
const cardsSite: SiteDefinition = {
  ...referenceSiteDefinition,
  pages: referenceSiteDefinition.pages.map((page) =>
    page.id === homePage(referenceSiteDefinition).id
      ? {
          ...page,
          sections: [...page.sections, cardsRegistry.createDefault("mergeCards", cardsId)],
        }
      : page,
  ),
} as SiteDefinition;

type Item = Readonly<Record<string, unknown> & { id: string }>;

/** The items of one list of the cards section. */
function itemsOf(definition: SiteDefinition, key: "cards" | "badges"): ReadonlyArray<Item> {
  const section = homePage(definition).sections.find(({ id }) => id === cardsId);
  return section?.type === "registered" ? (section.props[key] as ReadonlyArray<Item>) : [];
}

/** `definition` with one list of the cards section changed. */
function withItems(
  definition: SiteDefinition,
  key: "cards" | "badges",
  change: (items: ReadonlyArray<Item>) => ReadonlyArray<Item>,
): SiteDefinition {
  const home = homePage(definition);
  return {
    ...definition,
    pages: definition.pages.map((page) =>
      page.id !== home.id
        ? page
        : {
            ...page,
            sections: page.sections.map((section) =>
              section.id === cardsId && section.type === "registered"
                ? {
                    ...section,
                    props: { ...section.props, [key]: change(itemsOf(definition, key)) },
                  }
                : section,
            ),
          },
    ),
  } as SiteDefinition;
}

const [card1, card2] = itemsOf(cardsSite, "cards").map(({ id }) => id) as [string, string];
const withoutCard = (definition: SiteDefinition, id: string) =>
  withItems(definition, "cards", (items) => items.filter((item) => item.id !== id));
const withCard = (definition: SiteDefinition, id: string) =>
  withItems(definition, "cards", (items) => [...items, { id, body: `Card ${id}` }]);
const withBadge = (definition: SiteDefinition, id: string) =>
  withItems(definition, "badges", (items) => [
    ...items,
    { id, picture: "/foundry-gathering.svg" },
  ]);
const itemIds = (definition: SiteDefinition, key: "cards" | "badges") =>
  itemsOf(definition, key).map(({ id }) => id);

function cardsDrafts(working: SiteDefinition, incoming: SiteDefinition): ContentMergeDrafts {
  return { base: cardsSite, working, incoming, registry: cardsRegistry };
}

function cardsText(definition: SiteDefinition, path: string, value: string): SiteDefinition {
  const next = updateEditableSiteField(definition, { path, value }, cardsRegistry);
  expect(next, `${path} takes "${value}"`).not.toBeNull();
  return next!;
}

const passesFinalCheck = (definition: SiteDefinition) =>
  isSiteDefinitionWithPageComponents(definition, cardsRegistry);

describe("the merge walk when merged lists fail the final check (#547)", () => {
  it("is a valid site before any change, and each side's draft is valid", () => {
    expect(passesFinalCheck(cardsSite)).toBe(true);
    expect(passesFinalCheck(withoutCard(cardsSite, card1))).toBe(true);
    expect(passesFinalCheck(withoutCard(cardsSite, card2))).toBe(true);
    expect(passesFinalCheck(withCard(cardsSite, "card_mine"))).toBe(true);
    expect(passesFinalCheck(withBadge(cardsSite, "item_shared"))).toBe(true);
    expect(passesFinalCheck(withCard(cardsSite, "item_shared"))).toBe(true);
  });

  it("names a list a conflict when the two tabs' removals leave too few items", () => {
    const working = withoutCard(cardsSite, card1);
    const merged = mergeContent(cardsDrafts(working, withoutCard(cardsSite, card2)));

    expect(merged.conflicts.fields, "the list is a conflict").toEqual([cardsPath]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
    expect(itemIds(merged.definition, "cards"), "this tab's own list").toEqual([card2]);
    expect(merged.leftOut, "no left-out message").toEqual([]);
  });

  it("names a list a conflict when the two tabs' new items are too many", () => {
    const working = withCard(cardsSite, "card_mine");
    const merged = mergeContent(cardsDrafts(working, withCard(cardsSite, "card_theirs")));

    expect(merged.conflicts.fields, "the list is a conflict").toEqual([cardsPath]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
    expect(itemIds(merged.definition, "cards"), "this tab's own list").toEqual([
      card1,
      card2,
      "card_mine",
    ]);
  });

  it("names both lists a conflict when the two tabs use one item id in two lists", () => {
    const working = withBadge(cardsSite, "item_shared");
    const merged = mergeContent(cardsDrafts(working, withCard(cardsSite, "item_shared")));

    expect(merged.conflicts.fields, "both lists are a conflict").toEqual([badgesPath, cardsPath]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
    expect(itemIds(merged.definition, "badges"), "this tab's own badges").toContain(
      "item_shared",
    );
    expect(itemIds(merged.definition, "cards"), "this tab's own cards").toEqual([card1, card2]);
  });

  it("drops an Undo step whose merged list fails the final check", () => {
    const step = mergeContentStep(
      cardsDrafts(withoutCard(cardsSite, card1), withoutCard(cardsSite, card2)),
    );

    expect(step, "the step is dropped").toBeNull();
  });

  it("still merges the texts of another section when a list is a conflict", () => {
    const working = cardsText(withoutCard(cardsSite, card1), title, "Owner title");
    const incoming = cardsText(withoutCard(cardsSite, card2), eyebrow, "Other eyebrow");
    const merged = mergeContent(cardsDrafts(working, incoming));
    const textOf = (path: string) =>
      listEditableSiteFields(merged.definition, cardsRegistry).find((field) => field.path === path)
        ?.value;

    expect(textOf(title), "this tab's text").toBe("Owner title");
    expect(textOf(eyebrow), "the other tab's text").toBe("Other eyebrow");
  });
});

describe("the merge walk when merged lists fail the final check, more cases (#547)", () => {
  it("names both lists a conflict when each list fails on its own", () => {
    const working = withBadge(withoutCard(cardsSite, card1), "badge_mine");
    const incoming = withBadge(withoutCard(cardsSite, card2), "badge_theirs");
    const merged = mergeContent(cardsDrafts(working, incoming));

    expect(merged.conflicts.fields, "both lists are a conflict").toEqual([badgesPath, cardsPath]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
    expect(itemIds(merged.definition, "cards"), "this tab's own cards").toEqual([card2]);
    expect(itemIds(merged.definition, "badges"), "this tab's own badges").toEqual(
      itemIds(working, "badges"),
    );
  });

  it("names a translation a conflict when this tab removed its item and another wrote it", () => {
    const french = {
      ...cardsSite,
      site: {
        ...cardsSite.site,
        languages: { ...cardsSite.site.languages, available: ["en", "fr"] },
      },
    } as SiteDefinition;
    const path = `${cardsPath}.${card1}.body`;
    const incoming = setTranslationEntry(
      french,
      "fr",
      path,
      { value: "Une", basis: "One" },
      cardsRegistry,
    );
    expect(passesFinalCheck(incoming), "the other tab's draft is valid").toBe(true);
    const merged = mergeContent({
      base: french,
      working: withoutCard(french, card1),
      incoming,
      registry: cardsRegistry,
    });

    expect(merged.conflicts.translations, "the translation is a conflict").toEqual([
      { language: "fr", path },
    ]);
    expect(merged.conflicts.fields, "no field is a conflict").toEqual([]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
    expect(itemIds(merged.definition, "cards"), "this tab's own cards").toEqual([card2]);
    expect(
      homePage(merged.definition).translations?.fr?.[path],
      "the translation is left out of the draft",
    ).toBeUndefined();
  });

  // A translation this tab's removal takes away is not a conflict when the
  // other tab did not change it, and a text that no longer fits is still
  // the only value left out (#525).
  it("leaves out only the text that no longer fits when this tab removed a translated item", () => {
    const pageIds = ["c", "d"].map((letter) => mintedPageId(letter.repeat(20)));
    const withPages = pageIds.reduce(
      (definition, pageId, index) =>
        addPageToDefinition(
          definition,
          { pageId, title: `Page ${index}`, slug: `page-${index}`, startingLayout: "introduction" },
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, cardsRegistry),
          cardsRegistry,
        ),
      {
        ...cardsSite,
        site: {
          ...cardsSite.site,
          languages: { ...cardsSite.site.languages, available: ["en", "fr"] },
        },
      } as SiteDefinition,
    );
    const base = setTranslationEntry(
      withPages,
      "fr",
      `${cardsPath}.${card1}.body`,
      { value: "Une", basis: "One" },
      cardsRegistry,
    );
    const [mine, theirs] = pageIds.map((pageId) => `${pageId}.slug`) as [string, string];
    const working = cardsText(
      pruneTranslations(withoutCard(base, card1), cardsRegistry),
      mine,
      "same-slug",
    );
    expect(passesFinalCheck(working), "this tab's draft is valid").toBe(true);
    const merged = mergeContent({
      base,
      working,
      incoming: cardsText(base, theirs, "same-slug"),
      registry: cardsRegistry,
    });

    expect(merged.conflicts.hasConflict, "no conflict").toBe(false);
    expect(
      merged.leftOut.map(({ path }) => path),
      "only this tab's slug is left out",
    ).toEqual([mine]);
    expect(itemIds(merged.definition, "cards"), "this tab's removal").toEqual([card2]);
    expect(passesFinalCheck(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
  });

  describe("when the other tab moved the section to another page", () => {
    const pageB = mintedPageId("b".repeat(20));
    const twoPages = addPageToDefinition(
      storySite,
      { pageId: pageB, title: "Page B", slug: "page-b", startingLayout: "introduction" },
      (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, storyRegistry),
      storyRegistry,
    );
    const storySection = homePage(twoPages).sections.find(({ id }) => id === storyId)!;
    const moved = {
      ...twoPages,
      pages: twoPages.pages.map((page) =>
        page.id === pageB
          ? { ...page, sections: [...page.sections, storySection] }
          : { ...page, sections: page.sections.filter(({ id }) => id !== storyId) },
      ),
    } as SiteDefinition;
    const pagesWithStory = (definition: SiteDefinition) =>
      definition.pages.flatMap((page) =>
        page.sections.filter(({ id }) => id === storyId).map(() => page.id),
      );
    const storyOnB = (definition: SiteDefinition) => {
      const section = definition.pages
        .find(({ id }) => id === pageB)
        ?.sections.find(({ id }) => id === storyId);
      return section?.type === "registered" ? section.props : {};
    };
    const merge = (working: SiteDefinition) =>
      mergeContent({ base: twoPages, working, incoming: moved, registry: storyRegistry });

    // This tab added a section while its save ran, and the other tab moved
    // it to another page. Each draft is valid, but the merged draft holds the
    // section on both pages. A draft the save would refuse is a conflict.
    it("names a conflict when a section this tab added is on two pages after the merge", () => {
      const added = storyRegistry.createDefault("mergeStory", "section_added");
      const withAdded = (pageId: string) =>
        ({
          ...twoPages,
          pages: twoPages.pages.map((page) =>
            page.id === pageId ? { ...page, sections: [...page.sections, added] } : page,
          ),
        }) as SiteDefinition;
      const sent = withAdded(homePage(twoPages).id);
      const incoming = withAdded(pageB);
      expect(isSiteDefinitionWithPageComponents(sent, storyRegistry), "this tab's draft").toBe(
        true,
      );
      expect(isSiteDefinitionWithPageComponents(incoming, storyRegistry), "the other draft").toBe(
        true,
      );
      const merged = mergeContent({
        base: twoPages,
        sent,
        working: sent,
        incoming,
        registry: storyRegistry,
      });

      expect(merged.conflicts.hasConflict, "a conflict").toBe(true);
    });

    it("is valid with the story on either page", () => {
      expect(isSiteDefinitionWithPageComponents(twoPages, storyRegistry)).toBe(true);
      expect(isSiteDefinitionWithPageComponents(moved, storyRegistry)).toBe(true);
    });

    it("keeps this tab's photo in its section on the other page", () => {
      const merged = merge(withValue(twoPages, "photo", "/foundry-gathering.svg"));

      expect(merged.conflicts.hasConflict, "the conflict named today stays").toBe(true);
      expect(pagesWithStory(merged.definition), "the story is on page B once").toEqual([pageB]);
      expect(storyOnB(merged.definition).photo, "this tab's photo").toBe("/foundry-gathering.svg");
      expect(
        isSiteDefinitionWithPageComponents(merged.definition, storyRegistry),
        "the merged draft passes the final check",
      ).toBe(true);
    });

    it("keeps this tab's changed list in its section on the other page", () => {
      const merged = merge(withoutNote(twoPages, note1));

      expect(merged.conflicts.hasConflict, "the list is a conflict").toBe(true);
      expect(pagesWithStory(merged.definition), "the story is on page B once").toEqual([pageB]);
      expect(
        (storyOnB(merged.definition).notes as Notes).map(({ id }) => id),
        "this tab's list",
      ).toEqual([note2, note3]);
      expect(
        isSiteDefinitionWithPageComponents(merged.definition, storyRegistry),
        "the merged draft passes the final check",
      ).toBe(true);
    });

    // This tab's own section takes the place of the other tab's, so the
    // other tab's title would go without a word: the list is a conflict.
    it("names this tab's list a conflict when the other tab also changed the moved section", () => {
      const movedAndTitled = {
        ...moved,
        pages: moved.pages.map((page) =>
          page.id !== pageB
            ? page
            : {
                ...page,
                sections: page.sections.map((section) =>
                  section.id === storyId && section.type === "registered"
                    ? { ...section, props: { ...section.props, title: "Their title" } }
                    : section,
                ),
              },
        ),
      } as SiteDefinition;
      const merged = mergeContent({
        base: twoPages,
        working: withoutNote(twoPages, note1),
        incoming: movedAndTitled,
        registry: storyRegistry,
      });

      expect(merged.conflicts.hasConflict, "the list is a conflict").toBe(true);
      expect(pagesWithStory(merged.definition), "the story is on page B once").toEqual([pageB]);
      expect(
        isSiteDefinitionWithPageComponents(merged.definition, storyRegistry),
        "the merged draft passes the final check",
      ).toBe(true);
    });
  });
});

// #543: this tab brought back a section with Undo, and its button links to
// a page that the other tab removed while the Undo was not saved. Each
// draft is valid, but the merged draft fails the final check. The walk
// names this tab's restructured page, so the Owner can see which page.
describe("the merge walk when the merged draft fails the final check (#543)", () => {
  const pageP = mintedPageId("e".repeat(20));
  const isFoundationSite = (value: unknown): value is SiteDefinition =>
    isSiteDefinitionWithPageComponents(value, registry);
  const site = addPageToDefinition(
    referenceSiteDefinition,
    { pageId: pageP, title: "Page P", slug: "page-p", startingLayout: "introduction" },
    isFoundationSite,
    registry,
  );
  const homeId = homePage(site).id;
  type Hero = Extract<SiteDefinition["pages"][number]["sections"][number], { type: "hero" }>;
  const hero = homePage(site).sections.find(
    (section): section is Hero => section.type === "hero",
  )!;
  // This tab's Undo: a copy of the hero, with its own ids, whose button
  // links to page P.
  const linked = {
    ...structuredClone(hero),
    id: "section_hero_linked",
    primaryAction: {
      ...hero.primaryAction,
      id: "section_hero_linked_primary",
      href: `page:${pageP}`,
    },
    secondaryAction: { ...hero.secondaryAction, id: "section_hero_linked_secondary" },
  } as Hero;
  const withLinked = {
    ...site,
    pages: site.pages.map((page) =>
      page.id === homeId ? { ...page, sections: [...page.sections, linked] } : page,
    ),
  } as SiteDefinition;
  const withoutP = {
    ...site,
    pages: site.pages.filter(({ id }) => id !== pageP),
  } as SiteDefinition;
  const merge = (working: SiteDefinition, incoming: SiteDefinition) =>
    mergeContent({ base: site, working, incoming, registry });

  it("has a stored draft and a draft in each tab that pass the final check", () => {
    expect(isFoundationSite(site), "the stored draft").toBe(true);
    expect(isFoundationSite(withLinked), "this tab's draft").toBe(true);
    expect(isFoundationSite(withoutP), "the other tab's draft").toBe(true);
  });

  it("names this tab's restructured page when the merged draft fails the final check", () => {
    const merged = merge(withLinked, withoutP);

    expect(merged.conflicts.hasConflict, "a conflict").toBe(true);
    expect(merged.conflicts.fields, "no field is named").toEqual([]);
    expect(
      merged.conflicts.pages.map(({ id }) => id),
      "this tab's restructured page is named",
    ).toEqual([homeId]);
  });

  it("names no page when a field conflict names the conflict already", () => {
    const merged = merge(
      withText(withLinked, title, "Owner title"),
      withText(withoutP, title, "Other title"),
    );

    expect(isFoundationSite(merged.definition), "the merged draft fails the final check").toBe(
      false,
    );
    expect(merged.conflicts.fields, "the field conflict").toEqual([title]);
    expect(merged.conflicts.pages, "no page is named").toEqual([]);
  });

  it("names no page when the other tab removes a page that no local section links to", () => {
    // This tab also changes the home page's sections: it adds a copy of the
    // hero that keeps the hero's own link.
    const unlinked = {
      ...linked,
      primaryAction: { ...linked.primaryAction, href: hero.primaryAction.href },
    } as Hero;
    const working = withText(
      {
        ...site,
        pages: site.pages.map((page) =>
          page.id === homeId ? { ...page, sections: [...page.sections, unlinked] } : page,
        ),
      } as SiteDefinition,
      title,
      "Owner title",
    );
    const merged = merge(working, withoutP);

    expect(merged.conflicts.hasConflict, "no conflict").toBe(false);
    expect(
      homePage(merged.definition).sections.some(({ id }) => id === unlinked.id),
      "this tab's added section is kept",
    ).toBe(true);
    expect(merged.conflicts.pages, "no page is named").toEqual([]);
    expect(isFoundationSite(merged.definition), "the merged draft passes the final check").toBe(
      true,
    );
  });
});
