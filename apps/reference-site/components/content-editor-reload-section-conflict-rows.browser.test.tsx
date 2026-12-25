import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  writeContentEditorOutbox,
} from "../src/content-editor-outbox";
import { draftRecoveryEdits } from "../src/content-editor-recovery";
import { listEditorPages } from "../src/editor-page-selection";
import {
  enterEditMode,
  fakeRevisionsRoute,
  waitFor,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #576: the rows that a reload shows for the props of a registered
 * section, when another tab changed the same prop. Each row names the field
 * by its label and its page, and shows the two values as the Owner knows
 * them: a picture, an option's label, or the names of the notes. Never a
 * path or a stored code.
 *
 * Each test writes the record that a closed tab left, then opens the editor
 * on the draft that another tab saved.
 */

const storyId = "section_story";
const startPhoto = "/foundry-workshop.svg";
const chosenPhoto = "/foundry-gathering.svg";
const otherPhoto = "/foundry-other-tab.svg";
const homeName = homePage(installedSiteDefinition).title;
const photoRow = `Image on the page “${homeName}”`;
const paperRow = `Attention notes 1: Note paper on the page “${homeName}”`;
const listRow = `Attention notes on the page “${homeName}”`;
const doesNotFit =
  "That recovered value no longer fits the current Site Definition. It remains preserved until you keep the latest value.";

type Note = Readonly<{ id: string; body: string; tone: string }>;

const spaceNote: Note = { id: "note_space", body: "the space between people", tone: "green" };

/** The installed site with a registered story section with a photo and notes. */
function withStory(notes: ReadonlyArray<Note> = [spaceNote], imageSrc: string = startPhoto): SiteDefinition {
  const site = installedSiteDefinition;
  const story = {
    id: storyId,
    type: "registered",
    component: "attentionStory",
    props: {
      title: "How it works",
      introduction: "People call it many things.",
      statementBefore: "What it comes down to is ",
      statementHighlight: "paying attention",
      body: "To what is said, and to what sits beneath it.",
      attentionLabel: "Worth paying attention to:",
      attentionHint: "go on, move them around",
      notes,
      quote: "That is not accidental.",
      imageSrc,
      imageAlt: "A presenter writing on a whiteboard.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(site);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? { ...candidate, sections: [candidate.sections[0]!, story, ...candidate.sections.slice(1)] }
        : candidate,
    ),
  };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
let route: FakeRevisionsRoute | undefined;

/** Opens the editor on the home page of `definition`, at `revision`. */
function open(workspaceId: string, definition: SiteDefinition, revision: number): HTMLElement {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-conflict-rows",
        initialRevision: {
          workspaceId,
          revision,
          definition,
          inputs: {
            contentHash: `conflict-rows-hash-${revision}`,
            schemaVersion: "1.8.0",
            rendererVersion: "renderer-conflict-rows",
            productionBase: "published-conflict-rows",
          },
          createdAt: "2026-12-25T00:00:00.000Z",
          createdBy: "membership-conflict-rows",
        } as never,
        initialPreviewUrl: "/preview/conflict-rows",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        initialStale: false,
      }),
    ),
  );
  return host;
}

/** Closes every open editor, as a reload does. */
async function closeAll(): Promise<void> {
  while (roots.length > 0) {
    const { root, host } = roots.pop()!;
    flushSync(() => root.unmount());
    host.remove();
  }
  await waitForSavesInFlight();
}

function canvasOf(host: HTMLElement): Document | null {
  return host.querySelector("iframe")?.contentDocument ?? null;
}

/** The photo the story section shows on the canvas. */
function storyPhoto(host: HTMLElement): string | null {
  return (
    canvasOf(host)
      ?.querySelector<HTMLImageElement>(`[data-puck-component="${storyId}"] figure.lh-bare-photo img`)
      ?.getAttribute("src") ?? null
  );
}

/** The texts of the notes the story section draws on the canvas, in order. */
function canvasNotes(host: HTMLElement): string[] {
  return [
    ...(canvasOf(host)?.querySelectorAll<HTMLElement>(`[data-puck-component="${storyId}"] .lh-attention li`) ?? []),
  ].map((note) => note.textContent?.trim() ?? "");
}

