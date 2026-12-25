import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition, type SitePage } from "@humber-foundry/site-definition";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  inField,
  mount,
  unmountAll,
  waitFor,
  withFieldText,
  type FakeRevisionsRoute,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import { secondPageId, withSecondPage } from "../src/test-support/two-page-site-definition";
import { installedSiteDefinition } from "../foundry/site-definition";
// The editor's own styles: without them the phone sheets are no sheets.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

/**
 * Issue #550 on a phone (375 x 800): a save that needs the Owner is on the
 * screen, not only in the closed Menu sheet.
 *
 * - A refused save, a failed save, a conflict, a stale draft and a value a
 *   merge left out each have their sentence on the screen: above the page
 *   while the panel sheet is closed, under Done while it is open. The
 *   notice carries the button for its case.
 * - After a save that works, the notice is gone.
 * - "Saving…" and "Saved" stay in the Menu sheet while no notice is on screen.
 * - The notice takes its own room. When it comes, the canvas text with the
 *   caret stays where it is on the screen, and typing goes on in it. A line
 *   with the caret at the top of the page stays in view under the notice.
 * - A conflict that comes while the panel sheet is open closes the sheet,
 *   so the notice and its button can be reached.
 * - The Menu dot is red for a conflict, and the closed Menu sheet casts no
 *   shadow.
 * - Page options is disabled while the editor is locked: the panel sheet
 *   would cover the notice, and its Done would not answer.
 * - A notice ends when the draft is saved by any path. In Browse, the
 *   notice starts below Menu.
 * - In the open panel, Done and the notice stay at the top while the panel
 *   scrolls, and the field with the caret stays in view under them. In a
 *   field taller than the free space, the next key brings the caret's line
 *   into view below the notice.
 */

const refusedSentence = "Review the highlighted fields.";
const conflictSentence =
  "This draft changed somewhere else — maybe in another tab. Reload the latest before continuing.";
const staleSentence =
  "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved.";
// The Menu sheet's sentence for a conflict that came with another tab's save.
const externalConflictSentence = "Text you have not saved was changed elsewhere.";
const failedSentence =
  "The save did not finish. Press Save to try again — the same change is sent, so nothing is duplicated.";
const homeId = homePage(installedSiteDefinition).id;
// A field of the Page group in the panel. The refused save names it.
const homeTitle = `${homeId}.title`;
// The Menu dot's colour for unsaved work.
const dirtyDot = "rgb(184, 134, 11)";

function one<T extends Element>(host: HTMLElement, selector: string): T {
  const element = host.querySelector<T>(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return element;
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

/** The paragraph with exactly `text` that the Owner sees, if there is one. */
function seen(host: HTMLElement, text: string): HTMLElement | undefined {
  return [...host.querySelectorAll<HTMLElement>("p")].find(
    (paragraph) => paragraph.textContent === text && onScreen(paragraph),
  );
}

/** The button with exactly `text` that the Owner sees, if there is one. */
function seenButton(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === text && onScreen(button),
  );
}

function canvasOf(host: HTMLElement): Document {
  const found = host.querySelector("iframe")?.contentDocument;
  if (found === null || found === undefined) throw new Error("no canvas");
  return found;
}

function canvasText(host: HTMLElement, fieldPath: string): HTMLElement {
  return one(canvasOf(host).body, `[data-field-path="${fieldPath}"][data-inline-edit]`);
}

/** Types into a canvas text the way the Owner does: the value commits on blur. */
async function typeOnCanvas(host: HTMLElement, fieldPath: string, next: string): Promise<void> {
  const target = canvasText(host, fieldPath);
  target.focus();
  target.textContent = next;
  target.dispatchEvent(new InputEvent("input", { bubbles: true }));
  target.blur();
  await new Promise((resolve) => window.setTimeout(resolve, 20));
}

/**
 * Answers the next save with `answer` instead of the fake route. Every
 * other request, and every later save, goes to the route.
 */
function answerNextSave(answer: () => Promise<Response>): void {
  const routeFetch = globalThis.fetch;
  let used = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const save =
      String(input).endsWith("/api/foundry-cms/revisions") &&
      init?.method === "POST" &&
      typeof init.body === "string" &&
      (JSON.parse(init.body) as { operation?: string }).operation === undefined;
    if (!save || used) return routeFetch(input, init);
    used = true;
    return answer();
  });
}

const refusal = () => Promise.resolve(Response.json({ fields: { [homeTitle]: "Too long." } }, { status: 422 }));

/** Mounts the home page in Edit mode, with Menu and the panel sheet closed. */
async function editHome(workspaceId: string) {
  await clearContentEditorOutbox(workspaceId);
  const route = fakeRevisionsRoute(installedSiteDefinition);
  const editor = mount(workspaceId, installedSiteDefinition, "en", homeId);
  const { host } = editor;
  await userEvent.click(one(host, ".editor-mobile-menu"));
  await waitFor(() => onScreen(one(host, ".mode-toggle")), "Edit on screen");
  await enterEditMode(host);
  await waitFor(() => canvasOf(host).querySelector("[data-inline-edit]") !== null, "the canvas");
  await menuClosed(host);
  return { host, route, editor };
}

