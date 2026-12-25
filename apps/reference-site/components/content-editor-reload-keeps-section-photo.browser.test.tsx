import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  writeContentEditorOutbox,
} from "../src/content-editor-outbox";
import { clearStaleEdits, draftRecoveryEdits, preserveStaleEdits } from "../src/content-editor-recovery";
import { listEditorPages } from "../src/editor-page-selection";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  waitFor,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #576: the Owner changes only the photo of a registered section, and
 * the page is loaded again before the save is answered. The photo must still
 * be the one the Owner chose.
 *
 * The same holds for the other props of the section: a note's paper, the
 * order of the notes, and a new note. Other tests here read a record that a
 * closed tab stored, and a "Reload latest" record.
 */

const storyId = "section_story";
const storyTitle = `${storyId}.props.title`;
const startPhoto = "/foundry-workshop.svg";
const chosenPhoto = "/foundry-gathering.svg";
const alreadyInDraft = "Your last unsaved edits were already in this draft.";

declare module "vitest/browser" {
  interface BrowserCommands {
    dragByMouse(selector: string, fromIndex: number, toIndex: number): Promise<void>;
  }
}

type Note = Readonly<{ id?: string; body: string; tone: string }>;

const spaceNote: Note = { id: "note_space", body: "the space between people", tone: "green" };

/**
 * The installed site with a registered story section that draws a photo.
 * Without `notes` and `imageSrc` the section has one note and the start
 * photo.
 */
function withStory(
  site: SiteDefinition,
  notes: ReadonlyArray<Note> = [spaceNote],
  imageSrc: string = startPhoto,
): SiteDefinition {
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

/**
 * Opens the editor on the home page, as the dashboard does after a load.
 * `revision` is the revision of `definition` (2 when it is not given).
 * `staleRecovery` names a "Reload latest" record, as the dashboard address
 * does for a fresh workspace.
 */
function open(
  workspaceId: string,
  definition: SiteDefinition,
  {
    revision = 2,
    staleRecovery,
  }: Readonly<{
    revision?: number;
    staleRecovery?: Readonly<{ id: string; sourceWorkspaceId: string }>;
  }> = {},
): HTMLElement {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  flushSync(() =>
    root.render(
      createElement(ContentEditor, {
        csrfToken: "csrf-reload-photo",
        initialRevision: {
          workspaceId,
          revision,
          definition,
          inputs: {
            contentHash: `reload-photo-hash-${revision}`,
            schemaVersion: "1.8.0",
            rendererVersion: "renderer-reload-photo",
            productionBase: "published-reload-photo",
          },
          createdAt: "2026-12-25T00:00:00.000Z",
          createdBy: "membership-reload-photo",
        } as never,
        initialPreviewUrl: "/preview/reload-photo",
        activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
        heading: "Pages",
        fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
        showComposition: true,
        selectedPageId: homePage(definition).id,
        pages: listEditorPages(definition),
        initialStale: false,
        siteImages: [
          { src: startPhoto, name: "foundry-workshop.svg" },
          { src: chosenPhoto, name: "foundry-gathering.svg" },
        ],
        ...(staleRecovery === undefined ? {} : { staleRecovery }),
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

/** The "Change photo" controls on the canvas. Their text is an icon, then "Change photo". */
function photoControls(host: HTMLElement): HTMLButtonElement[] {
  return [...(canvasOf(host)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
    (button) => button.textContent?.trim().endsWith("Change photo") === true,
  );
}

/** The props of the story section on a draft's home page. */
function storyProps(definition: SiteDefinition): Readonly<Record<string, unknown>> | undefined {
  const section = homePage(definition).sections.find(({ id }) => id === storyId);
  return section?.type === "registered" ? section.props : undefined;
}

/** The draft with the story section's props changed. */
function withStoryProps(definition: SiteDefinition, props: Readonly<Record<string, unknown>>): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === storyId && section.type === "registered"
          ? { ...section, props: { ...section.props, ...props } }
          : section,
      ),
    })),
  } as unknown as SiteDefinition;
}

/** The notes the story section draws on the canvas, in order: text and paper. */
function canvasNotes(host: HTMLElement): Array<Readonly<{ body: string; tone: string | null }>> {
  return [
    ...(canvasOf(host)?.querySelectorAll<HTMLElement>(`[data-puck-component="${storyId}"] .lh-attention li`) ?? []),
  ].map((note) => ({ body: note.textContent?.trim() ?? "", tone: note.getAttribute("data-tone") }));
}

/** The story's title as the canvas draws it. */
function canvasTitle(host: HTMLElement): HTMLElement | null {
  return canvasOf(host)?.querySelector<HTMLElement>(`[data-field-path="${storyTitle}"][data-inline-edit]`) ?? null;
}

/**
 * Records the key of every save that reaches the revisions route, in order.
 * It wraps the route's own fetch, so the route still answers each save.
 */
function recordSaveKeys(): string[] {
  const keys: string[] = [];
  const routeFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input).endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string" &&
        (JSON.parse(init.body) as { operation?: string }).operation === undefined
      ) {
        keys.push(new Headers(init.headers).get("idempotency-key") ?? "");
      }
      return routeFetch(input, init);
    }),
  );
  return keys;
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

