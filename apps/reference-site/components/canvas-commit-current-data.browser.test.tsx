import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

// The editor's own styles: without them the phone sheets are no sheets.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

import { ContentEditor } from "./content-editor";
import { clearContentEditorOutbox, listContentEditorOutboxRecords } from "../src/content-editor-outbox";
import { listEditorPages } from "../src/editor-page-selection";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  fieldText,
  waitFor,
  withFieldText,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #581: a change on the canvas builds the section from the editor's
 * current data, not from the data of the last render.
 *
 * - A typed title stays when the Owner then changes the photo at once.
 * - Another tab's text, merged while the photo picker is open, stays when
 *   the Owner then uses a photo.
 * - Two texts of one section, committed before the section renders again,
 *   both stay: in a built-in section (the hero) and in the call to action.
 * - When the section is gone, or the page cannot be edited, while the
 *   picker is open, the photo is not changed, and a sentence says why. On a
 *   phone the sentence is on the screen below Menu, and a screen reader
 *   hears it once.
 * - One photo change with no other change keeps every other prop of the
 *   section.
 */

const storyId = "section_story";
const storyTitle = `${storyId}.props.title`;
const storyQuote = `${storyId}.props.quote`;
const startPhoto = "/foundry-workshop.svg";
const chosenPhoto = "/foundry-gathering.svg";
const heroTitle = "section_hero.title";
const heroEyebrow = "section_hero.eyebrow";
const contactTitle = "section_contact.title";
const contactEyebrow = "section_contact.eyebrow";

const sectionGoneSentence = "The photo was not changed, because its section is no longer on this page.";
const lockedSentence = "The photo was not changed, because the page cannot be edited right now.";

type Note = Readonly<{ id?: string; body: string; tone: string }>;

const spaceNote: Note = { id: "note_space", body: "the space between people", tone: "green" };

/** The installed site with a registered story section that draws a photo. */
function withStory(site: SiteDefinition): SiteDefinition {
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
      notes: [spaceNote],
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
        ? { ...candidate, sections: [candidate.sections[0]!, story, ...candidate.sections.slice(1)] }
        : candidate,
    ),
  };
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

/** The draft without the story section, as another tab removed it. */
function withoutStory(definition: SiteDefinition): SiteDefinition {
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.filter(({ id }) => id !== storyId),
    })),
  };
}