// Menu's sheet slides up for 0.18 s when it closes; this waits for the end.
const menuClosed = (host: HTMLElement) =>
  waitFor(() => one(host, ".editor-controls").getBoundingClientRect().bottom <= 0, "the closed Menu sheet");

/**
 * The value `read` gives once it is the same in two frames after each other.
 * Each value is read in a frame's requestAnimationFrame callback. Those run
 * before the notice's ResizeObserver scrolls in the same frame, so a read
 * outside a frame could equal the first frame's read before any scroll.
 */
async function settled(read: () => number): Promise<number> {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await nextFrame();
  let last = read();
  for (let frames = 0; frames < 60; frames += 1) {
    await nextFrame();
    const now = read();
    if (now === last) return now;
    last = now;
  }
  return last;
}

/** Every notice element. The editor always has one, also when the notice is empty. */
function noticesOf(host: HTMLElement): HTMLElement[] {
  const notices = [...host.querySelectorAll<HTMLElement>(".editor-save-notice")];
  expect(notices.length, "the notice elements").toBeGreaterThan(0);
  return notices;
}

/** The address the next navigation goes to. The navigation itself is stopped. */
function nextNavigation(): Promise<string> {
  const navigation = (window as unknown as { navigation: EventTarget }).navigation;
  return new Promise((resolve) => {
    const listener = (event: Event) => {
      navigation.removeEventListener("navigate", listener);
      event.preventDefault();
      resolve((event as Event & { destination: { url: string } }).destination.url);
    };
    navigation.addEventListener("navigate", listener);
  });
}

async function openPanel(host: HTMLElement): Promise<void> {
  await userEvent.click(one(host, ".editor-mobile-menu"));
  const options = one<HTMLButtonElement>(host, ".editor-menu-page-options");
  // Page options is disabled until the editor is ready.
  await waitFor(() => onScreen(options) && !options.disabled, "Page options on screen and enabled");
  await userEvent.click(options);
  await waitFor(() => onScreen(one(host, ".editor-side-done")), "the open panel sheet");
}

function pageGroup(host: HTMLElement): HTMLElement {
  return groupNamed(host, "Page");
}

function groupNamed(host: HTMLElement, name: string): HTMLElement {
  const group = [...host.querySelectorAll<HTMLElement>(".editor-group")].find(
    (candidate) => candidate.querySelector(".editor-group-name")?.textContent === name,
  );
  if (group === undefined) throw new Error(`no ${name} group`);
  return group;
}

/**
 * Opens the panel with every group open and puts the caret at the end of the
 * field at `path`. "foot": the panel is scrolled down until the field is at
 * its foot. "under Done": the field is directly under Done.
 */
async function caretInPanel(host: HTMLElement, path: string, place: "foot" | "under Done") {
  await openPanel(host);
  for (const name of ["Page", "Navigation", "Footer", "SEO"]) {
    if (groupNamed(host, name).dataset.open !== "true") {
      await userEvent.click(one(groupNamed(host, name), ".editor-group-toggle"));
    }
  }
  const fieldAt = () =>
    inField<HTMLInputElement>(host, path, "input") ?? inField<HTMLTextAreaElement>(host, path, "textarea");
  await waitFor(() => fieldAt() !== null, `the field ${path}`);
  const field = fieldAt()!;
  const panel = one(host, ".editor-stage .editor-side");
  if (place === "foot") {
    field.scrollIntoView({ block: "end", behavior: "instant" });
    expect(panel.scrollTop, "the panel is scrolled down").toBeGreaterThan(0);
  } else {
    const under = one(host, ".editor-side-handle").getBoundingClientRect().bottom;
    panel.scrollTop += field.getBoundingClientRect().top - under;
    expect(Math.abs(field.getBoundingClientRect().top - under), "the field is directly under Done").toBeLessThanOrEqual(1);
  }
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
  return field;
}

/**
 * Whether all of `field` is inside the open panel, Done and the notice do
 * not cover it, and nothing is painted over its middle.
 */
function fieldClear(host: HTMLElement, field: HTMLElement): boolean {
  const box = field.getBoundingClientRect();
  const sheet = one(host, ".editor-stage .editor-side").getBoundingClientRect();
  if (box.top < sheet.top || box.bottom > Math.min(sheet.bottom, window.innerHeight)) return false;
  const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  if (middle === null || !(middle === field || field.contains(middle))) return false;
  return [...host.querySelectorAll(".editor-side-handle, .editor-side .editor-save-notice")].every((element) => {
    const over = element.getBoundingClientRect();
    return over.height === 0 || over.bottom <= box.top || over.top >= box.bottom;
  });
}

const failedSave = () => Promise.reject(new TypeError("Failed to fetch"));

/** The notice in the panel sheet. */
function panelNotice(host: HTMLElement): HTMLElement {
  return one<HTMLElement>(host, ".editor-side .editor-save-notice");
}

/** The box in `notice` that holds its sentences. */
function sentenceBox(notice: HTMLElement): HTMLElement {
  const box = notice.querySelector<HTMLElement>(".editor-save-notice-text");
  expect(box, "the sentence box").not.toBeNull();
  return box!;
}

