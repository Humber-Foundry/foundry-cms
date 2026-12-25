import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  clearTranslation,
  findPageByCompositionSlotId,
  homePage,
  isSiteDefinitionWithPageComponents,
  pruneTranslations,
  type PageComposition,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  outboxRecordEdits,
} from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";

/**
 * Issue #547 in a real browser: another tab's save changes a registered
 * section's photo and the order of its notes. This test checks that the
 * canvas draws both changes after the save merges into this tab's draft.
 * It also checks that this tab's next save keeps both changes.
 *
 * This tab has unsaved typing in the same section when the other tab's save
 * arrives. The typing keeps the caret, so nothing is sent before the merge.
 *
 * The second test swaps the roles. This tab changes a note's paper
 * and the note order with the side panel's controls, and its save waits at
 * the route. Another tab saves the story's body. This tab must keep its own
 * paper and order, show the other tab's body, and send its paper and order
 * again in the next save.
 *
 * The last two tests remove a different note in each tab, from a story
 * with two notes. Together the two removals leave no note, which the save
 * refuses. This tab must show the conflict, keep its own note on the
 * canvas, and send no save. Typing in a canvas text that is not in the
 * draft yet must be in the draft after the conflict locks it (#462).
 *
 * Another tab's save reaches the editor as a newer revision head, the way
 * the dashboard passes it in (as in the #427 browser test). The save route
 * is a small fake in this file. It applies a save body with the same
 * site-definition functions the real save command uses.
 */

declare module "vitest/browser" {
  interface BrowserCommands {
    dragByMouse(selector: string, fromIndex: number, toIndex: number): Promise<void>;
  }
}

const registry = installedPageComponentRegistry;
const heroTitle = "section_hero.title";
const story = "section_story";
const storyTitle = `${story}.props.title`;
const storyBody = `${story}.props.body`;
const startPhoto = "/foundry-workshop.svg";
const otherTabPhoto = "/foundry-gathering.svg";

const startNotes = [
  { id: "note_space", body: "the space between people", tone: "green" },
  { id: "note_words", body: "the words we use", tone: "periwinkle" },
  { id: "note_shifts", body: "small shifts in understanding", tone: "yellow" },
] as const;
const startNoteOrder = startNotes.map((note) => note.body);
const otherTabNoteOrder = [...startNoteOrder].reverse();
const otherTabNoteIds = startNotes.map((note) => note.id).reverse();

type SaveBody = Readonly<{
  workspaceId: string;
  baseRevision?: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
  clearedTranslations?: ReadonlyArray<TranslationClear>;
}>;

/** The installed site with an attention story after the hero. */
function withStory(site: SiteDefinition): SiteDefinition {
  const section = {
    id: story,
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
      notes: startNotes,
      quote: "That is not accidental.",
      imageSrc: startPhoto,
      imageAlt: "A presenter writing on a whiteboard.",
    },
  } as unknown as SiteDefinition["pages"][number]["sections"][number];
  const home = homePage(site);
  return {
    ...site,
    pages: site.pages.map((candidate) =>
      candidate.id === home.id
        ? {
            ...candidate,
            sections: [candidate.sections[0]!, section, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
}

/** The props of the story section, or undefined when it is not there. */
function storyProps(definition: SiteDefinition): Record<string, unknown> | undefined {
  const section = homePage(definition).sections.find(({ id }) => id === story);
  return section?.type === "registered"
    ? (section.props as Record<string, unknown>)
    : undefined;
}

/** The draft with the story's props changed by `change`. */
function withStoryProps(
  definition: SiteDefinition,
  change: (props: Record<string, unknown>) => Record<string, unknown>,
): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === story && section.type === "registered"
          ? { ...section, props: change(section.props as Record<string, unknown>) as never }
          : section,
      ),
    })),
  };
}

/** The draft as another tab saves it: the new photo, and the notes reversed. */
function otherTabDraft(definition: SiteDefinition): SiteDefinition {
  return withStoryProps(definition, (props) => ({
    ...props,
    imageSrc: otherTabPhoto,
    notes: [...(props.notes as ReadonlyArray<unknown>)].reverse(),
  }));
}