/**
 * Whether the editor has read the stored record: it says the edits were
 * already in the draft, or that it recovered them, or it lists a row to
 * resolve.
 */
function recoveryEnded(host: HTMLElement): boolean {
  const text = host.textContent ?? "";
  return (
    text.includes(alreadyInDraft) ||
    text.includes("Unsaved browser edits were") ||
    host.querySelector(".editor-recovery-conflicts") !== null
  );
}

/** Whether a recovery row says that a field no longer exists. */
function saysFieldIsGone(host: HTMLElement): boolean {
  return host.querySelector(".editor-recovery-conflicts")?.textContent?.includes("This field no longer exists") === true;
}

/** Selects the story section with a click on its title, and waits for its notes in the side panel. */
async function selectStory(host: HTMLElement): Promise<void> {
  await waitFor(() => canvasTitle(host) !== null, "the story on the canvas");
  await userEvent.click(canvasTitle(host)!);
  await waitFor(() => noteSummaries(host).length > 0, "the story's notes in the side panel");
}

const noteSummarySelector = '.editor-side [class*="ArrayFieldItem-summary"]';

/** The summary buttons of the notes in the side panel, in order. */
function noteSummaries(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(noteSummarySelector)];
}

/** Opens a note in the side panel and returns its open item, which holds its fields. */
async function openNote(host: HTMLElement, index: number): Promise<HTMLElement> {
  const summary = noteSummaries(host)[index];
  if (summary === undefined) throw new Error(`no note ${index} in the side panel`);
  const item = () => summary.closest<HTMLElement>('[class*="ArrayFieldItem--isExpanded"]');
  if (item() === null) {
    summary.scrollIntoView({ block: "center" });
    await userEvent.click(summary);
  }
  await waitFor(() => item()?.querySelector("select, textarea") != null, `the fields of note ${index}`);
  return item()!;
}

/** Selects the story and picks the second built-in photo with "Change photo". */
async function choosePhoto(host: HTMLElement): Promise<void> {
  await waitFor(() => photoControls(host).length === 1, "the Change photo control");
  await userEvent.click(photoControls(host)[0]!);
  const chosenTile = () =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button.media-gallery-tile-site")].find(
      (button) => button.textContent?.includes("foundry-gathering.svg") === true,
    );
  await waitFor(() => chosenTile() !== undefined, "the built-in photo in the picker");
  await userEvent.click(chosenTile()!);
  const use = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
    (button) => button.textContent === "Use this photo",
  );
  expect(use, "the Use this photo button").toBeDefined();
  await userEvent.click(use!);
  await waitFor(() => storyPhoto(host) === chosenPhoto, "the chosen photo on the canvas");
}

/**
 * Closes the editor and opens it again on the stored draft, as a reload
 * does. It waits until the editor has read the stored record, then up to
 * one second more for `done`.
 */