beforeEach(async () => {
  await page.viewport(375, 800);
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await page.viewport(1440, 900);
  }
});

describe("a save that needs the Owner, on a phone (#550)", () => {
  it("shows a refused save above the page, below Menu, while Menu and the panel are closed, and not after a save that works", async () => {
    const workspaceId = "workspace_phone_notice_refused";
    const { host } = await editHome(workspaceId);
    const menu = one(host, ".editor-mobile-menu");
    answerNextSave(refusal);
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(refusedSentence) === true, "the refusal");
    expect(editorStatus(host)).toBe("dirty");
    expect(one(host, ".editor-controls").getBoundingClientRect().bottom).toBeLessThanOrEqual(0);

    const sentence = seen(host, refusedSentence);
    expect(sentence, "the sentence is on screen").toBeDefined();
    expect(sentence!.getBoundingClientRect().top).toBeGreaterThanOrEqual(menu.getBoundingClientRect().bottom);

    // The notice's Save sends the change again, and the route takes it.
    await userEvent.click(seenButton(host, "Save")!);
    await waitFor(() => editorStatus(host) === "saved", "the save that works");
    expect(seen(host, refusedSentence)).toBeUndefined();
    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the notice while the next save runs, with its button saying \"Saving…\", until a save works", async () => {
    const workspaceId = "workspace_phone_notice_retry";
    const { host, route } = await editHome(workspaceId);
    answerNextSave(refusal);
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => seen(host, refusedSentence) !== undefined, "the notice");

    // The Owner presses the notice's Save, and that save waits for its answer.
    route.holdAnswers();
    await userEvent.click(seenButton(host, "Save")!);
    await waitFor(() => editorStatus(host) === "saving", "the held save");
    expect(seen(host, refusedSentence), "the sentence while the save runs").toBeDefined();
    expect(seenButton(host, "Saving…"), "the notice's button while the save runs").toBeDefined();

    route.release();
    await waitFor(() => editorStatus(host) === "saved", "the save that works");
    expect(seen(host, refusedSentence), "the sentence after the save works").toBeUndefined();
    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows a refused save under Done while the panel is open", async () => {
    const workspaceId = "workspace_phone_notice_panel";
    const { host } = await editHome(workspaceId);
    answerNextSave(refusal);
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(refusedSentence) === true, "the refusal");
    await openPanel(host);
    await menuClosed(host);

    const sentence = seen(host, refusedSentence);
    expect(sentence, "the sentence is on screen").toBeDefined();
    expect(sentence!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      one(host, ".editor-side-done").getBoundingClientRect().bottom,
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("never covers the refused field in the open panel when the keyboard takes half the screen", async () => {
    const workspaceId = "workspace_phone_notice_keyboard";
    const { host } = await editHome(workspaceId);
    answerNextSave(refusal);
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(refusedSentence) === true, "the refusal");
    // Typing on the hero selected it. Done clears the selection, so the
    // panel opens at the page fields.
    await openPanel(host);
    await userEvent.click(one(host, ".editor-side-done"));
    await waitFor(() => !onScreen(one(host, ".editor-side-done")), "the closed panel sheet");
    await openPanel(host);
    await userEvent.click(one(pageGroup(host), ".editor-group-toggle"));
    await waitFor(() => inField(host, homeTitle, "input") !== null, "the page title field");
    const field = inField<HTMLInputElement>(host, homeTitle, "input")!;
    field.focus();
    await page.viewport(375, 450);
    field.scrollIntoView({ block: "center", behavior: "instant" });
    await waitFor(() => onScreen(field), "the refused field on screen");

    const notice = host.querySelector(".editor-side .editor-save-notice")?.getBoundingClientRect();
    expect(notice, "the notice in the panel").not.toBeUndefined();
    const box = field.getBoundingClientRect();
    const covered = box.bottom > notice!.top && box.top < notice!.bottom;
    expect(covered, "the notice covers the field").toBe(false);
    expect(document.activeElement).toBe(field);
    await clearContentEditorOutbox(workspaceId);
  });

  it.each([
    {
      name: "a conflict",
      sentence: conflictSentence,
      button: "Reload latest",
      arrange: (route: FakeRevisionsRoute) => route.refuseNextWithConflict(),
    },
    {
      name: "a stale draft",
      sentence: staleSentence,
      button: "Start a fresh draft",
      arrange: () =>
        answerNextSave(() => Promise.resolve(Response.json({ error: "revision_stale" }, { status: 409 }))),
    },
    {
      name: "a failed save",
      sentence: failedSentence,
      button: "Save",
      arrange: () => answerNextSave(() => Promise.reject(new TypeError("Failed to fetch"))),
    },
  ])("shows $name with its button while Menu is closed", async ({ sentence, button, arrange }) => {
    const workspaceId = "workspace_phone_notice_cases";
    const { host, route } = await editHome(workspaceId);
    arrange(route);
    await typeOnCanvas(host, "section_hero.title", "A save that needs the Owner");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(sentence) === true, "the message");
    expect(one(host, ".editor-controls").getBoundingClientRect().bottom).toBeLessThanOrEqual(0);

    expect(seen(host, sentence), "the sentence is on screen").toBeDefined();
    expect(seenButton(host, button), "its button is on screen").toBeDefined();
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows a conflict that came with another tab's save, with Reload latest, while Menu is closed", async () => {
    const workspaceId = "workspace_phone_notice_external_conflict";
    const { host, route, editor } = await editHome(workspaceId);
    // The Owner's text is on its way to the route, not saved yet.
    route.holdAnswers();
    await typeOnCanvas(host, "section_hero.title", "The Owner's title");
    await waitFor(() => route.bodies().length > 0, "the held save");

    // Another tab saves the same text.
    const elsewhere = withFieldText(route.stored(), "section_hero.title", "en", "Another tab's title");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");
    await menuClosed(host);

    expect(seen(host, externalConflictSentence), "the sentence is on screen").toBeDefined();
    expect(seenButton(host, "Reload latest"), "Reload latest is on screen").toBeDefined();

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await clearContentEditorOutbox(workspaceId);
  });

  it("closes the panel sheet for a conflict from another tab, and shows the conflict with a Reload latest that a click reaches", async () => {
    const workspaceId = "workspace_phone_notice_conflict_panel_open";
    const { host, route, editor } = await editHome(workspaceId);
    route.holdAnswers();
    await typeOnCanvas(host, "section_hero.title", "The Owner's title");
    await waitFor(() => route.bodies().length > 0, "the held save");
    await openPanel(host);
    await menuClosed(host);

    // Another tab saves the same text while the panel sheet is open.
    const elsewhere = withFieldText(route.stored(), "section_hero.title", "en", "Another tab's title");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");
    // The sheet slides down for 0.2 s when it closes.
    await new Promise((resolve) => window.setTimeout(resolve, 400));

    expect(getComputedStyle(one(host, ".editor-stage .editor-side")).visibility, "the sheet is closed").toBe("hidden");
    expect(seen(host, externalConflictSentence), "the sentence is on screen").toBeDefined();
    const reload = seenButton(host, "Reload latest");
    expect(reload, "Reload latest is on screen").toBeDefined();
    await waitFor(() => !reload!.disabled, "Reload latest ready");
    const navigated = nextNavigation();
    await userEvent.click(reload!);
    expect(new URL(await navigated).searchParams.get("recovery"), "the click reached Reload latest").not.toBeNull();

    route.refuseNextWithConflict();
    route.release();
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the line with the caret in view under the notice when the caret is in the title at the top of the page", async () => {
    const workspaceId = "workspace_phone_notice_caret_top";
    const { host } = await editHome(workspaceId);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let reached = false;
    answerNextSave(() => {
      reached = true;
      return answered.then(refusal);
    });
    await typeOnCanvas(host, "section_hero.title", "A refused title");
    await waitFor(() => reached, "the held save");

    // The Owner goes on typing in the title.
    const frame = one<HTMLIFrameElement>(host, ".editor-canvas iframe");
    const title = canvasText(host, "section_hero.title");
    title.focus();
    const selection = canvasOf(host).getSelection()!;
    selection.selectAllChildren(title);
    selection.collapseToEnd();
    answer();
    await waitFor(() => seen(host, refusedSentence) !== undefined, "the notice above the page");
    const caretTop = () =>
      frame.getBoundingClientRect().top +
      (selection.getRangeAt(0).getClientRects()[0] ?? title.getBoundingClientRect()).top;
    const top = await settled(caretTop);

    const notice = seen(host, refusedSentence)!.closest(".editor-save-notice")!.getBoundingClientRect();
    expect(top, "the line with the caret is in view under the notice").toBeGreaterThanOrEqual(notice.bottom);
    expect(canvasOf(host).activeElement).toBe(title);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows a value a merge left out above the page while the panel is closed, and a screen reader hears it once", async () => {
    const workspaceId = "workspace_phone_notice_left_out";
    await clearContentEditorOutbox(workspaceId);
    const start = threePageSite();
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en", teamPageId);
    const { host } = editor;
    await userEvent.click(one(host, ".editor-mobile-menu"));
    await waitFor(() => onScreen(one(host, ".mode-toggle")), "Edit on screen");
    await enterEditMode(host);
    await openPanel(host);
    await userEvent.click(one(pageGroup(host), ".editor-group-toggle"));
    await waitFor(() => inField(host, teamSlug, "input") !== null, "the Team web address");
    route.holdAnswers();
    await userEvent.fill(inField<HTMLInputElement>(host, teamSlug, "input")!, "contact");
    await waitFor(() => route.bodies().length > 0, "the held save");
    await userEvent.click(one(pageGroup(host), ".editor-group-toggle"));
    await userEvent.click(one(host, ".editor-side-done"));
    await waitFor(
      () => getComputedStyle(one(host, ".editor-stage .editor-side")).visibility === "hidden",
      "the closed panel sheet hidden before the merge",
    );

    // Another tab saves About at /contact.
    const heard = recordAnnouncements(host);
    const elsewhere = withFieldText(route.stored(), aboutSlug, "en", "contact");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => [...host.querySelectorAll("[data-merge-not-saved]")].some((line) => line.textContent === leftOut),
      "the sentence in the status line",
    );
    await menuClosed(host);

    expect(seen(host, leftOut), "the sentence is on screen").toBeDefined();
    expect(heard.texts.filter((text) => text.includes("“contact”")).length).toBe(1);
    heard.stop();
    for (const notice of noticesOf(host)) {
      const live =
        notice.closest(liveRegion) !== null || notice.querySelector(liveRegion) !== null;
      expect(live, "the notice is a live region").toBe(false);
    }

    // The held save was sent from the revision before the other tab's
    // save, so its answer is late and only ends "saving" (#456).
    route.refuseNextWithConflict();
    route.release();
    await waitFor(() => editorStatus(host) === "saved", "the held save's late answer");
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps \"Saving…\" and \"Saved\" in the Menu sheet", async () => {
    const workspaceId = "workspace_phone_notice_saving";
    const { host, route } = await editHome(workspaceId);
    const outsideMenu = (text: string) =>
      [...host.querySelectorAll<HTMLElement>("p, button, span")].filter(
        (element) => element.textContent === text && element.closest(".editor-controls") === null,
      );
    route.holdAnswers();
    await typeOnCanvas(host, "section_hero.title", "A save that works");
    await waitFor(() => editorStatus(host) === "saving", "the held save");
    expect(outsideMenu("Saving…")).toEqual([]);
    route.release();
    await waitFor(() => editorStatus(host) === "saved", "the save that works");
    expect(outsideMenu("Saved")).toEqual([]);
    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("makes the Menu dot for a conflict another colour than for unsaved work", async () => {
    const workspaceId = "workspace_phone_notice_dot";
    const { host, route } = await editHome(workspaceId);
    route.refuseNextWithConflict();
    await typeOnCanvas(host, "section_hero.title", "A save that meets another tab's save");
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");

    const dot = one(host, ".editor-mobile-menu-status");
    expect(getComputedStyle(dot).backgroundColor, "the conflict dot's colour").not.toBe(dirtyDot);
    await clearContentEditorOutbox(workspaceId);
  });

  it("gives the closed Menu sheet no shadow", async () => {
    const workspaceId = "workspace_phone_notice_shadow";
    const { host } = await editHome(workspaceId);

    expect(getComputedStyle(one(host, ".editor-controls")).boxShadow, "the closed sheet's shadow").toBe("none");
    await clearContentEditorOutbox(workspaceId);
  });

  // A check of the new behaviour: the canvas text with the caret stays
  // where it is on the screen when the notice comes above the page.
  it("keeps the canvas text with the caret in its place when the notice comes, and typing goes on in it", async () => {
    await page.viewport(375, 450);
    const workspaceId = "workspace_phone_notice_caret";
    const { host } = await editHome(workspaceId);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let reached = false;
    answerNextSave(() => {
      reached = true;
      return answered.then(refusal);
    });
    await typeOnCanvas(host, "section_hero.title", "A save refused later");
    await waitFor(() => reached, "the held save");

    const frame = one<HTMLIFrameElement>(host, ".editor-canvas iframe");
    const text = canvasText(host, "section_proof.quote");
    text.scrollIntoView({ block: "end", behavior: "instant" });
    text.focus();
    const selection = canvasOf(host).getSelection()!;
    selection.selectAllChildren(text);
    selection.collapseToEnd();
    const screenTop = () => frame.getBoundingClientRect().top + text.getBoundingClientRect().top;
    const before = screenTop();

    answer();
    await waitFor(() => seen(host, refusedSentence) !== undefined, "the notice above the page");
    const after = await settled(screenTop);
    expect(Math.abs(after - before), "the text's move on the screen").toBeLessThanOrEqual(2);

    const was = text.textContent ?? "";
    await userEvent.keyboard("ok");
    expect(canvasOf(host).activeElement).toBe(text);
    expect(text.textContent).toBe(`${was}ok`);
    await clearContentEditorOutbox(workspaceId);
  });

  it("disables Page options during a conflict, and keeps the notice and Reload latest in reach", async () => {
    const workspaceId = "workspace_phone_notice_page_options";
    const { host, route } = await editHome(workspaceId);
    route.refuseNextWithConflict();
    await typeOnCanvas(host, "section_hero.title", "A save that meets another tab's save");
    await waitFor(() => editorStatus(host) === "conflict", "the conflict");

    await userEvent.click(one(host, ".editor-mobile-menu"));
    const options = one<HTMLButtonElement>(host, ".editor-menu-page-options");
    await waitFor(() => onScreen(options), "Page options on screen");
    expect(options.disabled, "Page options is disabled").toBe(true);
    await userEvent.click(one(host, ".editor-mobile-close"));
    await menuClosed(host);

    expect(seen(host, conflictSentence), "the sentence is on screen").toBeDefined();
    const reload = seenButton(host, "Reload latest");
    expect(reload, "Reload latest is on screen").toBeDefined();
    await waitFor(() => !reload!.disabled, "Reload latest ready");
    const navigated = nextNavigation();
    await userEvent.click(reload!);
    expect(new URL(await navigated).searchParams.get("recovery"), "the click reached Reload latest").not.toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  it.each([
    {
      name: "its own revision comes before its answer",
      workspaceId: "workspace_phone_notice_retry_own_revision",
      arrive: (route: FakeRevisionsRoute, editor: MountedEditor, text: string) =>
        editor.receive(withFieldText(route.stored(), "section_hero.title", "en", text), route.revision() + 1),
    },
    {
      name: "a newer revision with the same text comes, and its answer is late",
      workspaceId: "workspace_phone_notice_retry_late",
      arrive: (route: FakeRevisionsRoute, editor: MountedEditor, text: string) => {
        const elsewhere = withFieldText(route.stored(), "section_hero.title", "en", text);
        editor.receive(elsewhere, route.saveElsewhere(elsewhere));
        route.refuseNextWithConflict();
      },
    },
  ])("ends a failed save's notice when the retry is saved and $name", async ({ arrive, workspaceId }) => {
    const { host, route, editor } = await editHome(workspaceId);
    const text = "A save that failed first";
    answerNextSave(() => Promise.reject(new TypeError("Failed to fetch")));
    await typeOnCanvas(host, "section_hero.title", text);
    await waitFor(() => seen(host, failedSentence) !== undefined, "the notice");

    route.holdAnswers();
    await userEvent.click(seenButton(host, "Save")!);
    await waitFor(() => route.bodies().length > 0, "the held retry");
    arrive(route, editor, text);
    route.release();
    await waitFor(() => editorStatus(host) === "saved", "the saved draft");
    await settled(() => host.querySelectorAll(".editor-save-notice > *").length);

    expect(seen(host, failedSentence), "the sentence after the retry is saved").toBeUndefined();
    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  it("ends a refused save's notice when Undo goes back to the saved draft", async () => {
    const workspaceId = "workspace_phone_notice_undo";
    const { host } = await editHome(workspaceId);
    answerNextSave(refusal);
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => seen(host, refusedSentence) !== undefined, "the notice");

    await userEvent.click(one(host, ".editor-mobile-menu"));
    const undo = [...host.querySelectorAll<HTMLButtonElement>(".editor-topbar button")].find(
      (button) => button.textContent === "Undo",
    )!;
    await waitFor(() => onScreen(undo) && !undo.disabled, "Undo on screen and enabled");
    await userEvent.click(undo);
    await waitFor(() => editorStatus(host) === "saved", "the saved draft after Undo");
    await userEvent.click(one(host, ".editor-mobile-close"));
    await menuClosed(host);

    expect(seen(host, refusedSentence), "the sentence after Undo").toBeUndefined();
    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard: Browse keeps its own space above the site for Menu.
  it("starts a stale draft's notice below Menu in Browse", async () => {
    const workspaceId = "workspace_phone_notice_browse";
    const { host } = await editHome(workspaceId);
    answerNextSave(() => Promise.resolve(Response.json({ error: "revision_stale" }, { status: 409 })));
    await typeOnCanvas(host, "section_hero.title", "A save on an older version");
    await waitFor(() => editorStatus(host) === "stale", "the stale draft");
    await userEvent.click(one(host, ".editor-mobile-menu"));
    const browse = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Browse",
    )!;
    await waitFor(() => onScreen(browse), "Browse on screen");
    await userEvent.click(browse);
    await menuClosed(host);

    const sentence = seen(host, staleSentence);
    expect(sentence?.closest(".editor-browse") ?? null, "the sentence on screen in Browse").not.toBeNull();
    const lines = document.createRange();
    lines.selectNodeContents(sentence!);
    expect(lines.getClientRects()[0]!.top, "the first line's top").toBeGreaterThanOrEqual(
      one(host, ".editor-mobile-menu").getBoundingClientRect().bottom,
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it.each([800, 450])(
    "shows a failed save under Done while the caret is in a field at the foot of the scrolled panel, at 375 x %i",
    async (height) => {
      await page.viewport(375, height);
      const workspaceId = `workspace_phone_notice_panel_foot_${height}`;
      const { host } = await editHome(workspaceId);
      const field = await caretInPanel(host, `${homeId}.seo.description`, "foot");
      answerNextSave(failedSave);
      await userEvent.keyboard(" ok");
      await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
      await settled(() => field.getBoundingClientRect().top);

      const doneBottom = one(host, ".editor-side-done").getBoundingClientRect().bottom;
      const sentence = seen(panelNotice(host), failedSentence);
      expect(sentence, "the sentence is on screen").toBeDefined();
      expect(sentence!.getBoundingClientRect().top).toBeGreaterThanOrEqual(doneBottom);
      const save = seenButton(panelNotice(host), "Save");
      expect(save, "its button is on screen").toBeDefined();
      expect(save!.getBoundingClientRect().top, "its button is under Done").toBeGreaterThanOrEqual(doneBottom);
      expect(fieldClear(host, field), "the field is in view and not covered").toBe(true);
      expect(document.activeElement).toBe(field);
      await clearContentEditorOutbox(workspaceId);
    },
  );

  // A guard: a field directly under Done stays clear when the notice comes.
  it.each([800, 450])("keeps a field directly under Done clear when a failed save's notice comes, at 375 x %i", async (height) => {
    await page.viewport(375, height);
    const workspaceId = `workspace_phone_notice_panel_top_${height}`;
    const { host } = await editHome(workspaceId);
    const field = await caretInPanel(host, homeTitle, "under Done");
    answerNextSave(failedSave);
    await userEvent.keyboard(" ok");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
    await settled(() => field.getBoundingClientRect().top);
    expect(seen(panelNotice(host), failedSentence), "the sentence is on screen").toBeDefined();

    expect(fieldClear(host, field), "the field is in view and not covered").toBe(true);
    expect(document.activeElement).toBe(field);
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard. A shorter screen is the nearest stand-in for a phone keyboard:
  // no test opens a real one.
  it("keeps the field with the caret clear when the screen gets shorter while a failed save's notice is in the panel", async () => {
    const workspaceId = "workspace_phone_notice_panel_shorter";
    const { host } = await editHome(workspaceId);
    const field = await caretInPanel(host, homeTitle, "under Done");
    answerNextSave(failedSave);
    await userEvent.keyboard(" ok");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
    await settled(() => field.getBoundingClientRect().top);
    await page.viewport(375, 450);
    await settled(() => field.getBoundingClientRect().top);

    expect(seen(panelNotice(host), failedSentence), "the sentence is on screen").toBeDefined();
    expect(fieldClear(host, field), "the field is in view and not covered").toBe(true);
    expect(document.activeElement).toBe(field);
    await clearContentEditorOutbox(workspaceId);
  });

  // Guards. In a field taller than the free space, the notice can cover the
  // caret's line until the next key. Then the browser scrolls the caret's
  // line into view, and the panel's top scroll padding keeps it below the
  // notice.
  it.each(["first", "last"] as const)(
    "brings the caret on the %s line of a full-height field into view below the notice at the next key, at 375 x 450",
    async (line) => {
      await page.viewport(375, 450);
      const workspaceId = `workspace_phone_notice_tall_field_${line}`;
      const { host, route } = await editHome(workspaceId);
      const field = await caretInPanel(host, `${homeId}.seo.description`, "foot");
      expect(field.tagName, "the field is a textarea").toBe("TEXTAREA");
      const lines = Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`);
      await userEvent.fill(field, lines.join("\n"));
      await waitFor(() => editorStatus(host) === "saved", "the long text saved");
      const style = getComputedStyle(field);
      expect(field.getBoundingClientRect().height, "the field at its full height").toBeGreaterThanOrEqual(
        parseFloat(style.maxHeight) - 1,
      );
      expect(field.scrollHeight, "the text is longer than the field").toBeGreaterThan(field.clientHeight);

      // The caret on its line, and the field's top directly under Done.
      const caret = line === "first" ? 0 : field.value.length;
      field.setSelectionRange(caret, caret);
      field.scrollTop = line === "first" ? 0 : field.scrollHeight;
      const panel = one(host, ".editor-stage .editor-side");
      panel.scrollTop += field.getBoundingClientRect().top - one(host, ".editor-side-handle").getBoundingClientRect().bottom;

      answerNextSave(failedSave);
      await userEvent.keyboard("x");
      await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
      await settled(() => field.getBoundingClientRect().top);
      const notice = panelNotice(host);
      expect(seen(notice, failedSentence), "the sentence is on screen").toBeDefined();
      const noticeBottom = notice.getBoundingClientRect().bottom;
      expect(field.getBoundingClientRect().height, "the field is taller than the free space").toBeGreaterThan(
        window.innerHeight - noticeBottom,
      );
      const fieldTop = field.getBoundingClientRect().top;
      const scrollBefore = panel.scrollTop;
      if (line === "first") {
        const sheetTop = one<HTMLElement>(host, ".editor-side-top");
        console.log(
          `TEMP top height ${sheetTop.getBoundingClientRect().height}, offsetHeight ${sheetTop.offsetHeight}, scrollPaddingTop ${getComputedStyle(panel).scrollPaddingTop}`,
        );
      }

      // One real key. Its save waits, so the notice stays.
      route.holdAnswers();
      await userEvent.keyboard("y");
      await settled(() => panel.scrollTop + field.scrollTop);
      const lineHeight = parseFloat(style.lineHeight);
      expect(lineHeight, "the field's line height in pixels").toBeGreaterThan(0);
      const index = line === "first" ? 0 : lines.length - 1;
      const caretTop =
        field.getBoundingClientRect().top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop) +
        index * lineHeight -
        field.scrollTop;
      const numbers = `field top ${fieldTop}, notice bottom ${noticeBottom}, scrollTop ${scrollBefore} before and ${panel.scrollTop} after the key`;
      expect(caretTop, `the caret's line is below the notice (${numbers})`).toBeGreaterThanOrEqual(
        notice.getBoundingClientRect().bottom - 1,
      );
      expect(caretTop + lineHeight, `the caret's line is on the screen (${numbers})`).toBeLessThanOrEqual(
        window.innerHeight + 1,
      );
      expect(document.activeElement).toBe(field);
      route.release();
      await clearContentEditorOutbox(workspaceId);
    },
  );

  // A guard: when a save then works, the notice goes and the field with the
  // caret stays in view.
  it.each([800, 450])("keeps the field with the caret in view when the notice goes after a save that works, at 375 x %i", async (height) => {
    await page.viewport(375, height);
    const workspaceId = `workspace_phone_notice_panel_saved_${height}`;
    const { host, route } = await editHome(workspaceId);
    const field = await caretInPanel(host, `${homeId}.seo.description`, "foot");
    answerNextSave(failedSave);
    await userEvent.keyboard(" ok");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
    await settled(() => field.getBoundingClientRect().top);
    expect(seen(panelNotice(host), failedSentence), "the sentence is on screen").toBeDefined();

    // The next save goes to the route, and it works.
    const taken = route.bodies().length;
    await userEvent.keyboard("!");
    await waitFor(() => editorStatus(host) === "saved", "the save that works");
    await settled(() => field.getBoundingClientRect().top);
    expect(route.bodies().length, "the saves the route took").toBeGreaterThan(taken);

    for (const notice of noticesOf(host)) expect(notice.childElementCount).toBe(0);
    expect(fieldClear(host, field), "the field is in view and not covered").toBe(true);
    expect(document.activeElement).toBe(field);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the notice's button whole and below a long sentence that scrolls in its own box, at 375 x 450 with the panel open", async () => {
    await page.viewport(375, 450);
    const workspaceId = "workspace_phone_notice_long_sentence";
    const { host } = await editHome(workspaceId);
    answerNextSave(() => Promise.resolve(Response.json({ fields: { draft: longRefusal } }, { status: 422 })));
    await typeOnCanvas(host, "section_hero.title", "A refused save");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(longRefusal) === true, "the refusal");
    await openPanel(host);
    await menuClosed(host);

    const notice = panelNotice(host);
    const box = sentenceBox(notice);
    expect(box.scrollHeight, "the sentence is longer than its box can show").toBeGreaterThan(box.clientHeight);
    const buttons = [...notice.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length, "the notice's buttons").toBeGreaterThan(0);
    const frame = notice.getBoundingClientRect();
    const text = box.getBoundingClientRect();
    for (const button of buttons) {
      const shown = button.getBoundingClientRect();
      const whole = shown.top >= frame.top && shown.bottom <= Math.min(frame.bottom, window.innerHeight);
      expect(whole, "the whole button is on the screen").toBe(true);
      const overlaps = text.bottom > shown.top && text.top < shown.bottom && text.right > shown.left && text.left < shown.right;
      expect(overlaps, "a sentence box overlaps the button's box").toBe(false);
    }

    // The Owner scrolls the sentences to their end.
    box.scrollTop = box.scrollHeight;
    await settled(() => box.scrollTop);
    const lines = document.createRange();
    const sentences = [...box.querySelectorAll("p")];
    expect(sentences.length, "the sentences in the box").toBeGreaterThan(0);
    lines.selectNodeContents(sentences.at(-1)!);
    const last = [...lines.getClientRects()].at(-1)!;
    expect(last.bottom, "the last line in view at the end of the scroll").toBeLessThanOrEqual(box.getBoundingClientRect().bottom);
    expect(last.top).toBeGreaterThanOrEqual(box.getBoundingClientRect().top);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the usual failed-save sentence in full without a scroll, at 375 x 450 with the panel open", async () => {
    await page.viewport(375, 450);
    const workspaceId = "workspace_phone_notice_usual_sentence";
    const { host } = await editHome(workspaceId);
    answerNextSave(failedSave);
    await typeOnCanvas(host, "section_hero.title", "A failed save");
    await waitFor(() => one(host, ".editor-notes-immersive").textContent?.includes(failedSentence) === true, "the failed save");
    await openPanel(host);
    await menuClosed(host);

    const notice = panelNotice(host);
    const box = sentenceBox(notice);
    expect(box.scrollHeight - box.clientHeight, "the part of the sentence box that needs a scroll").toBeLessThanOrEqual(0);
    expect(seen(notice, failedSentence), "the sentence is on screen").toBeDefined();
    await clearContentEditorOutbox(workspaceId);
  });
});

// A refused save whose sentence is longer than the notice can show.
const longRefusal =
  "This draft could not be saved, because one of its sections holds a value that the site does not accept. " +
  "Check each section on this page, change the value that does not fit, and then press Save again. " +
  "Your other edits stay in this draft while you look, and nothing is sent until you press Save.";

// The left-out value of #525, on a third page.
const teamPageId = "page_team";
const teamSlug = `${teamPageId}.slug`;
const aboutSlug = `${secondPageId}.slug`;
const leftOut = "Not saved in Web address: “contact”. Another page already sits at /contact.";

function threePageSite(): SiteDefinition {
  const twoPages = withSecondPage();
  const team: SitePage = {
    id: teamPageId,
    slug: "team",
    title: "Team",
    seo: { title: "", description: "", keywords: [], shareImage: null },
    media: [],
    sections: [
      {
        id: "section_team_intro",
        type: "proof",
        variant: "panel",
        quote: "This section only gives the Team page a section.",
        attribution: "Team page fixture",
        metrics: [],
      },
    ],
  };
  return { ...twoPages, pages: [...twoPages.pages, team] };
}

// Every element a screen reader announces changes of: a live role, or
// aria-live with a value other than "off".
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