/**
 * The story's props in each sent save body, in the order the bodies were
 * sent. A save body holds field edits, and a whole page in its composition
 * when a registered section on that page changed. So the story's photo and
 * notes are in the composition. A body without the story adds nothing.
 */
function sentStoryProps(bodies: ReadonlyArray<SaveBody>): Array<Record<string, unknown>> {
  return bodies.flatMap((body) =>
    (body.compositions ?? []).flatMap((composition) =>
      composition.components.flatMap((section) =>
        section.id === story && section.type === "registered"
          ? [section.props as Record<string, unknown>]
          : [],
      ),
    ),
  );
}

/** The photo values that the sent save bodies give the story as field edits. */
function sentPhotoEdits(bodies: ReadonlyArray<SaveBody>): unknown[] {
  return bodies.flatMap((body) =>
    body.edits
      .filter((edit) => edit.path === `${story}.props.imageSrc`)
      .map((edit) => edit.value),
  );
}

/** The note ids in one story's props, in their order. */
function noteIds(props: Record<string, unknown>): string[] {
  const notes = (props.notes ?? []) as ReadonlyArray<{ id?: string }>;
  return notes.map((note) => note.id ?? "");
}

/**
 * Applies one save body to a draft, in the order the real save command
 * does: compositions, then pruning, then cleared translations, then field
 * edits. It gives the errors when the body is refused.
 */
