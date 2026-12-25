import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition, type SitePage } from "@humber-foundry/site-definition";

import { clearContentEditorOutbox, writeContentEditorOutbox } from "../src/content-editor-outbox";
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
 * - "Saving…" and "Saved" stay in the Menu sheet.
 * - The notice takes its own room. When it comes, the canvas text with the
 *   caret stays where it is on the screen, and typing goes on in it. A line
 *   with the caret at the top of the page stays in view under the notice.
 * - A conflict that comes while the panel sheet is open closes the sheet,
 *   so the notice and its button can be reached.
 * - The Menu dot is red for a conflict, and the closed Menu sheet casts no
 *   shadow.
 */

const refusedSentence = "Review the highlighted fields.";
const conflictSentence =
  "This draft changed somewhere else — maybe in another tab. Reload the latest before continuing.";
const staleSentence =
  "This workspace is based on an older production version. Start a fresh workspace to edit the current site; this draft will remain preserved.";
// The Menu sheet's sentence for a conflict that came with another tab's save.
const externalConflictSentence = "Text you have not saved was changed elsewhere.";
const recoveredSentence =
  "Unsaved browser edits were recovered, but some overlap newer values. Resolve each one before saving.";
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

/** Types into a canvas text the way the owner does: the value commits on blur. */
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
  await waitFor(() => onScreen(one(host, ".editor-menu-page-options")), "Page options on screen");
  await userEvent.click(one(host, ".editor-menu-page-options"));
  await waitFor(() => onScreen(one(host, ".editor-side-done")), "the open panel sheet");
}

function pageGroup(host: HTMLElement): HTMLElement {
  const group = [...host.querySelectorAll<HTMLElement>(".editor-group")].find(
    (candidate) => candidate.querySelector(".editor-group-name")?.textContent === "Page",
  );
  if (group === undefined) throw new Error("no Page group");
  return group;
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
    for (const notice of host.querySelectorAll(".editor-save-notice")) expect(notice.childElementCount).toBe(0);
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

    const notice = host.querySelector(".editor-side > .editor-save-notice")?.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    const covered = notice !== undefined && box.bottom > notice.top && box.top < notice.bottom;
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

  it("shows recovered edits that overlap newer values while Menu is closed", async () => {
    const workspaceId = "workspace_phone_notice_recovered";
    await clearContentEditorOutbox(workspaceId);
    const home = homePage(installedSiteDefinition);
    // Another tab saved a different page name, so the recovered page name
    // overlaps a newer value.
    const start: SiteDefinition = {
      ...installedSiteDefinition,
      pages: installedSiteDefinition.pages.map((candidate) =>
        candidate.id === home.id ? { ...candidate, title: "A page name saved in another tab" } : candidate,
      ),
    };
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: [{ path: homeTitle, baseValue: home.title, value: "The owner's page name" }],
    });
    fakeRevisionsRoute(start);
    const { host } = mount(workspaceId, start, "en", homeId, 3);
    await waitFor(
      () => one(host, ".editor-notes-immersive").textContent?.includes(recoveredSentence) === true,
      "the recovery message",
    );
    expect(one(host, ".editor-controls").getBoundingClientRect().bottom).toBeLessThanOrEqual(0);

    expect(seen(host, recoveredSentence), "the sentence is on screen").toBeDefined();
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
    for (const notice of host.querySelectorAll(".editor-save-notice")) expect(notice.childElementCount).toBe(0);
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
});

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

/**
 * Every text a polite status region took, in order: one entry per
 * announcement. A region hidden with `visibility` is not read by a screen
 * reader, so its text is not counted.
 */
function recordAnnouncements(host: HTMLElement): { texts: string[]; stop(): void } {
  const texts: string[] = [];
  const last = new Map<Element, string>();
  const read = () => {
    for (const region of host.querySelectorAll('[role="status"][aria-live="polite"]')) {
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