/** The recovery row whose text holds `name`, if the editor shows one. */
function rowNamed(host: HTMLElement, name: string): HTMLLIElement | undefined {
  return [...host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
    (row) => row.textContent?.includes(name) === true,
  );
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
}

/** The part of a row that starts with `label`, such as "Latest:". */
function rowPart(row: HTMLElement, label: string): string | undefined {
  return [...row.querySelectorAll("span")]
    .map((part) => part.textContent?.replace(/\s+/gu, " ").trim() ?? "")
    .find((text) => text.startsWith(label));
}

/** The pictures in a row, in order, by their address and their text. */
function rowPictures(row: HTMLElement): Array<Readonly<{ src: string | null; alt: string | null }>> {
  return [...row.querySelectorAll("img")].map((picture) => ({
    src: picture.getAttribute("src"),
    alt: picture.getAttribute("alt"),
  }));
}

/**
 * Checks `check` every 20 ms until it is true or `limitMs` has passed.
 * It does not fail: the test's own named check after it says what is wrong.
 */
async function settle(check: () => boolean | Promise<boolean>, limitMs: number): Promise<void> {
  const start = performance.now();
  while (performance.now() - start < limitMs) {
    if (await check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
}

/** Whether the editor has read the stored record. */
function recoveryEnded(host: HTMLElement): boolean {
  const text = host.textContent ?? "";
  return (
    text.includes("Your last unsaved edits were already in this draft.") ||
    text.includes("Unsaved browser edits were") ||
    host.querySelector(".editor-recovery-conflicts") !== null
  );
}

/**
 * Stores the record a closed tab left for the change from `start` to
 * `owner`, lets another tab save `other`, and opens the editor on it. It
 * waits until the editor has read the record, then up to one second more
 * for a row named `name`.
 */
async function openAfterOtherTab(
  workspaceId: string,
  start: SiteDefinition,
  owner: SiteDefinition,
  other: SiteDefinition,
  name: string,
): Promise<HTMLElement> {
  await clearContentEditorOutbox(workspaceId);
  await writeContentEditorOutbox({ workspaceId, baseRevision: 2, edits: draftRecoveryEdits(start, owner) });
  route = fakeRevisionsRoute(start);
  const revision = other === start ? route.revision() : route.saveElsewhere(other);
  return reopen(workspaceId, route.stored(), revision, name);
}

/** Opens the editor and waits as `openAfterOtherTab` does. */
async function reopen(
  workspaceId: string,
  definition: SiteDefinition,
  revision: number,
  name: string,
): Promise<HTMLElement> {
  const host = open(workspaceId, definition, revision);
  await enterEditMode(host);
  await waitFor(() => storyPhoto(host) !== null, "the story's photo");
  await waitFor(() => recoveryEnded(host), "the end of the recovery");
  await settle(() => rowNamed(host, name) !== undefined, 1_000);
  return host;
}

afterEach(async () => {
  try {
    route?.release();
    await closeAll();
  } finally {
    route = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("a section photo that another tab changed before a reload (#576)", () => {
  it("shows both photos in one row, and 'Use my value' puts the Owner's photo on the canvas", async () => {
    const workspaceId = "workspace_photo_row_use_mine";
    const host = await openAfterOtherTab(
      workspaceId,
      withStory(),
      withStory([spaceNote], chosenPhoto),
      withStory([spaceNote], otherPhoto),
      photoRow,
    );

    const row = rowNamed(host, photoRow);
    expect(row, `a row named “${photoRow}”`).toBeDefined();
    // The latest photo first, then the Owner's, as for a text. The panel's
    // image field has no better text for a picture than its label.
    expect(rowPictures(row!), "both photos shown in the row").toEqual([
      { src: otherPhoto, alt: "Image" },
      { src: chosenPhoto, alt: "Image" },
    ]);
    expect(storyPhoto(host), "the other tab's photo until the Owner chooses").toBe(otherPhoto);

    await userEvent.click(buttonNamed(row!, "Use my value")!);
    await settle(() => storyPhoto(host) === chosenPhoto, 2_000);
    expect(storyPhoto(host), "the Owner's photo on the canvas").toBe(chosenPhoto);
    expect(rowNamed(host, photoRow), "the row is gone").toBeUndefined();
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows both photos in one row, and 'Keep latest' keeps the other tab's photo", async () => {
    const workspaceId = "workspace_photo_row_keep_latest";
    const host = await openAfterOtherTab(
      workspaceId,
      withStory(),
      withStory([spaceNote], chosenPhoto),
      withStory([spaceNote], otherPhoto),
      photoRow,
    );

    const row = rowNamed(host, photoRow);
    expect(row, `a row named “${photoRow}”`).toBeDefined();
    expect(rowPictures(row!), "both photos shown in the row").toEqual([
      { src: otherPhoto, alt: "Image" },
      { src: chosenPhoto, alt: "Image" },
    ]);

    await userEvent.click(buttonNamed(row!, "Keep latest")!);
    await settle(() => rowNamed(host, photoRow) === undefined, 2_000);
    expect(rowNamed(host, photoRow), "the row is gone").toBeUndefined();
    expect(storyPhoto(host), "the other tab's photo stays").toBe(otherPhoto);
    await clearContentEditorOutbox(workspaceId);
  });

  it("asks again about a photo kept as the latest when the editor is loaded again before the other row is answered", async () => {
    const workspaceId = "workspace_photo_and_paper_rows";
    const host = await openAfterOtherTab(
      workspaceId,
      withStory(),
      withStory([{ ...spaceNote, tone: "yellow" }], chosenPhoto),
      withStory([{ ...spaceNote, tone: "periwinkle" }], otherPhoto),
      photoRow,
    );

    expect(rowNamed(host, photoRow), "the photo row before Keep latest").toBeDefined();
    const paper = rowNamed(host, paperRow);
    expect(paper, "the paper row before Keep latest").toBeDefined();
    // A choice shows the option's label, never its stored code.
    expect(paper!.textContent, "the paper row shows the latest option's label").toContain("Second paper");
    expect(paper!.textContent, "the paper row shows the Owner's option's label").toContain("Third paper");
    expect(paper!.textContent, "no stored code in the paper row").not.toMatch(/periwinkle|yellow/u);

    await userEvent.click(buttonNamed(rowNamed(host, photoRow)!, "Keep latest")!);
    await settle(() => rowNamed(host, photoRow) === undefined, 2_000);
    expect(rowNamed(host, photoRow), "the photo row after Keep latest").toBeUndefined();
    // The answer is written to browser recovery storage before the reload.
    await settle(
      async () => (await listContentEditorOutboxRecords(workspaceId)).some(({ edits }) => edits.length > 0),
      2_000,
    );

    // The page record still holds the Owner's photo, so the photo is asked
    // again. Nothing is lost.
    await closeAll();
    const again = await reopen(workspaceId, route!.stored(), route!.revision(), paperRow);
    expect(rowNamed(again, photoRow), "the photo row after the reload").toBeDefined();
    expect(rowNamed(again, paperRow), "the paper row after the reload").toBeDefined();
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("the notes of a section that another tab changed before a reload (#576)", () => {
  const ownerNote: Note = { id: "note_owner", body: "A note typed by the Owner", tone: "yellow" };
  const otherNote: Note = { id: "note_other", body: "A note from another tab", tone: "green" };

  it("holds a new note's text and paper with the list row, and 'Keep latest' ends them all", async () => {
    const workspaceId = "workspace_notes_row_new_note";
    const host = await openAfterOtherTab(
      workspaceId,
      withStory([spaceNote]),
      withStory([spaceNote, ownerNote]),
      withStory([spaceNote, otherNote]),
      listRow,
    );

    const row = rowNamed(host, listRow);
    expect(row, `a row named “${listRow}”`).toBeDefined();
    expect(rowPart(row!, "Latest:"), "the latest notes by name").toContain(otherNote.body);
    expect(rowPart(row!, "Your unsaved value:"), "the Owner's notes by name").toContain(ownerNote.body);
    // The new note's text and paper wait with the list. They are not rows
    // of their own, and never read as gone.
    expect(host.querySelector(".editor-recovery-conflicts")?.textContent, "no This field no longer exists row").not.toContain(
      "This field no longer exists",
    );
    expect(
      host.querySelectorAll(".editor-recovery-conflicts li").length,
      "one row for the list and its new note",
    ).toBe(1);

    await userEvent.click(buttonNamed(row!, "Keep latest")!);
    await settle(() => host.querySelector(".editor-recovery-conflicts") === null, 2_000);
    expect(host.querySelector(".editor-recovery-conflicts"), "no row left after Keep latest").toBeNull();
    expect(canvasNotes(host), "the other tab's notes stay").toEqual([spaceNote.body, otherNote.body]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("names a note with no text by the list's label", async () => {
    const workspaceId = "workspace_notes_row_empty_note";
    const emptyNote: Note = { id: "note_empty", body: "", tone: "green" };
    const host = await openAfterOtherTab(
      workspaceId,
      withStory([spaceNote]),
      withStory([spaceNote, emptyNote]),
      withStory([spaceNote, otherNote]),
      listRow,
    );

    const row = rowNamed(host, listRow);
    expect(row, `a row named “${listRow}”`).toBeDefined();
    expect(rowPart(row!, "Your unsaved value:"), "the empty note shows the list's label").toBe(
      `Your unsaved value: ${spaceNote.body}, Attention notes`,
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("names the paper of a note that another tab took out, with the option's label", async () => {
    const workspaceId = "workspace_notes_row_removed_note";
    const second: Note = { id: "note_second", body: "the words we use", tone: "green" };
    const name = "Note paper";
    const host = await openAfterOtherTab(
      workspaceId,
      withStory([spaceNote, second]),
      withStory([spaceNote, { ...second, tone: "yellow" }]),
      withStory([spaceNote]),
      name,
    );

    const row = rowNamed(host, name);
    expect(row, "a row for the removed note's paper").toBeDefined();
    expect(row!.textContent, "the row says that the field is gone").toContain("This field no longer exists");
    expect(row!.textContent, "the row shows the Owner's option's label").toContain("Third paper");
    expect(row!.textContent, "no stored code, path or JSON in the row").not.toMatch(/yellow|note_second|[{}[\]]/u);
    await clearContentEditorOutbox(workspaceId);
  });

  it("gives each note its place number when both lists read the same", async () => {
    const workspaceId = "workspace_notes_row_same_names";
    const same = "the same words";
    const [a, b, c] = ["note_a", "note_b", "note_c"].map((id): Note => ({ id, body: same, tone: "green" }));
    const host = await openAfterOtherTab(
      workspaceId,
      withStory([a!, b!, c!]),
      withStory([b!, a!, c!]),
      withStory([a!, c!, b!]),
      listRow,
    );

    const row = rowNamed(host, listRow);
    expect(row, `a row named “${listRow}”`).toBeDefined();
    const latest = rowPart(row!, "Latest:");
    const mine = rowPart(row!, "Your unsaved value:");
    expect(latest, "the two lists read differently").not.toBe(mine);
    expect(latest, "the latest list shows place numbers").toMatch(/\d/u);
    expect(mine, "the Owner's list shows place numbers").toMatch(/\d/u);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows a row for a stored list over its maximum, and 'Use my value' keeps the row with the sentence", async () => {
    const workspaceId = "workspace_notes_row_over_maximum";
    // The registry allows at most eight notes. A record stored before an
    // update of the site holds nine. Its base still stands, but the draft
    // it would make cannot be saved.
    const notes = Array.from({ length: 9 }, (_, index): Note => ({
      id: `note_${index + 1}`,
      body: `Note ${index + 1}`,
      tone: "green",
    }));
    const start = withStory(notes.slice(0, 4));
    const host = await openAfterOtherTab(workspaceId, start, withStory(notes), start, listRow);

    const row = rowNamed(host, listRow);
    expect(row, `a row named “${listRow}”`).toBeDefined();
    expect(canvasNotes(host), "the notes stay as they were").toEqual(notes.slice(0, 4).map(({ body }) => body));

    await userEvent.click(buttonNamed(row!, "Use my value")!);
    await settle(() => host.textContent?.includes(doesNotFit) === true, 2_000);
    expect(host.textContent, "the sentence after Use my value").toContain(doesNotFit);
    expect(rowNamed(host, listRow), "the row stays after Use my value").toBeDefined();
    expect(canvasNotes(host), "the notes after Use my value").toEqual(notes.slice(0, 4).map(({ body }) => body));
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a stored section value whose section another tab removed (#576)", () => {
  const gone = "A field that is no longer on the site";
  const ownerNote: Note = { id: "note_owner", body: "A note typed by the Owner", tone: "yellow" };

  /**
   * Stores a part record, as a record left before a reload holds it, and
   * opens the editor on a draft that another tab saved without the story
   * section. It waits until the editor has read the record, then up to one
   * second more for the row.
   */
  async function openWithoutSection(
    workspaceId: string,
    prop: string,
    value: string,
    baseValue: string,
  ): Promise<HTMLElement> {
    await clearContentEditorOutbox(workspaceId);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [{ path: `${storyId}.props.${prop}`, value, baseValue, part: true } as never],
    });
    route = fakeRevisionsRoute(withStory());
    const revision = route.saveElsewhere(installedSiteDefinition);
    const host = open(workspaceId, route.stored(), revision);
    await enterEditMode(host);
    await waitFor(() => recoveryEnded(host), "the end of the recovery");
    await settle(() => rowNamed(host, gone) !== undefined, 1_000);
    return host;
  }

  /** The row's name, its sentence and its button, as the Owner reads them. */
  function rowText(row: HTMLElement): string {
    return [...row.children].map((part) => part.textContent?.replace(/\s+/gu, " ").trim() ?? "").join(" | ");
  }

  it("shows the names of the Owner's notes, and no stored JSON", async () => {
    const workspaceId = "workspace_gone_section_notes";
    const host = await openWithoutSection(
      workspaceId,
      "notes",
      JSON.stringify([spaceNote, ownerNote]),
      JSON.stringify([spaceNote]),
    );

    const row = rowNamed(host, gone);
    expect(row, "a row for the notes of the removed section").toBeDefined();
    expect(rowText(row!), "the notes row's whole text").toBe(
      `${gone} | This field no longer exists. Your unsaved value: ${spaceNote.body}, ${ownerNote.body} | I’ve copied this value`,
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows no value for a choice, and the button says OK", async () => {
    const workspaceId = "workspace_gone_section_paper";
    const host = await openWithoutSection(workspaceId, "notes.note_space.tone", "yellow", "green");

    const row = rowNamed(host, gone);
    expect(row, "a row for the paper of the removed section").toBeDefined();
    expect(rowText(row!), "the paper row's whole text").toBe(`${gone} | This field no longer exists. | OK`);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows no value for notes that have no text, and the button says OK", async () => {
    const workspaceId = "workspace_gone_section_empty_notes";
    const host = await openWithoutSection(
      workspaceId,
      "notes",
      JSON.stringify([{ ...spaceNote, body: "" }]),
      JSON.stringify([spaceNote]),
    );

    const row = rowNamed(host, gone);
    expect(row, "a row for the empty notes of the removed section").toBeDefined();
    expect(rowText(row!), "the empty notes row's whole text").toBe(`${gone} | This field no longer exists. | OK`);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the Owner's photo as a picture, and no path", async () => {
    const workspaceId = "workspace_gone_section_photo";
    const host = await openWithoutSection(workspaceId, "imageSrc", chosenPhoto, startPhoto);

    const row = rowNamed(host, gone);
    expect(row, "a row for the photo of the removed section").toBeDefined();
    expect(rowText(row!), "the photo row's whole text").toBe(
      `${gone} | This field no longer exists. Your unsaved value: | I’ve copied this value`,
    );
    expect(rowPictures(row!), "the Owner's photo in the row").toEqual([{ src: chosenPhoto, alt: "Your photo" }]);
    await clearContentEditorOutbox(workspaceId);
  });
});