function applySave(
  definition: SiteDefinition,
  body: SaveBody,
): { ok: true; definition: SiteDefinition } | { ok: false; errors: unknown } {
  let next = definition;
  for (const composition of body.compositions ?? []) {
    const target = findPageByCompositionSlotId(next, composition.slotId)!;
    const composed = applyPageComposition(next, target, composition, registry);
    if (!composed.ok) return { ok: false, errors: composed.errors };
    next = composed.definition;
  }
  if ((body.compositions ?? []).length > 0) {
    next = pruneTranslations(next, registry);
  }
  for (const { language, path } of body.clearedTranslations ?? []) {
    next = clearTranslation(next, language, path);
  }
  const edited = applySiteDefinitionEdits(
    next,
    body.edits,
    (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
    registry,
  );
  return edited.ok
    ? { ok: true, definition: edited.definition }
    : { ok: false, errors: edited.errors };
}

function revisionOf(workspaceId: string, definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `registered-merge-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-registered-merge",
      productionBase: "published-registered-merge",
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    createdBy: "membership-registered-merge",
  };
}

/**
 * A fake save route. It keeps one stored draft and applies each save body.
 * A save from another revision than the stored one is refused as the real
 * route refuses it: 409 revision_conflict, with the current revision.
 */
function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
  const bodies: SaveBody[] = [];
  // While a hold is on, a save waits at the route before the route reads
  // it, as a slow request does. It is read when the hold is released.
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  let heldSaves = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/foundry-cms/publications")) {
        return Response.json({ publication: null });
      }
      if (
        url.endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ) {
        const body = JSON.parse(init.body) as SaveBody & { operation?: string };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        bodies.push(body);
        if (hold !== null) {
          heldSaves += 1;
          await hold;
        }
        if (body.baseRevision !== undefined && body.baseRevision !== revision) {
          return Response.json(
            { error: "revision_conflict", currentRevision: revision },
            { status: 409 },
          );
        }
        const saved = applySave(stored, body);
        if (!saved.ok) {
          return Response.json({ fields: saved.errors }, { status: 422 });
        }
        stored = saved.definition;
        revision += 1;
        return Response.json({
          ...revisionOf(body.workspaceId, stored, revision),
          previewUrl: "/preview/registered-merge",
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return {
    stored: () => stored,
    /** Every save body the route has received, in order. */
    bodies: () => bodies,
    /** Another tab saves: the stored draft moves on by one revision. */
    saveElsewhere(next: SiteDefinition): number {
      stored = next;
      revision += 1;
      return revision;
    },
    /** From now on, each save waits at the route until `releaseSaves`. */
    holdSaves(): void {
      hold = new Promise((resolve) => {
        release = resolve;
      });
    },
    /** The number of saves that have waited at the route. */
    heldSaves: () => heldSaves,
    /** The waiting saves are read now, and later saves do not wait. */
    releaseSaves(): void {
      hold = null;
      release();
    },
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];
type Editor = ReturnType<typeof mount>;

/**
 * Mounts the editor in English, on revision 2. `receive` passes in a newer
 * revision head, as the dashboard does when another tab saves.
 */
function mount(workspaceId: string, definition: SiteDefinition) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    csrfToken: "csrf-registered-merge-test",
    initialRevision: revisionOf(workspaceId, definition, 2) as never,
    initialPreviewUrl: "/preview/registered-merge",
    activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
    heading: "Pages",
    fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
    showComposition: true,
    selectedPageId: homePage(definition).id,
    pages: listEditorPages(definition),
    initialStale: false,
  };
  flushSync(() => root.render(createElement(ContentEditor, props)));
  mounted.push({ host, root });
  return {
    host,
    receive(next: SiteDefinition, revision: number) {
      flushSync(() =>
        root.render(
          createElement(ContentEditor, {
            ...props,
            revisionHead: revisionOf(workspaceId, next, revision) as never,
          }),
        ),
      );
    },
  };
}

/** Tries `check` for the usual wait. It gives true when the check passed. */
async function becomes(check: () => boolean): Promise<boolean> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  return check();
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  if (!(await becomes(check))) throw new Error(`timed out waiting for ${what}`);
}

function canvasOf(host: HTMLElement): Document | null | undefined {
  return host.querySelector("iframe")?.contentDocument;
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(
      `[data-field-path="${fieldPath}"][data-inline-edit]`,
    ) ?? null
  );
}

/** The story's photo on the canvas: its src, or null when no photo shows. */
function canvasPhoto(host: HTMLElement): string | null {
  return (
    canvasOf(host)?.getElementById(story)?.querySelector("figure img")?.getAttribute("src") ??
    null
  );
}

/** The story's note texts on the canvas, in their order. */
function canvasNoteOrder(host: HTMLElement): string[] {
  return [
    ...(canvasOf(host)?.getElementById(story)?.querySelectorAll<HTMLElement>(
      ".lh-attention li",
    ) ?? []),
  ].map((note) => note.textContent?.trim() ?? "");
}

/** The paper of each story note on the canvas, by the note's text. */
function canvasNotePapers(host: HTMLElement): Record<string, string | undefined> {
  return Object.fromEntries(
    [
      ...(canvasOf(host)?.getElementById(story)?.querySelectorAll<HTMLElement>(
        ".lh-attention li",
      ) ?? []),
    ].map((note) => [note.textContent?.trim() ?? "", note.dataset.tone]),
  );
}

/** The handles of the story's notes in the side panel, in their order. */
const noteHandles = '[class*="ArrayFieldItem-summary"]';

function noteHandlesOf(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(noteHandles)];
}

/**
 * The "Note paper" select of the open note in the side panel. Only that
 * select offers the "Second paper" label. It is found by the label, because
 * the side panel writes each option's value in its own form.
 */
function notePaperSelect(host: HTMLElement): HTMLSelectElement | undefined {
  return [...host.querySelectorAll<HTMLSelectElement>("select")].find((select) =>
    [...select.options].some((option) => option.label === "Second paper"),
  );
}

/** The paper of one note in a story's props. */
function paperOf(props: Record<string, unknown>, id: string): string | undefined {
  const notes = (props.notes ?? []) as ReadonlyArray<{ id?: string; tone?: string }>;
  return notes.find((note) => note.id === id)?.tone;
}

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit, "the Edit button").toBeDefined();
  await userEvent.click(edit!);
  await waitFor(() => canvasText(host, heroTitle) !== null, "the hero title");
}

/**
 * Puts the caret in a canvas text and types `typed` in place of its text,
 * the way the owner does. The text keeps the focus, so nothing is sent yet.
 */
function typeWithoutLeaving(host: HTMLElement, fieldPath: string, typed: string): HTMLElement {
  const target = canvasText(host, fieldPath);
  expect(target, `the canvas text ${fieldPath}`).not.toBeNull();
  target!.focus();
  target!.textContent = typed;
  // Typing sends an input event; setting the text directly does not.
  target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  target!.ownerDocument.getSelection()!.collapse(target!.firstChild, typed.length);
  return target!;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    while (mounted.length > 0) {
      const entry = mounted.pop()!;
      flushSync(() => entry.root.unmount());
      entry.host.remove();
    }
    await waitForSavesInFlight();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("a registered section after another tab's save (#547)", () => {
  it("draws the other tab's photo and note order, and the next save keeps them", async () => {
    const workspaceId = "workspace_registered_merge_photo_notes";
    await clearContentEditorOutbox(workspaceId);
    try {
      const start = withStory(installedSiteDefinition);
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start);
      await enterEditMode(editor.host);
      await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title");
      expect(canvasPhoto(editor.host)).toBe(startPhoto);
      expect(canvasNoteOrder(editor.host)).toEqual(startNoteOrder);

      // This tab types a new story title and keeps the caret in it.
      const typing = typeWithoutLeaving(editor.host, storyTitle, "A title being typed");

      // Another tab saves the new photo and the notes in reverse order.
      const elsewhere = otherTabDraft(route.stored());
      const otherRevision = route.saveElsewhere(elsewhere);
      editor.receive(elsewhere, otherRevision);

      // The wait ends early when both show. The checks after it name what
      // did not show.
      await becomes(
        () =>
          canvasPhoto(editor.host) === otherTabPhoto &&
          JSON.stringify(canvasNoteOrder(editor.host)) === JSON.stringify(otherTabNoteOrder),
      );
      expect(canvasPhoto(editor.host), "the canvas shows the other tab's photo").toBe(
        otherTabPhoto,
      );
      expect(canvasNoteOrder(editor.host), "the canvas shows the other tab's note order").toEqual(
        otherTabNoteOrder,
      );
      expect(typing.textContent, "the typed title stays on the canvas").toBe(
        "A title being typed",
      );
      expect(route.bodies(), "no save is sent while the caret is in the title").toEqual([]);

      // The owner leaves the title, and its save lands before the body is
      // typed. A person cannot leave one text and type in the next in the
      // same moment. When the test does both in one step, the one save holds
      // the typed body with the old title.
      typing.blur();
      await waitFor(
        () => storyProps(route.stored())?.title === "A title being typed",
        "the typed title to be saved",
      );

      // This tab changes the story body, and leaves it.
      const body = typeWithoutLeaving(editor.host, storyBody, "A body typed after the merge");
      body.blur();
      await waitFor(
        () =>
          storyProps(route.stored())?.body === "A body typed after the merge" &&
          storyProps(route.stored())?.title === "A title being typed",
        "the typed title and body to be saved",
      );

      // The checks read the photo and the notes from the save bodies this
      // tab sent, not from a stored draft. Each body that holds the story
      // must hold the other tab's photo and note order.
      const sent = route.bodies();
      expect(sent.length, "this tab sent a save").toBeGreaterThan(0);
      expect(sent[0]!.baseRevision, "the first save is on the other tab's revision").toBe(
        otherRevision,
      );
      const sentStories = sentStoryProps(sent);
      expect(sentStories.length, "a sent save body holds the story section").toBeGreaterThan(0);
      expect(
        sentStories.map((props) => props.imageSrc),
        "the sent save body holds the other tab's photo",
      ).toEqual(sentStories.map(() => otherTabPhoto));
      expect(
        sentStories.map(noteIds),
        "the sent save body holds the other tab's note order",
      ).toEqual(sentStories.map(() => otherTabNoteIds));
      expect(
        sentPhotoEdits(sent).filter((value) => value !== otherTabPhoto),
        "no sent field edit gives the story another photo",
      ).toEqual([]);

      // The route's stored draft after the last save holds the other tab's
      // photo and note order, and the typed title.
      const stored = storyProps(route.stored());
      expect(stored?.imageSrc, "the stored draft holds the other tab's photo").toBe(
        otherTabPhoto,
      );
      expect(noteIds(stored ?? {}), "the stored draft holds the other tab's note order").toEqual(
        otherTabNoteIds,
      );
      expect(stored?.title, "the stored draft holds the typed title").toBe("A title being typed");
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The roles swapped: this tab's change is not a text, and it is not
  // saved yet when another tab saves a text of the same section. The merge
  // before #547 took the other tab's section whole and wrote only this
  // tab's texts onto it, so it lost this tab's note paper and note order.
  it("keeps this tab's unsaved note paper and note order after another tab's save", async () => {
    const workspaceId = "workspace_registered_merge_own_notes";
    const spaceNote = startNotes[0];
    const thisTabNoteOrder = [startNoteOrder[1], startNoteOrder[0], startNoteOrder[2]];
    const thisTabNoteIds = [startNotes[1].id, startNotes[0].id, startNotes[2].id];
    const otherTabBody = "A body saved in another tab";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    const route = fakeRevisionsRoute(start);
    try {
      const editor = mount(workspaceId, start);
      await enterEditMode(editor.host);
      await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title");

      // A click on the story selects it, so its notes show in the side panel.
      await userEvent.click(canvasText(editor.host, storyTitle)!);
      await waitFor(() => noteHandlesOf(editor.host).length === 3, "the notes in the side panel");

      // From now on this tab's saves wait at the route, so its changes stay
      // unsaved in the draft.
      route.holdSaves();

      // This tab gives the first note the third paper, with the select in
      // the side panel. The wait ends when the canvas draws it and its save
      // waits at the route.
      await userEvent.click(noteHandlesOf(editor.host)[0]!);
      await waitFor(() => notePaperSelect(editor.host) !== undefined, "the note paper select");
      await userEvent.selectOptions(notePaperSelect(editor.host)!, "Third paper");
      await waitFor(
        () => canvasNotePapers(editor.host)[spaceNote.body] === "yellow",
        "this tab's note paper in the draft",
      );
      await waitFor(() => route.heldSaves() === 1, "this tab's save to wait at the route");
      // Fold the note again, and wait until it has folded. The drag measures
      // the handles, so they must not move while it starts.
      await userEvent.click(noteHandlesOf(editor.host)[0]!);
      await waitFor(() => notePaperSelect(editor.host) === undefined, "the note to fold");

      // Then this tab drags the first note below the second, by its handle
      // in the side panel, with the mouse. A save is running, so this change
      // is not sent yet.
      await commands.dragByMouse(noteHandles, 0, 1);
      await waitFor(
        () =>
          JSON.stringify(canvasNoteOrder(editor.host)) === JSON.stringify(thisTabNoteOrder),
        "this tab's note order in the draft",
      );

      // Another tab saves a new story body, and its revision reaches this
      // tab. Then this tab's waiting save is read. It is from an older
      // revision, so the route refuses it.
      const elsewhere = withStoryProps(route.stored(), (props) => ({
        ...props,
        body: otherTabBody,
      }));
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      route.releaseSaves();

      // The merge draws the other tab's body, this tab's paper and this
      // tab's order in the same step. So the test waits for the body only,
      // and the checks read the paper and the order at once. A long wait for
      // all three runs out of test time when the merge has lost them.
      await waitFor(
        () => canvasText(editor.host, storyBody)?.textContent === otherTabBody,
        "the other tab's body on the canvas",
      );
      expect(
        canvasNotePapers(editor.host)[spaceNote.body],
        "the canvas shows this tab's note paper",
      ).toBe("yellow");
      expect(canvasNoteOrder(editor.host), "the canvas shows this tab's note order").toEqual(
        thisTabNoteOrder,
      );
      expect(
        canvasText(editor.host, storyBody)?.textContent,
        "the canvas shows the other tab's body",
      ).toBe(otherTabBody);

      // A wait for the next save after the refused one. It ends early when
      // that save is sent; the check after it names a save that was not
      // sent. Its story is read from the body as sent.
      await becomes(() => sentStoryProps(route.bodies().slice(1)).length > 0);
      const next = sentStoryProps(route.bodies().slice(1))[0];
      expect(
        next === undefined
          ? undefined
          : { paper: paperOf(next, spaceNote.id), notes: noteIds(next) },
        "the next sent save body holds this tab's note paper and note order",
      ).toEqual({ paper: "yellow", notes: thisTabNoteIds });
    } finally {
      route.releaseSaves();
      await clearContentEditorOutbox(workspaceId);
    }
  });
});

describe("two removals that leave a list with too few notes (#547)", () => {
  const twoNotes = startNotes.slice(0, 2);
  const [thisTabRemoves, otherTabRemoves] = twoNotes as unknown as [
    (typeof startNotes)[number],
    (typeof startNotes)[number],
  ];
  const conflictShown = (host: HTMLElement) =>
    host.querySelector(".editor-publication-note")?.textContent ===
    "Something you have not saved was changed elsewhere.";

  /** The "Delete" buttons of the story's notes in the side panel, in order. */
  function noteDeleteButtons(host: HTMLElement): HTMLButtonElement[] {
    return [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[class*="ArrayFieldItem"] button[title="Delete"]',
      ),
    ];
  }

  /** The editor on a story with two notes, and its save route. */
  function openTwoNotes(workspaceId: string) {
    const start = withStoryProps(withStory(installedSiteDefinition), (props) => ({
      ...props,
      notes: twoNotes,
    }));
    const route = fakeRevisionsRoute(start);
    return { route, editor: mount(workspaceId, start) };
  }

  /**
   * This tab's saves wait at the route, and this tab removes the first note
   * with its "Delete" button.
   */
  async function removeOneNote(route: ReturnType<typeof fakeRevisionsRoute>, editor: Editor) {
    await enterEditMode(editor.host);
    await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title");
    await userEvent.click(canvasText(editor.host, storyTitle)!);
    await waitFor(() => noteHandlesOf(editor.host).length === 2, "the notes in the side panel");
    route.holdSaves();
    await waitFor(() => noteDeleteButtons(editor.host).length === 2, "the Delete buttons");
    await userEvent.click(noteDeleteButtons(editor.host)[0]!);
    await waitFor(
      () =>
        JSON.stringify(canvasNoteOrder(editor.host)) ===
        JSON.stringify([otherTabRemoves.body]),
      "this tab's removal in the draft",
    );
    await waitFor(() => route.heldSaves() === 1, "this tab's save to wait at the route");
  }

  /** Another tab saves the story without the second note. */
  function otherTabSaves(route: ReturnType<typeof fakeRevisionsRoute>, editor: Editor) {
    const elsewhere = withStoryProps(route.stored(), (props) => ({
      ...props,
      notes: (props.notes as ReadonlyArray<{ id: string }>).filter(
        (note) => note.id !== otherTabRemoves.id,
      ),
    }));
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    route.releaseSaves();
  }

  // The autosave waits 250 ms after an edit, and a retry 500 ms. A save
  // the editor would still send starts within this time.
  const autosaveTime = () => new Promise((resolve) => window.setTimeout(resolve, 1500));

  it("shows the conflict, keeps this tab's note on the canvas, and sends no save", async () => {
    const workspaceId = "workspace_registered_merge_too_few_notes";
    await clearContentEditorOutbox(workspaceId);
    const { route, editor } = openTwoNotes(workspaceId);
    try {
      await removeOneNote(route, editor);
      otherTabSaves(route, editor);

      await waitFor(() => conflictShown(editor.host), "the conflict message");
      expect(canvasNoteOrder(editor.host), "the canvas shows this tab's note").toEqual([
        otherTabRemoves.body,
      ]);
      await autosaveTime();
      expect(
        route.bodies().length,
        "no save is sent after the other tab's save; only the refused waiting save was",
      ).toBe(1);
    } finally {
      route.releaseSaves();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  it("keeps typing that is not in the draft yet when the conflict locks the text", async () => {
    const workspaceId = "workspace_registered_merge_too_few_notes_typing";
    await clearContentEditorOutbox(workspaceId);
    const { route, editor } = openTwoNotes(workspaceId);
    try {
      await removeOneNote(route, editor);
      const typed = "A title typed before the conflict";
      typeWithoutLeaving(editor.host, storyTitle, typed);
      otherTabSaves(route, editor);

      await waitFor(() => conflictShown(editor.host), "the conflict message");
      expect(canvasText(editor.host, storyTitle)?.textContent, "the typing on the canvas").toBe(
        typed,
      );
      const records = await listContentEditorOutboxRecords(workspaceId);
      expect(
        JSON.stringify(records.map((record) => outboxRecordEdits(record))),
        "the recovery record, made from the draft, holds the typing",
      ).toContain(typed);
    } finally {
      route.releaseSaves();
      await clearContentEditorOutbox(workspaceId);
    }
  });
});