async function reload(
  workspaceId: string,
  definition: SiteDefinition,
  done: (host: HTMLElement) => boolean,
  options?: Parameters<typeof open>[2],
): Promise<HTMLElement> {
  await closeAll();
  const host = open(workspaceId, definition, options);
  await enterEditMode(host);
  await waitFor(() => storyPhoto(host) !== null, "the story's photo after the reload");
  await waitFor(() => recoveryEnded(host) || done(host), "the end of the recovery");
  await settle(() => done(host), 1_000);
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

describe("a section photo changed before a reload (#576)", () => {
  it("shows the Owner's photo after the editor is loaded again while the save waits", async () => {
    const workspaceId = "workspace_reload_keeps_section_photo";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const saveKeys = recordSaveKeys();
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await waitFor(
      () => (canvasOf(first)?.querySelector(`[data-field-path="${storyTitle}"][data-inline-edit]`) ?? null) !== null,
      "the story on the canvas",
    );
    expect(storyPhoto(first), "the photo before the change").toBe(startPhoto);

    // The Owner selects the story and picks another photo. Its save waits.
    route.holdAnswers();
    await userEvent.click(
      canvasOf(first)!.querySelector<HTMLElement>(`[data-field-path="${storyTitle}"][data-inline-edit]`)!,
    );
    await waitFor(() => photoControls(first).length === 1, "the Change photo control");
    await userEvent.click(photoControls(first)[0]!);
    const chosenTile = () =>
      [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button.media-gallery-tile-site")].find(
        (button) => button.textContent?.includes("foundry-gathering.svg") === true,
      );
    await waitFor(() => chosenTile() !== undefined, "the built-in photo in the picker");
    const tile = chosenTile()!;
    await userEvent.click(tile);
    const use = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
      (button) => button.textContent === "Use this photo",
    );
    expect(use, "the Use this photo button").toBeDefined();
    await userEvent.click(use!);
    await waitFor(() => storyPhoto(first) === chosenPhoto, "the chosen photo on the canvas");
    await waitFor(() => route!.bodies().length > 0, "the held save");

    // The page is loaded again on the stored draft, which does not have the
    // photo yet.
    await closeAll();
    const heldKey = saveKeys[0];
    const sentBeforeReload = saveKeys.length;
    const again = open(workspaceId, route.stored());
    await enterEditMode(again);
    await waitFor(() => storyPhoto(again) !== null, "the story's photo after the reload");
    await waitFor(
      () => again.textContent?.includes(alreadyInDraft) === true || storyPhoto(again) === chosenPhoto,
      "the end of the recovery",
    );
    const said = again.textContent?.includes(alreadyInDraft) === true;

    expect(storyPhoto(again), `the photo after the reload (the page says "${alreadyInDraft}": ${said})`).toBe(
      chosenPhoto,
    );

    // The held save is sent again, unchanged, under its own key. When its
    // answer comes, the draft is saved with the chosen photo.
    await settle(() => saveKeys.length > sentBeforeReload, 2_000);
    expect(heldKey, "the key of the held save").toBeDefined();
    expect(saveKeys[sentBeforeReload], "the held save is sent again under its own key").toBe(heldKey);
    route.release();
    await settle(() => editorStatus(again) === "saved", 3_000);
    expect(editorStatus(again), "the saved status").toBe("saved");
    expect(storyProps(route.stored())?.imageSrc, "the photo in the stored draft").toBe(chosenPhoto);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("other props of a section changed before a reload (#576)", () => {
  it("keeps the note paper the Owner chose in the side panel", async () => {
    const workspaceId = "workspace_reload_keeps_note_paper";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await selectStory(first);

    // The Owner gives the first note the third paper. Its save waits.
    route.holdAnswers();
    const note = await openNote(first, 0);
    // The panel names each paper by its label. The stored value is "yellow".
    await userEvent.selectOptions(note.querySelector("select")!, "Third paper");
    await waitFor(() => canvasNotes(first)[0]?.tone === "yellow", "the third paper on the canvas");
    await waitFor(() => route!.bodies().length > 0, "the held save");

    const again = await reload(workspaceId, route.stored(), (host) => canvasNotes(host)[0]?.tone === "yellow");
    expect(canvasNotes(again)[0]?.tone, "the note paper after the reload").toBe("yellow");
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the note order the Owner made in the side panel", async () => {
    const workspaceId = "workspace_reload_keeps_note_order";
    await clearContentEditorOutbox(workspaceId);
    const wordsNote: Note = { id: "note_words", body: "the words we use", tone: "periwinkle" };
    const start = withStory(installedSiteDefinition, [spaceNote, wordsNote]);
    route = fakeRevisionsRoute(start);
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await selectStory(first);
    await waitFor(() => noteSummaries(first).length === 2, "the two notes in the side panel");

    // The Owner drags the first note below the second. Its save waits.
    route.holdAnswers();
    await commands.dragByMouse(noteSummarySelector, 0, 1);
    const moved = [wordsNote.body, spaceNote.body];
    await waitFor(
      () => JSON.stringify(canvasNotes(first).map(({ body }) => body)) === JSON.stringify(moved),
      "the new note order on the canvas",
    );
    await waitFor(() => route!.bodies().length > 0, "the held save");

    const again = await reload(
      workspaceId,
      route.stored(),
      (host) => JSON.stringify(canvasNotes(host).map(({ body }) => body)) === JSON.stringify(moved),
    );
    expect(canvasNotes(again).map(({ body }) => body), "the note order after the reload").toEqual(moved);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a note the Owner added and typed, with no row that says the field no longer exists", async () => {
    const workspaceId = "workspace_reload_keeps_new_note";
    await clearContentEditorOutbox(workspaceId);
    const typed = "A note typed by the Owner";
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await selectStory(first);

    // The Owner adds a note and types its text. The saves wait.
    route.holdAnswers();
    const add = first.querySelector<HTMLButtonElement>('.editor-side [class*="ArrayField-addButton"]');
    expect(add, "the Add item button").not.toBeNull();
    add!.scrollIntoView({ block: "center" });
    // The button has no name, so a pointer click finds it again by its place
    // among the form's buttons. With one note, that place can be the
    // note's disabled Delete button. A click on the element itself does not
    // look it up again.
    add!.click();
    await waitFor(() => noteSummaries(first).length === 2, "the new note in the side panel");
    const note = await openNote(first, 1);
    await userEvent.fill(note.querySelector("textarea")!, typed);
    await waitFor(() => canvasNotes(first).some(({ body }) => body === typed), "the typed note on the canvas");
    await waitFor(() => route!.bodies().length > 0, "the held save");

    const again = await reload(workspaceId, route.stored(), (host) =>
      canvasNotes(host).some(({ body }) => body === typed),
    );
    expect(canvasNotes(again).map(({ body }) => body), "the new note after the reload").toContain(typed);
    expect(saysFieldIsGone(again), "no This field no longer exists row").toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps a typed title and a changed photo that wait in one save", async () => {
    const workspaceId = "workspace_reload_keeps_title_and_photo";
    await clearContentEditorOutbox(workspaceId);
    const typedTitle = "How it works today";
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const first = open(workspaceId, start);
    await enterEditMode(first);
    await waitFor(() => canvasTitle(first) !== null, "the story on the canvas");

    // The Owner types at the end of the story's title on the canvas, leaves
    // it, and then picks another photo. The saves wait.
    route.holdAnswers();
    const title = canvasTitle(first)!;
    title.scrollIntoView({ block: "center" });
    await userEvent.click(title);
    // A click in the canvas frame does not always leave the focus on the
    // text, so the text takes it here, as other canvas tests do.
    if (title.ownerDocument.activeElement !== title) title.focus();
    const selection = title.ownerDocument.getSelection();
    selection?.selectAllChildren(title);
    selection?.collapseToEnd();
    await userEvent.keyboard(" today");
    await waitFor(() => canvasTitle(first)?.textContent?.trim() === typedTitle, "the typed title on the canvas");
    // Leaving the text puts the title into the draft. This test waits until
    // the draft has it and the section has drawn again before "Change
    // photo", so it tests only the reload. A photo picked before that can
    // write the old title back (#581).
    title.blur();
    await waitFor(
      () => route!.sentBodies().some((body) => JSON.stringify(body).includes(typedTitle)),
      "the typed title in the draft",
    );
    const nextFrame = () => new Promise((resolve) => title.ownerDocument.defaultView!.requestAnimationFrame(resolve));
    await nextFrame();
    await nextFrame();
    await choosePhoto(first);
    expect(canvasTitle(first)?.textContent?.trim(), "the typed title after the photo change").toBe(typedTitle);

    const again = await reload(
      workspaceId,
      route.stored(),
      (host) => canvasTitle(host)?.textContent?.trim() === typedTitle && storyPhoto(host) === chosenPhoto,
    );
    expect(canvasTitle(again)?.textContent?.trim(), "the title after the reload").toBe(typedTitle);
    expect(storyPhoto(again), "the photo after the reload").toBe(chosenPhoto);
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("stored records with section props (#576)", () => {
  it("says that the site no longer offers the note paper in a stored record", async () => {
    const workspaceId = "workspace_reload_paper_not_offered";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    // A record stored before an update of the site: the paper it holds is
    // no longer one of the field's options.
    const working = withStoryProps(start, { notes: [{ ...spaceNote, tone: "orange" }] });
    await writeContentEditorOutbox({ workspaceId, baseRevision: 2, edits: draftRecoveryEdits(start, working) });
    const sentence =
      "Not saved in Attention notes 1: Note paper. This site no longer offers the option you chose. The field keeps “First paper”.";
    route = fakeRevisionsRoute(start);

    const again = await reload(workspaceId, start, (host) => host.textContent?.includes(sentence) === true);
    expect(again.textContent?.includes(sentence), "the approved sentence").toBe(true);
    expect(canvasNotes(again)[0]?.tone, "the note keeps its paper").toBe("green");
    await clearContentEditorOutbox(workspaceId);
  });

  it("says that the site no longer offers the note paper, with no row, also when another tab changed the paper", async () => {
    // The paper the Owner chose is no longer one of the field's options, and
    // another tab chose the third paper. "Use my value" could never put the
    // Owner's paper in, so there is no row: the sentence names the kept paper.
    // Both recovery paths are checked: a reload of this workspace, and a
    // "Reload latest" record opened in a fresh workspace.
    const start = withStory(installedSiteDefinition);
    const owner = withStoryProps(start, { notes: [{ ...spaceNote, tone: "orange" }] });
    const latest = withStoryProps(start, { notes: [{ ...spaceNote, tone: "yellow" }] });
    const sentence =
      "Not saved in Attention notes 1: Note paper. This site no longer offers the option you chose. The field keeps “Third paper”.";
    const says = (host: HTMLElement) => host.textContent?.includes(sentence) === true;
    /** The checks of one path, after the editor has read the record. */
    const checkScreen = (host: HTMLElement, path: string) => {
      expect.soft(says(host), `the sentence with the kept paper, on ${path}`).toBe(true);
      expect.soft(host.querySelector(".editor-recovery-conflicts"), `no row, on ${path}`).toBeNull();
      expect.soft(host.textContent, `no option code on the screen, on ${path}`).not.toContain("orange");
      expect.soft(canvasNotes(host)[0]?.tone, `the note keeps the other tab's paper, on ${path}`).toBe("yellow");
    };

    const workspaceId = "workspace_reload_paper_not_offered_changed";
    await clearContentEditorOutbox(workspaceId);
    await writeContentEditorOutbox({ workspaceId, baseRevision: 2, edits: draftRecoveryEdits(start, owner) });
    route = fakeRevisionsRoute(latest);
    checkScreen(await reload(workspaceId, latest, says), "a reload of this workspace");
    await settle(async () => (await listContentEditorOutboxRecords(workspaceId)).every(({ edits }) => edits.length === 0), 2_000);
    // A second reload: the record no longer holds the paper, so the editor
    // says nothing about it. The editor then shows no message at all, so
    // the test gives it two seconds.
    await closeAll();
    const second = open(workspaceId, latest);
    await enterEditMode(second);
    await waitFor(() => storyPhoto(second) !== null, "the story's photo after a second reload");
    await settle(() => says(second), 2_000);
    expect.soft(says(second), "no sentence after a second reload of this workspace").toBe(false);
    expect
      .soft(
        JSON.stringify(await listContentEditorOutboxRecords(workspaceId)),
        "the record of this workspace no longer holds the paper",
      )
      .not.toContain("orange");
    await clearContentEditorOutbox(workspaceId);
    route.release();
    await closeAll();

    const staleWorkspaceId = "workspace_reload_latest_paper_not_offered_changed";
    const recoveryId = "recovery-576-paper";
    await clearContentEditorOutbox(staleWorkspaceId);
    const addressBefore = window.location.href;
    expect(
      preserveStaleEdits(window.localStorage, recoveryId, staleWorkspaceId, draftRecoveryEdits(start, owner)),
      "the Reload latest record is stored",
    ).toBe(true);
    const staleRecovery = { id: recoveryId, sourceWorkspaceId: staleWorkspaceId };
    route = fakeRevisionsRoute(latest);
    try {
      const fresh = open(staleWorkspaceId, latest, { staleRecovery });
      await enterEditMode(fresh);
      await waitFor(() => storyPhoto(fresh) !== null, "the story's photo in the fresh workspace");
      await settle(() => says(fresh) || fresh.querySelector(".editor-recovery-conflicts") !== null, 2_000);
      await settle(() => says(fresh), 1_000);
      checkScreen(fresh, "Reload latest");
      await closeAll();
      // A second reload of the fresh workspace with the same record.
      const again = open(staleWorkspaceId, latest, { staleRecovery });
      await enterEditMode(again);
      await waitFor(() => storyPhoto(again) !== null, "the story's photo after a second reload");
      await settle(() => says(again), 2_000);
      expect.soft(says(again), "no sentence after a second reload of the fresh workspace").toBe(false);
      expect
        .soft(
          JSON.stringify(Object.entries(window.localStorage).filter(([key]) => key.endsWith(`:${staleWorkspaceId}:${recoveryId}`))),
          "the Reload latest record no longer holds the paper",
        )
        .not.toContain("orange");
    } finally {
      clearStaleEdits(window.localStorage, recoveryId, staleWorkspaceId);
      window.history.replaceState(null, "", addressBefore);
      await clearContentEditorOutbox(staleWorkspaceId);
    }
  });

  it("puts back a stored list whose new note has no id", async () => {
    const workspaceId = "workspace_reload_note_without_id";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    // A list with an item with no id is one part: the whole list.
    const notes: Note[] = [{ body: "A note with no id", tone: "periwinkle" }, spaceNote];
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: draftRecoveryEdits(start, withStoryProps(start, { notes })),
    });
    route = fakeRevisionsRoute(start);
    const expected = notes.map(({ body }) => body);

    const again = await reload(
      workspaceId,
      start,
      (host) => JSON.stringify(canvasNotes(host).map(({ body }) => body)) === JSON.stringify(expected),
    );
    expect(canvasNotes(again).map(({ body }) => body), "the notes after the reload").toEqual(expected);
    await clearContentEditorOutbox(workspaceId);
  });

  it("says the edits were already in the draft when the save landed before the reload", async () => {
    const workspaceId = "workspace_reload_photo_already_saved";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    const saved = withStoryProps(start, { imageSrc: chosenPhoto });
    // The record of the photo change, and the stored draft already holds it.
    await writeContentEditorOutbox({ workspaceId, baseRevision: 2, edits: draftRecoveryEdits(start, saved) });
    route = fakeRevisionsRoute(saved);

    const again = await reload(workspaceId, saved, (host) => host.textContent?.includes(alreadyInDraft) === true, {
      revision: 3,
    });
    expect(again.textContent?.includes(alreadyInDraft), "already in this draft is shown").toBe(true);
    expect(storyPhoto(again), "the saved photo").toBe(chosenPhoto);
    await settle(async () => (await listContentEditorOutboxRecords(workspaceId)).every(({ edits }) => edits.length === 0), 2_000);
    expect(
      (await listContentEditorOutboxRecords(workspaceId)).flatMap(({ edits }) => edits),
      "no edits left in browser recovery storage",
    ).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("brings back a section the Owner added with a chosen photo", async () => {
    const workspaceId = "workspace_reload_added_section_photo";
    await clearContentEditorOutbox(workspaceId);
    const start = installedSiteDefinition;
    const added = withStory(start, [spaceNote], chosenPhoto);
    await writeContentEditorOutbox({ workspaceId, baseRevision: 2, edits: draftRecoveryEdits(start, added) });
    route = fakeRevisionsRoute(start);

    const again = await reload(workspaceId, start, (host) => storyPhoto(host) === chosenPhoto);
    expect(storyPhoto(again), "the added section's photo after the reload").toBe(chosenPhoto);
    await clearContentEditorOutbox(workspaceId);
  });

  it("puts the photo of a 'Reload latest' record into the fresh workspace", async () => {
    const workspaceId = "workspace_reload_latest_photo";
    const recoveryId = "recovery-576-photo";
    await clearContentEditorOutbox(workspaceId);
    const addressBefore = window.location.href;
    const start = withStory(installedSiteDefinition);
    expect(
      preserveStaleEdits(
        window.localStorage,
        recoveryId,
        workspaceId,
        draftRecoveryEdits(start, withStoryProps(start, { imageSrc: chosenPhoto })),
      ),
      "the Reload latest record is stored",
    ).toBe(true);
    route = fakeRevisionsRoute(start);
    try {
      const fresh = open(workspaceId, start, { staleRecovery: { id: recoveryId, sourceWorkspaceId: workspaceId } });
      await enterEditMode(fresh);
      await waitFor(() => storyPhoto(fresh) !== null, "the story's photo in the fresh workspace");
      // When every edit reads as already applied, the editor says nothing,
      // so the test gives the recovery two seconds.
      await settle(() => storyPhoto(fresh) === chosenPhoto, 2_000);
      expect(storyPhoto(fresh), "the photo in the fresh workspace").toBe(chosenPhoto);
    } finally {
      clearStaleEdits(window.localStorage, recoveryId, workspaceId);
      window.history.replaceState(null, "", addressBefore);
      await clearContentEditorOutbox(workspaceId);
    }
  });
});