function revisionOf(workspaceId: string, definition: SiteDefinition, revision: number) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `commit-current-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-commit-current",
      productionBase: "published-commit-current",
    },
    createdAt: "2026-12-25T00:00:00.000Z",
    createdBy: "membership-commit-current",
  };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
let route: FakeRevisionsRoute | undefined;

type OpenEditor = Readonly<{
  host: HTMLElement;
  /** Passes in a newer revision head, as the dashboard does when another tab saves. */
  receive(next: SiteDefinition, revision: number): void;
}>;

/**
 * Opens the editor on the home page at revision 2, with the two built-in
 * photos in the picker. The editor of the page field harness has no
 * photos in its picker, so this file mounts its own. `receive` renders the
 * same editor again with a newer `revisionHead`, as the harness does.
 */
function open(workspaceId: string, definition: SiteDefinition): OpenEditor {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const props = {
    csrfToken: "csrf-commit-current",
    initialRevision: revisionOf(workspaceId, definition, 2) as never,
    initialPreviewUrl: "/preview/commit-current",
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
  };
  flushSync(() => root.render(createElement(ContentEditor, props)));
  return {
    host,
    receive(next, revision) {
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

/** Closes every open editor. */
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

/** A text on the canvas that the Owner edits in place. */
function canvasText(host: HTMLElement, fieldPath: string): HTMLElement | null {
  return canvasOf(host)?.querySelector<HTMLElement>(`[data-field-path="${fieldPath}"][data-inline-edit]`) ?? null;
}

/** The text a canvas text shows. */
function shownText(host: HTMLElement, fieldPath: string): string | undefined {
  return canvasText(host, fieldPath)?.textContent?.trim();
}

/** The photo the story section shows on the canvas. */
function storyPhoto(host: HTMLElement): string | null {
  return (
    canvasOf(host)
      ?.querySelector<HTMLImageElement>(`[data-puck-component="${storyId}"] figure.lh-bare-photo img`)
      ?.getAttribute("src") ?? null
  );
}

/** The notes the story section draws on the canvas, in order. */
function canvasNotes(host: HTMLElement): string[] {
  return [
    ...(canvasOf(host)?.querySelectorAll<HTMLElement>(`[data-puck-component="${storyId}"] .lh-attention li`) ?? []),
  ].map((note) => note.textContent?.trim() ?? "");
}

/** The "Change photo" controls on the canvas. Their text is an icon, then "Change photo". */
function photoControls(host: HTMLElement): HTMLButtonElement[] {
  return [...(canvasOf(host)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
    (button) => button.textContent?.trim().endsWith("Change photo") === true,
  );
}

/** The tile of the chosen built-in photo in the open picker. */
function chosenTile(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button.media-gallery-tile-site")].find(
    (button) => button.textContent?.includes("foundry-gathering.svg") === true,
  );
}

/**
 * Selects the story: its title takes the focus, as after a click on it.
 * Nothing is typed, so nothing is committed when the title loses the focus.
 */
async function selectStory(host: HTMLElement): Promise<void> {
  await waitFor(() => canvasText(host, storyTitle) !== null, "the story on the canvas");
  const title = canvasText(host, storyTitle)!;
  title.scrollIntoView({ block: "center" });
  title.focus();
}

/** Clicks "Change photo" on the story, and waits for the picker. */
async function openPicker(host: HTMLElement): Promise<void> {
  await waitFor(() => photoControls(host).length === 1, "the Change photo control");
  photoControls(host)[0]!.scrollIntoView({ block: "center" });
  await userEvent.click(photoControls(host)[0]!);
  await waitFor(() => chosenTile() !== undefined, "the built-in photo in the picker");
}

/** Picks the second built-in photo in the open picker and presses "Use this photo". */
async function pressUseThisPhoto(): Promise<void> {
  await userEvent.click(chosenTile()!);
  const use = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
    (button) => button.textContent === "Use this photo",
  );
  expect(use, "the Use this photo button").toBeDefined();
  await userEvent.click(use!);
}

/** Uses the second built-in photo, and waits until the picker closes. */
async function usePhoto(): Promise<void> {
  await pressUseThisPhoto();
  await waitFor(() => document.querySelector("dialog[open]") === null, "the closed picker");
}

/**
 * Puts `typed` into a canvas text the way the Owner types it. The text
 * keeps the focus, so nothing is committed yet.
 */
function typeWithoutLeaving(target: HTMLElement, typed: string): void {
  target.focus();
  target.textContent = typed;
  // Typing sends an input event; setting the text directly does not.
  target.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

/**
 * Commits two texts of one section in one step, with no render between
 * them. `first` has the Owner's typing. The focus moves to `second`, so
 * `first` commits. Then `second` takes the Owner's typing and loses the
 * focus, so it commits too. Nothing here waits, so React does not render
 * the section between the two commits.
 */
function commitTwoTextsInOneStep(second: HTMLElement, secondText: string): void {
  second.focus();
  second.textContent = secondText;
  second.dispatchEvent(new InputEvent("input", { bubbles: true }));
  second.blur();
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

/** Whether the Owner can see `element`: inside the window, and not under another element. */
function onScreen(element: Element): boolean {
  const box = element.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return false;
  if (box.bottom <= 0 || box.top >= window.innerHeight) return false;
  if (box.right <= 0 || box.left >= window.innerWidth) return false;
  const top = document.elementFromPoint(
    Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1),
    Math.min(Math.max(box.top + box.height / 2, 0), window.innerHeight - 1),
  );
  return top !== null && (element === top || element.contains(top));
}

/**
 * The element that shows `sentence` on the screen, if there is one: the
 * innermost element with the sentence that the Owner can see.
 */
function seenSentence(host: HTMLElement, sentence: string): HTMLElement | undefined {
  return [...host.querySelectorAll<HTMLElement>("*")].find(
    (element) =>
      element.textContent?.includes(sentence) === true &&
      ![...element.children].some((child) => child.textContent?.includes(sentence) === true) &&
      onScreen(element),
  );
}

const liveRegion = ["status", "alert", "log"]
  .map((role) => `[role="${role}"]:not([aria-live="off"])`)
  .concat('[aria-live]:not([aria-live="off"])')
  .join(", ");

/**
 * Every text a live region took, in order: one entry per announcement. A
 * region inside another region is part of the outer one, so its text counts
 * once. A region hidden with `visibility` is not read by a screen reader, so
 * its text is not counted.
 */
function recordAnnouncements(host: HTMLElement): { texts: string[]; stop(): void } {
  const texts: string[] = [];
  const last = new Map<Element, string>();
  const read = () => {
    for (const region of host.querySelectorAll(liveRegion)) {
      if (region.parentElement?.closest(liveRegion)) continue;
      if (!region.checkVisibility({ visibilityProperty: true })) continue;
      const text = region.textContent ?? "";
      if (last.get(region) !== text) {
        last.set(region, text);
        if (text !== "") texts.push(text);
      }
    }
  };
  read();
  texts.length = 0;
  const observer = new MutationObserver(read);
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  return { texts, stop: () => observer.disconnect() };
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async () => {
  try {
    route?.release();
    await closeAll();
  } finally {
    route = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await page.viewport(1440, 900);
  }
});

describe("a photo change on the canvas after another change to its section (#581)", () => {
  it("keeps a typed title when the Owner changes the photo straight after typing", async () => {
    const workspaceId = "workspace_commit_current_title_then_photo";
    await clearContentEditorOutbox(workspaceId);
    const typedTitle = "How it works today";
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const { host } = open(workspaceId, start);
    await enterEditMode(host);
    await waitFor(() => canvasText(host, storyTitle) !== null, "the story on the canvas");

    // The Owner types at the end of the story's title on the canvas, then
    // clicks "Change photo" at once. The saves wait.
    route.holdAnswers();
    const title = canvasText(host, storyTitle)!;
    title.scrollIntoView({ block: "center" });
    await userEvent.click(title);
    // A click in the canvas frame does not always leave the focus on the
    // text, so the text takes it here, as other canvas tests do.
    if (title.ownerDocument.activeElement !== title) title.focus();
    const selection = title.ownerDocument.getSelection();
    selection?.selectAllChildren(title);
    selection?.collapseToEnd();
    await userEvent.keyboard(" today");
    await waitFor(() => shownText(host, storyTitle) === typedTitle, "the typed title on the canvas");
    await openPicker(host);
    await usePhoto();
    await waitFor(() => storyPhoto(host) === chosenPhoto, "the chosen photo on the canvas");
    await waitFor(() => route!.bodies().length > 0, "the held save");

    expect(shownText(host, storyTitle), "the typed title after the photo change").toBe(typedTitle);
    expect(storyPhoto(host), "the chosen photo").toBe(chosenPhoto);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps another tab's text that was merged while the picker was open", async () => {
    const workspaceId = "workspace_commit_current_merged_quote";
    await clearContentEditorOutbox(workspaceId);
    const otherQuote = "Another tab's quote.";
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const editor = open(workspaceId, start);
    const { host } = editor;
    await enterEditMode(host);
    await selectStory(host);
    await openPicker(host);

    // While the picker is open, another tab saves the story's quote, and
    // this tab merges it.
    const elsewhere = withStoryProps(route.stored(), { quote: otherQuote });
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => shownText(host, storyQuote) === otherQuote, "the other tab's quote on the canvas");

    await usePhoto();
    await waitFor(() => storyProps(route!.stored())?.imageSrc === chosenPhoto, "the chosen photo in the stored draft");

    expect(shownText(host, storyQuote), "the other tab's quote after the photo change").toBe(otherQuote);
    expect(storyProps(route.stored())?.quote, "the other tab's quote in the stored draft").toBe(otherQuote);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps every other prop of the story when only the photo changes", async () => {
    const workspaceId = "workspace_commit_current_photo_only";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    const before = storyProps(start)!;
    route = fakeRevisionsRoute(start);
    const { host } = open(workspaceId, start);
    await enterEditMode(host);
    await selectStory(host);
    await openPicker(host);
    await usePhoto();
    await waitFor(() => storyProps(route!.stored())?.imageSrc === chosenPhoto, "the chosen photo in the stored draft");

    expect(storyPhoto(host), "the chosen photo on the canvas").toBe(chosenPhoto);
    expect(
      host.textContent?.includes("The photo was not changed"),
      "no sentence that the photo was not changed",
    ).toBe(false);
    expect(shownText(host, storyTitle), "the title on the canvas").toBe(before.title);
    expect(shownText(host, storyQuote), "the quote on the canvas").toBe(before.quote);
    expect(canvasNotes(host), "the notes on the canvas").toEqual([spaceNote.body]);
    const stored = storyProps(route.stored());
    expect(stored?.title, "the title in the stored draft").toBe(before.title);
    expect(stored?.quote, "the quote in the stored draft").toBe(before.quote);
    expect(stored?.notes, "the notes in the stored draft").toEqual(before.notes);
    expect(stored, "every stored prop of the story, with only the photo changed").toEqual({
      ...before,
      imageSrc: chosenPhoto,
    });
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("two texts of one section committed before it renders again (#581)", () => {
  // A person cannot commit two texts with no render between them through
  // the page today. This test holds the rule "the commit builds from the
  // current section data" for a built-in section.
  it("keeps both texts of a built-in section", async () => {
    const workspaceId = "workspace_commit_current_hero_texts";
    await clearContentEditorOutbox(workspaceId);
    const typedTitle = "A title the Owner typed";
    const typedEyebrow = "An eyebrow the Owner typed";
    route = fakeRevisionsRoute(installedSiteDefinition);
    const { host } = open(workspaceId, installedSiteDefinition);
    await enterEditMode(host);
    await waitFor(() => canvasText(host, heroTitle) !== null, "the hero title on the canvas");
    await waitFor(() => canvasText(host, heroEyebrow) !== null, "the hero eyebrow on the canvas");

    // The Owner types in the title. The focus selects the hero.
    const title = canvasText(host, heroTitle)!;
    typeWithoutLeaving(title, typedTitle);
    await waitFor(() => host.querySelector(".section-actions-label") !== null, "the selected hero");
    expect(title.ownerDocument.activeElement, "the title keeps the focus").toBe(title);

    // The title and the eyebrow commit in one step.
    commitTwoTextsInOneStep(canvasText(host, heroEyebrow)!, typedEyebrow);
    await waitFor(
      () => fieldText(route!.stored(), heroEyebrow, "en") === typedEyebrow,
      "the eyebrow in the stored draft",
    );
    await settle(() => fieldText(route!.stored(), heroTitle, "en") === typedTitle, 1_000);

    expect(fieldText(route.stored(), heroTitle, "en"), "the first text after the second commit").toBe(typedTitle);
    expect(fieldText(route.stored(), heroEyebrow, "en"), "the second text after its commit").toBe(typedEyebrow);
    await clearContentEditorOutbox(workspaceId);
  });

  // A person cannot commit two texts with no render between them through
  // the page today. This test holds the rule "the commit builds from the
  // current section data" for the call to action.
  it("keeps both texts of the call to action", async () => {
    const workspaceId = "workspace_commit_current_contact_texts";
    await clearContentEditorOutbox(workspaceId);
    const typedEyebrow = "An eyebrow the Owner typed";
    const typedTitle = "A title the Owner typed";
    route = fakeRevisionsRoute(installedSiteDefinition);
    const { host } = open(workspaceId, installedSiteDefinition);
    await enterEditMode(host);
    await waitFor(() => canvasText(host, contactEyebrow) !== null, "the call to action eyebrow on the canvas");
    await waitFor(() => canvasText(host, contactTitle) !== null, "the call to action title on the canvas");

    // The Owner types in the eyebrow. The focus selects the call to action.
    const eyebrow = canvasText(host, contactEyebrow)!;
    eyebrow.scrollIntoView({ block: "center" });
    typeWithoutLeaving(eyebrow, typedEyebrow);
    await waitFor(() => host.querySelector(".section-actions-label") !== null, "the selected call to action");
    expect(eyebrow.ownerDocument.activeElement, "the eyebrow keeps the focus").toBe(eyebrow);

    // The eyebrow and the title commit in one step.
    commitTwoTextsInOneStep(canvasText(host, contactTitle)!, typedTitle);
    await waitFor(
      () => fieldText(route!.stored(), contactTitle, "en") === typedTitle,
      "the title in the stored draft",
    );
    await settle(() => fieldText(route!.stored(), contactEyebrow, "en") === typedEyebrow, 1_000);

    expect(fieldText(route.stored(), contactEyebrow, "en"), "the eyebrow after the title commit").toBe(typedEyebrow);
    expect(fieldText(route.stored(), contactTitle, "en"), "the title after its commit").toBe(typedTitle);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Opens the picker on the story. While it is open, another tab's save
 * removes the story, and this tab merges it. Then the Owner uses a photo.
 * `heard` records what a screen reader hears from just before the merge.
 * `statusTexts` records each text of the editor's status region from just
 * before "Use this photo".
 */
async function useAfterSectionRemoved(
  editor: OpenEditor,
): Promise<{ texts: string[]; statusTexts: string[]; stop(): void }> {
  const { host } = editor;
  await selectStory(host);
  await openPicker(host);
  const heard = recordAnnouncements(host);
  const elsewhere = withoutStory(route!.stored());
  editor.receive(elsewhere, route!.saveElsewhere(elsewhere));
  await waitFor(
    () => canvasOf(host)?.querySelector(`[data-puck-component="${storyId}"]`) === null,
    "the story gone from the canvas",
  );
  // The editor's status region is on the page, empty, before the choice.
  const status = host.querySelector<HTMLElement>('.visual-component-editor > [role="status"]');
  expect(status, "the editor's status region before Use this photo").not.toBeNull();
  expect(status!.textContent, "the status region is empty before Use this photo").toBe("");
  const statusTexts: string[] = [];
  const statusObserver = new MutationObserver(() => statusTexts.push(status!.textContent ?? ""));
  statusObserver.observe(status!, { subtree: true, childList: true, characterData: true });
  await pressUseThisPhoto();
  // A photo choice for a section that is gone must still close the picker.
  await settle(() => document.querySelector("dialog[open]") === null, 1_000);
  expect(document.querySelector("dialog[open]"), "the picker closes after Use this photo").toBeNull();
  await settle(() => seenSentence(host, sectionGoneSentence) !== undefined, 1_000);
  expect(
    host.querySelector('.visual-component-editor > [role="status"]'),
    "the same status region after Use this photo",
  ).toBe(status);
  return {
    texts: heard.texts,
    statusTexts,
    stop: () => {
      heard.stop();
      statusObserver.disconnect();
    },
  };
}

describe("a photo choice that the editor cannot use (#581)", () => {
  it("says the photo was not changed when another tab removed the section while the picker was open", async () => {
    const workspaceId = "workspace_commit_current_section_gone";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const editor = open(workspaceId, start);
    await enterEditMode(editor.host);
    const heard = await useAfterSectionRemoved(editor);
    heard.stop();

    expect(
      seenSentence(editor.host, sectionGoneSentence),
      "the sentence that the photo was not changed",
    ).toBeDefined();
    expect(
      canvasOf(editor.host)?.querySelector(`[data-puck-component="${storyId}"]`),
      "no story section on the canvas",
    ).toBeNull();
    expect(storyProps(route.stored()), "no story section in the stored draft").toBeUndefined();
    expect(route.bodies().length, "no save after the photo choice").toBe(0);
    expect(editorStatus(editor.host), "the saved status after the photo choice").toBe("saved");
    await clearContentEditorOutbox(workspaceId);
  });

  it("says the photo was not changed on a phone, on the screen below Menu, and a screen reader hears it once", async () => {
    const workspaceId = "workspace_commit_current_section_gone_phone";
    await clearContentEditorOutbox(workspaceId);
    await page.viewport(375, 800);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const editor = open(workspaceId, start);
    const { host } = editor;
    const menu = host.querySelector<HTMLElement>(".editor-mobile-menu");
    expect(menu, "the Menu button").not.toBeNull();
    await userEvent.click(menu!);
    await waitFor(() => {
      const toggle = host.querySelector(".mode-toggle");
      return toggle !== null && onScreen(toggle);
    }, "Edit on screen");
    await enterEditMode(host);
    // Menu's sheet slides up for 0.18 s when it closes; this waits for the end.
    await waitFor(
      () => (host.querySelector(".editor-controls")?.getBoundingClientRect().bottom ?? 0) <= 0,
      "the closed Menu sheet",
    );
    const heard = await useAfterSectionRemoved(editor);
    heard.stop();

    const sentence = seenSentence(host, sectionGoneSentence);
    expect(sentence, "the sentence that the photo was not changed").toBeDefined();
    expect(
      sentence!.getBoundingClientRect().top,
      "the sentence is below the Menu button",
    ).toBeGreaterThanOrEqual(menu!.getBoundingClientRect().bottom);
    expect(
      heard.statusTexts.filter((text) => text === sectionGoneSentence).length,
      "the status region's text changes to the sentence once",
    ).toBe(1);
    expect(
      heard.texts.filter((text) => text.includes(sectionGoneSentence)).length,
      "one live region gets the sentence, once",
    ).toBe(1);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the photo and says why when the page locked while the picker was open", async () => {
    const workspaceId = "workspace_commit_current_locked";
    await clearContentEditorOutbox(workspaceId);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const editor = open(workspaceId, start);
    const { host } = editor;
    await enterEditMode(host);
    await waitFor(() => canvasText(host, heroTitle) !== null, "the hero title on the canvas");

    // The Owner's hero title is on its way to the route, not saved yet.
    route.holdAnswers();
    const title = canvasText(host, heroTitle)!;
    typeWithoutLeaving(title, "The Owner's title");
    title.blur();
    await waitFor(() => route!.bodies().length > 0, "the held save");

    // The Owner opens the picker on the story. While it is open, another
    // tab saves the same hero title, and the editor locks.
    await selectStory(host);
    await openPicker(host);
    const elsewhere = withFieldText(route.stored(), heroTitle, "en", "Another tab's title");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");

    await usePhoto();
    await settle(() => storyPhoto(host) === chosenPhoto, 1_000);

    expect(storyPhoto(host), "the photo on the canvas after the lock").toBe(startPhoto);
    const carried =
      JSON.stringify(route.sentBodies()) + JSON.stringify(await listContentEditorOutboxRecords(workspaceId));
    expect(carried.includes(chosenPhoto), "the photo in the draft after the lock").toBe(false);
    expect(seenSentence(host, lockedSentence), "the locked sentence").toBeDefined();

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the conflict notice and the locked sentence together on a phone, each whole and below Menu", async () => {
    const workspaceId = "workspace_commit_current_locked_phone";
    await clearContentEditorOutbox(workspaceId);
    await page.viewport(375, 800);
    const start = withStory(installedSiteDefinition);
    route = fakeRevisionsRoute(start);
    const editor = open(workspaceId, start);
    const { host } = editor;
    const menu = host.querySelector<HTMLElement>(".editor-mobile-menu");
    expect(menu, "the Menu button").not.toBeNull();
    await userEvent.click(menu!);
    await waitFor(() => {
      const toggle = host.querySelector(".mode-toggle");
      return toggle !== null && onScreen(toggle);
    }, "Edit on screen");
    await enterEditMode(host);
    // Menu's sheet slides up for 0.18 s when it closes; this waits for the end.
    await waitFor(
      () => (host.querySelector(".editor-controls")?.getBoundingClientRect().bottom ?? 0) <= 0,
      "the closed Menu sheet",
    );
    await waitFor(() => canvasText(host, heroTitle) !== null, "the hero title on the canvas");

    // The same steps as the locked test above: a held save of the hero
    // title, the picker open on the story, and another tab's save of the
    // same title, which locks the editor.
    route.holdAnswers();
    const title = canvasText(host, heroTitle)!;
    typeWithoutLeaving(title, "The Owner's title");
    title.blur();
    await waitFor(() => route!.bodies().length > 0, "the held save");
    await selectStory(host);
    await openPicker(host);
    const elsewhere = withFieldText(route.stored(), heroTitle, "en", "Another tab's title");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");
    await usePhoto();
    await settle(() => seenSentence(host, lockedSentence) !== undefined, 1_000);

    const notice = host.querySelector<HTMLElement>(".visual-component-editor > .editor-save-notice");
    expect(notice?.textContent?.trim(), "the conflict notice").not.toBe("");
    const line = seenSentence(host, lockedSentence);
    expect(line, "the locked sentence").toBeDefined();
    const noticeBox = notice!.getBoundingClientRect();
    const lineBox = line!.getBoundingClientRect();
    for (const [name, box] of [["the notice", noticeBox], ["the locked sentence", lineBox]] as const) {
      expect(box.top >= 0 && box.bottom <= window.innerHeight, `${name} is whole on the screen`).toBe(true);
    }
    expect(
      lineBox.top >= noticeBox.bottom || lineBox.bottom <= noticeBox.top,
      "the notice and the locked sentence do not cover each other",
    ).toBe(true);
    expect(lineBox.top, "the locked sentence is below the Menu button").toBeGreaterThanOrEqual(
      menu!.getBoundingClientRect().bottom,
    );
    // The notice's box has padding at its top, so its text is measured.
    const noticeText = document.createRange();
    noticeText.selectNodeContents(notice!);
    expect(
      noticeText.getBoundingClientRect().top,
      "the conflict notice's text is below the Menu button",
    ).toBeGreaterThanOrEqual(menu!.getBoundingClientRect().bottom);

    route.refuseNextWithConflict();
    route.release();
    await clearContentEditorOutbox(workspaceId);
  });
});
