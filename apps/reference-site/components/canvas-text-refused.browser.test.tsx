import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
} from "../src/content-editor-outbox";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  editorStatus,
  fakeRevisionsRoute,
  fieldText,
  mount,
  savesOfPathSince,
  unmountAll,
  waitFor,
  withFieldText,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";

/**
 * Issue #488 in a real browser: a canvas text that the check refuses is
 * never put back with no message.
 *
 * - The check refuses a canvas text that is empty or holds only white
 *   space. While the Owner types such a text, a message at the text says
 *   why, the text has `aria-invalid`, and a polite status region reads the
 *   message once.
 * - When the Owner leaves the text, or the editor locks, the text shows the
 *   draft's text, and a message says what was not saved. It stays until the
 *   Owner's next keystroke in the text.
 * - Escape drops the typing: the text shows the draft's text with no
 *   message.
 * - A refused text never goes into the draft, a save or the recovery
 *   record.
 *
 * Each case runs in English and in French page content. The dashboard's own
 * text is English (spec #291, decision 10), so every message is English.
 */

const blankText = "Enter at least one visible character.";
const changedElsewhere = "Another tab changed this text.";
const useOtherTabText = "Use the other tab's text";

/** The message while typing: the reason, then what happens on leaving. */
function whileTyping(reason: string): string {
  return `${reason} Not saved yet. If you leave this text now, it shows your draft's text again.`;
}

/** The message after leaving: the text that was not saved, then the reason. */
function afterLeaving(typed: string, reason: string): string {
  return typed === ""
    ? `Not saved: the text was empty. ${reason}`
    : `Not saved: “${typed}”. ${reason}`;
}

const heroTitle = "section_hero.title";
const heroEyebrow = "section_hero.eyebrow";
const heroSummary = "section_hero.summary";
const contactTitle = "section_contact.title";
const storyTitle = "section_story.props.title";
// The story section's image description. It is a side-panel field: the
// canvas does not edit it (foundry/page-components.tsx, inlineEditedTextFields).
const storyImageAlt = "section_story.props.imageAlt";

/** The installed site with a registered story section after the hero. */
function withStory(site: SiteDefinition): SiteDefinition {
  const story = {
    id: "section_story",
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
      notes: [{ id: "note_space", body: "the space between people", tone: "green" }],
      quote: "That is not accidental.",
      imageSrc: "/foundry-workshop.svg",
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
            sections: [candidate.sections[0]!, story, ...candidate.sections.slice(1)],
          }
        : candidate,
    ),
  };
}

/**
 * The installed site with the story section. In French, the site is in
 * English and French, and every text a test edits has French text.
 */
function startSite(language: Language): SiteDefinition {
  const site = withStory(installedSiteDefinition);
  if (language === "en") return site;
  const french: ReadonlyArray<readonly [string, string]> = [
    [heroTitle, "Un site qui évolue avec vous"],
    [heroEyebrow, "Votre site"],
    [heroSummary, "Apportez vos notes, nous faisons le reste."],
    [contactTitle, "Parlons de votre projet"],
    [storyTitle, "Comment ça marche"],
    [storyImageAlt, "Une présentatrice écrit au tableau."],
  ];
  return french.reduce(
    (draft, [path, text]) => withFieldText(draft, path, "fr", text),
    withFrench(site),
  );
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

function requireCanvasText(host: HTMLElement, fieldPath: string): HTMLElement {
  const target = canvasText(host, fieldPath);
  if (target === null) throw new Error(`no canvas text ${fieldPath}`);
  return target;
}

/** The message that describes a canvas text, read through `aria-describedby`. */
function describedBy(host: HTMLElement, fieldPath: string): string {
  const target = canvasText(host, fieldPath);
  const ids = target?.getAttribute("aria-describedby")?.split(/\s+/u) ?? [];
  return ids
    .map((id) => target!.ownerDocument.getElementById(id)?.textContent ?? "")
    .filter((text) => text !== "")
    .join(" ");
}

/** The polite status regions on the canvas that say `text`. */
function announcements(host: HTMLElement, text: string): HTMLElement[] {
  return [
    ...(canvasOf(host)?.querySelectorAll<HTMLElement>('[role="status"][aria-live="polite"]') ?? []),
  ].filter((element) => element.textContent === text);
}

/**
 * Writes one step of the test to the console, with the test's name and the
 * time since the page loaded, as evidence (as canvas-merge's #462 "observe"
 * does). Browser mode shows the console only for a failed test, so a test
 * that times out shows the last step it reached.
 */
function step(name: string, detail: Readonly<Record<string, unknown>> = {}): void {
  console.log(
    `#488 step ${JSON.stringify({
      test: expect.getState().currentTestName,
      step: name,
      ms: Math.round(performance.now()),
      ...detail,
    })}`,
  );
}

/** The element with the focus, looked for inside the canvas frame too. */
function focusedElement(): Element | null {
  const active = document.activeElement;
  if (active instanceof HTMLIFrameElement) {
    return active.contentDocument?.activeElement ?? active;
  }
  return active;
}

/** Checks that the canvas text shows `message` and that one status region reads it. */
async function expectMessage(host: HTMLElement, fieldPath: string, message: string): Promise<void> {
  step("message wait starts", { fieldPath, message, describedBy: describedBy(host, fieldPath) });
  await waitFor(() => describedBy(host, fieldPath) === message, `"${message}" at ${fieldPath}`);
  expect(requireCanvasText(host, fieldPath).getAttribute("aria-invalid")).toBe("true");
  expect(announcements(host, message)).toHaveLength(1);
}

/** Checks that the canvas text shows no message about a refused text. */
function expectNoMessage(host: HTMLElement, fieldPath: string): void {
  expect(describedBy(host, fieldPath)).toBe("");
  expect(requireCanvasText(host, fieldPath).getAttribute("aria-invalid")).toBe("false");
}

/** The "changed in another tab" message on a canvas text, if it shows. */
function changedMessage(host: HTMLElement, fieldPath: string): HTMLElement | null {
  const holder = canvasText(host, fieldPath)?.parentElement;
  return (
    [...(holder?.querySelectorAll<HTMLElement>("[data-changed-elsewhere]") ?? [])].find(
      (element) => element.textContent?.includes(changedElsewhere) === true,
    ) ?? null
  );
}

/** The text that a canvas text shows. */
function shown(host: HTMLElement, fieldPath: string): string {
  return canvasText(host, fieldPath)?.textContent ?? "";
}

/** Puts the caret in a canvas text, at its end, as the Owner does with a click. */
async function clickInto(host: HTMLElement, fieldPath: string): Promise<HTMLElement> {
  const target = requireCanvasText(host, fieldPath);
  target.scrollIntoView({ block: "center" });
  await userEvent.click(target);
  const focusNeeded = target.ownerDocument.activeElement !== target;
  step("clicked", {
    fieldPath,
    focusNeeded,
    focused: target.ownerDocument.activeElement?.tagName ?? null,
  });
  // A click in the canvas frame does not always leave the focus on the
  // text, so the text takes it here, as the #427 tests do.
  if (focusNeeded) target.focus();
  step("focused", { fieldPath, focusNeeded, hasFocus: target.ownerDocument.activeElement === target });
  // The caret goes to the end of the text, as InlineText's own button for
  // another tab's text puts it.
  const selection = target.ownerDocument.getSelection();
  selection?.selectAllChildren(target);
  selection?.collapseToEnd();
  expect(target.ownerDocument.activeElement).toBe(target);
  return target;
}

/**
 * Selects the story section the way the Owner does: a real click on a part
 * of the section that is not a canvas text. Puck selects the section, and
 * the side panel shows the story's image description field.
 *
 * In the canvas, Puck turns off pointer events inside a section, except for
 * canvas texts and other controls. So the click point must hit the section
 * element itself, and nothing in it.
 */
async function selectStorySection(host: HTMLElement): Promise<void> {
  const canvas = canvasOf(host);
  const section = canvas?.querySelector<HTMLElement>('[data-puck-component="section_story"]');
  if (canvas === null || canvas === undefined || section === null || section === undefined) {
    throw new Error("no story section in the canvas");
  }
  section.scrollIntoView({ block: "center" });
  const view = canvas.defaultView;
  if (view === null) throw new Error("no canvas window");
  const box = section.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, view.innerHeight);
  const left = Math.max(box.left, 0);
  const right = Math.min(box.right, view.innerWidth);
  // Points on a grid inside the part of the section that shows.
  const points: Array<readonly [number, number]> = [];
  for (let row = 1; row < 10; row += 1) {
    for (let column = 1; column < 10; column += 1) {
      points.push([
        left + ((right - left) * column) / 10,
        top + ((bottom - top) * row) / 10,
      ]);
    }
  }
  const point = points.find(([x, y]) => {
    const hit = canvas.elementFromPoint(x, y);
    return (
      hit === section &&
      hit.closest("[data-puck-overlay-portal], [data-inline-edit]") === null
    );
  });
  if (point === undefined) throw new Error("no part of the story section to click");
  const [x, y] = point;
  step("story selected", {
    x: Math.round(x - box.left),
    y: Math.round(y - box.top),
    target: canvas.elementFromPoint(x, y)?.tagName ?? null,
  });
  await userEvent.click(section, { position: { x: x - box.left, y: y - box.top } });
  await waitFor(
    () => host.querySelector(`.editor-side [data-field-path="${storyImageAlt}"] textarea`) !== null,
    "the story's image description field in the side panel",
  );
}

/**
 * Counts the saves of a canvas text since `mark`. The control save types in
 * the story's image description, a side-panel field. The page field list
 * (and so the default control field) shows only while no section is
 * selected, and a click on a canvas text selects its section. On a desktop,
 * the Owner has no sure way back to that list (#512).
 *
 * The canvas text must be left already, so the clicks that select the story
 * and type the control character are never the leave, the save or the
 * restore that a test checks. The check below fails the test when the text
 * still has the caret.
 */
async function savesOfCanvasTextSince(
  host: HTMLElement,
  route: FakeRevisionsRoute,
  language: Language,
  mark: number,
  fieldPath: string,
): Promise<number> {
  const text = requireCanvasText(host, fieldPath);
  expect(text.ownerDocument.activeElement).not.toBe(text);
  await selectStorySection(host);
  return savesOfPathSince(host, route, language, mark, fieldPath, storyImageAlt);
}

/** Selects all of the text that has the caret, and deletes it. */
async function emptyText(): Promise<void> {
  // ControlOrMeta is Meta on macOS and Control elsewhere.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  await userEvent.keyboard("{Backspace}");
  const focused = focusedElement();
  step("emptied", {
    focusedPath: focused?.getAttribute("data-field-path") ?? null,
    text: focused?.textContent ?? null,
  });
}

/** Types `text` one key at a time, 50 ms apart, as a person types. */
async function typeKeyByKey(text: string, afterEachKey?: (sofar: string) => void) {
  let sofar = "";
  for (const key of text) {
    await userEvent.keyboard(key);
    sofar += key;
    afterEachKey?.(sofar);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
}

/**
 * Every record the editor wrote to the recovery store in this test, as it
 * was written. The recovery store is the IndexedDB object store
 * "workspace-outbox" (src/content-editor-outbox.ts). Each test starts with
 * an empty list (see `beforeEach`).
 */
const recoveryWrites: unknown[] = [];

/** Records each write to the recovery store, then does the write. */
function observeRecoveryWrites(): void {
  recoveryWrites.length = 0;
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (this.name === "workspace-outbox") recoveryWrites.push(structuredClone(value));
    return key === undefined ? put.call(this, value) : put.call(this, value, key);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBlank(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

/**
 * The value at a field path in a composition's sections. The first segment
 * is the section's id. A segment in a list is the id of an item.
 */
function valueInSections(sections: unknown, path: string): unknown {
  let current: unknown = sections;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      current = current.find((item) => isRecord(item) && item.id === segment);
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Whether a page composition holds a blank text at `path`. */
function compositionHoldsBlank(composition: unknown, path: string): boolean {
  return isRecord(composition) && isBlank(valueInSections(composition.components, path));
}

/** A recovery edit's value read as a page composition, if it is one. */
function compositionIn(value: unknown): unknown {
  if (typeof value !== "string" || !value.startsWith("{")) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Whether a list of edits holds a blank text for `path`: as the edit's own
 * value, or inside a page composition. A recovery record keeps a change to
 * a page's sections as one edit whose path is the page's slot id and whose
 * value is the composition, so in the default language a registered
 * section's text travels there (src/content-editor-recovery.ts).
 */
function editsHoldBlank(edits: unknown, path: string): boolean {
  if (!Array.isArray(edits)) return false;
  return edits.some(
    (edit) =>
      isRecord(edit) &&
      ((edit.path === path && isBlank(edit.value)) ||
        compositionHoldsBlank(compositionIn(edit.value), path)),
  );
}

/**
 * Whether one recovery record holds a blank text for `path`: in its edits,
 * in its newer edits, or in the save body of its attempt (the field edits
 * and the page compositions).
 */
function recordHoldsBlank(record: Record<string, unknown>, path: string): boolean {
  if (editsHoldBlank(record.edits, path) || editsHoldBlank(record.newerEdits, path)) {
    return true;
  }
  const attempt = record.attempt;
  if (!isRecord(attempt) || typeof attempt.body !== "string") return false;
  const body = JSON.parse(attempt.body) as unknown;
  if (!isRecord(body)) return false;
  return (
    editsHoldBlank(body.edits, path) ||
    (Array.isArray(body.compositions) &&
      body.compositions.some((composition) => compositionHoldsBlank(composition, path)))
  );
}

/**
 * Whether the recovery store ever held a blank text for `path` in this
 * test: in any record written since the test started, or in a record
 * stored now. A check of the last record only would miss a blank text that
 * a later write replaced.
 */
async function recoveryHoldsBlank(workspaceId: string, path: string): Promise<boolean> {
  const stored = await listContentEditorOutboxRecords(workspaceId);
  return [...recoveryWrites, ...stored].some(
    (record) =>
      isRecord(record) &&
      typeof record.workspaceId === "string" &&
      (record.workspaceId === workspaceId || record.workspaceId.startsWith(`${workspaceId}::`)) &&
      recordHoldsBlank(record, path),
  );
}

/** The values of every save of `path`, in order. */
function savedValues(route: FakeRevisionsRoute, path: string): string[] {
  return route
    .bodies()
    .flatMap((edits) => edits.filter((edit) => edit.path === path).map((edit) => edit.value));
}

function undoButton(host: HTMLElement): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Undo",
  );
  if (button === undefined) throw new Error("no Undo button");
  return button;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
  observeRecoveryWrites();
});

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a canvas text the check refuses, in $name (#488)", ({ language }) => {
  /** Opens the editor on the home page, in edit mode, with the canvas drawn. */
  async function open(name: string): Promise<{
    route: FakeRevisionsRoute;
    editor: MountedEditor;
    workspaceId: string;
  }> {
    const workspaceId = `workspace_canvas_text_refused_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    const edit = [...editor.host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")].find(
      (button) => button.textContent === "Edit",
    );
    expect(edit).toBeDefined();
    await userEvent.click(edit!);
    await waitFor(() => canvasText(editor.host, heroTitle) !== null, "the hero title on the canvas");
    await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title on the canvas");
    step("opened", { workspaceId });
    return { route, editor, workspaceId };
  }

  it("says why an empty text is not saved while the Owner types, and saves the new text the Owner then types", async () => {
    const { route, editor, workspaceId } = await open("retype");
    const mark = route.bodies().length;
    const target = await clickInto(editor.host, heroTitle);
    await emptyText();
    expect(shown(editor.host, heroTitle)).toBe("");
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    await typeKeyByKey("A new title", (sofar) => {
      expect(shown(editor.host, heroTitle)).toBe(sofar);
    });
    expectNoMessage(editor.host, heroTitle);

    target.blur();
    await waitFor(
      () => fieldText(route.stored(), heroTitle, language) === "A new title",
      "the new title to be saved",
    );
    expectNoMessage(editor.host, heroTitle);
    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(1);
    expect(savedValues(route, heroTitle).some((value) => value.trim() === "")).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // The save count must see a registered section's text. In the default
  // language a save sends that text in the page composition, not in a field
  // edit, so a count of field edits alone would give 0 here.
  it("counts one save when the Owner types a valid new text in a registered section's text and leaves it", async () => {
    const { route, editor, workspaceId } = await open("story_title_saved");
    const mark = route.bodies().length;
    const target = await clickInto(editor.host, storyTitle);
    await userEvent.keyboard("!");
    const typed = shown(editor.host, storyTitle);
    expect(typed.endsWith("!")).toBe(true);

    target.blur();
    await waitFor(
      () => fieldText(route.stored(), storyTitle, language) === typed,
      "the new story title to be saved",
    );
    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, storyTitle)).toBe(1);
    await clearContentEditorOutbox(workspaceId);
  });

  describe.each([
    { kind: "a typed section's one-line text", path: heroTitle },
    { kind: "a typed section's text of more lines", path: heroSummary },
    { kind: "the call-to-action title", path: contactTitle },
    { kind: "a registered section's text", path: storyTitle },
  ])("in $kind", ({ path }) => {
    it("shows the draft's text and says the empty text was not saved when the Owner leaves it, keeps that message until the next keystroke, and makes zero saves", async () => {
      const { route, editor, workspaceId } = await open(`leave_${path.replace(/\W/gu, "_")}`);
      const before = shown(editor.host, path);
      expect(before).not.toBe("");
      const mark = route.bodies().length;

      const target = await clickInto(editor.host, path);
      await emptyText();
      await expectMessage(editor.host, path, whileTyping(blankText));

      target.blur();
      await waitFor(() => shown(editor.host, path) === before, "the draft's text on the canvas");
      await expectMessage(editor.host, path, afterLeaving("", blankText));

      // Back in the text with no keystroke: the message stays.
      await clickInto(editor.host, path);
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      expect(describedBy(editor.host, path)).toBe(afterLeaving("", blankText));

      // The next keystroke ends it. Escape then drops that keystroke.
      await userEvent.keyboard("!");
      step("message wait starts", { fieldPath: path, message: "", describedBy: describedBy(editor.host, path) });
      await waitFor(() => describedBy(editor.host, path) === "", "the message to go");
      expectNoMessage(editor.host, path);
      await userEvent.keyboard("{Escape}");
      await waitFor(() => shown(editor.host, path) === before, "the draft's text after Escape");

      expect(await savesOfCanvasTextSince(editor.host, route, language, mark, path)).toBe(0);
      expect(fieldText(route.stored(), path, language)).toBe(before);
      expect(await recoveryHoldsBlank(workspaceId, path)).toBe(false);
      await clearContentEditorOutbox(workspaceId);
    });
  });

  it("quotes a text of only spaces when the Owner presses Enter, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("spaces");
    const before = shown(editor.host, heroTitle);
    const mark = route.bodies().length;
    await clickInto(editor.host, heroTitle);
    await emptyText();
    await userEvent.keyboard("   ");
    expect(shown(editor.host, heroTitle)).toBe("   ");
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    await userEvent.keyboard("{Enter}");
    await waitFor(() => shown(editor.host, heroTitle) === before, "the draft's text on the canvas");
    await expectMessage(editor.host, heroTitle, afterLeaving("   ", blankText));
    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(before);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  /** Another tab saves a new hero title, and the editor gets the new head. */
  function otherTabSavesTitle(route: FakeRevisionsRoute, editor: MountedEditor): string {
    const otherTitle = language === "en" ? "Another tab's title" : "Le titre d'un autre onglet";
    const next = withFieldText(route.stored(), heroTitle, language, otherTitle);
    const revision = route.saveElsewhere(next);
    editor.receive(next, revision);
    return otherTitle;
  }

  it("keeps both messages when another tab changes the text that shows a refused text, and the button loads the other tab's text with no message about the refused text", async () => {
    const { route, editor, workspaceId } = await open("other_tab_button");
    const mark = route.bodies().length;
    await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    const otherTitle = otherTabSavesTitle(route, editor);
    await waitFor(() => changedMessage(editor.host, heroTitle) !== null, "the other tab's message");
    expect(shown(editor.host, heroTitle)).toBe("");
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    const button = [...changedMessage(editor.host, heroTitle)!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === useOtherTabText,
    );
    expect(button).toBeDefined();
    await userEvent.click(button!);
    await waitFor(() => shown(editor.host, heroTitle) === otherTitle, "the other tab's title");
    expect(changedMessage(editor.host, heroTitle)).toBeNull();
    expectNoMessage(editor.host, heroTitle);
    expect(announcements(editor.host, afterLeaving("", blankText))).toHaveLength(0);

    // The button puts the caret back in the text. The Owner then leaves it.
    // The button dropped the typing, so leaving sends nothing.
    requireCanvasText(editor.host, heroTitle).blur();
    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(otherTitle);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the other tab's text and quotes the refused text when the Owner leaves after the other tab's message, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("other_tab_leave");
    const mark = route.bodies().length;
    const target = await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    const otherTitle = otherTabSavesTitle(route, editor);
    await waitFor(() => changedMessage(editor.host, heroTitle) !== null, "the other tab's message");

    target.blur();
    await waitFor(() => shown(editor.host, heroTitle) === otherTitle, "the other tab's title");
    await expectMessage(editor.host, heroTitle, afterLeaving("", blankText));
    expect(changedMessage(editor.host, heroTitle)).toBeNull();

    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(otherTitle);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps the message after leaving when another tab then changes the text, until the Owner's next keystroke, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("other_tab_after_leaving");
    const before = shown(editor.host, heroTitle);
    const mark = route.bodies().length;
    const target = await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    target.blur();
    await waitFor(() => shown(editor.host, heroTitle) === before, "the draft's text on the canvas");
    await expectMessage(editor.host, heroTitle, afterLeaving("", blankText));

    // Another tab changes the text that shows only the message after leaving.
    const otherTitle = otherTabSavesTitle(route, editor);
    await waitFor(() => shown(editor.host, heroTitle) === otherTitle, "the other tab's title");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(describedBy(editor.host, heroTitle)).toBe(afterLeaving("", blankText));
    expect(requireCanvasText(editor.host, heroTitle).getAttribute("aria-invalid")).toBe("true");

    // The next keystroke ends it. Escape then drops that keystroke.
    await clickInto(editor.host, heroTitle);
    await userEvent.keyboard("!");
    step("message wait starts", { fieldPath: heroTitle, message: "", describedBy: describedBy(editor.host, heroTitle) });
    await waitFor(() => describedBy(editor.host, heroTitle) === "", "the message to go");
    expectNoMessage(editor.host, heroTitle);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => shown(editor.host, heroTitle) === otherTitle, "the other tab's title after Escape");

    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(otherTitle);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("shows the draft's text and quotes the refused text when a conflict locks the editor, and sends no save with the refused text", async () => {
    const { route, editor, workspaceId } = await open("conflict");
    const before = shown(editor.host, heroTitle);
    route.holdAnswers();
    route.refuseNextWithConflict();

    // An accepted edit of the eyebrow starts a save. Its answer, a
    // conflict, waits.
    const bodiesBefore = route.bodies().length;
    const eyebrow = await clickInto(editor.host, heroEyebrow);
    await userEvent.keyboard("!");
    eyebrow.blur();
    await waitFor(() => route.bodies().length > bodiesBefore, "the save of the eyebrow");

    const title = await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    route.release();
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    await waitFor(() => shown(editor.host, heroTitle) === before, "the draft's title in the locked text");
    await expectMessage(editor.host, heroTitle, afterLeaving("", blankText));
    expect(requireCanvasText(editor.host, heroTitle).isContentEditable).toBe(false);
    expect(title.isConnected).toBe(true);
    expect(savedValues(route, heroTitle)).toEqual([]);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps another tab's message beside the message after leaving when a conflict locks the text", async () => {
    const { route, editor, workspaceId } = await open("conflict_other_tab");
    // The answer of every save waits until the end of the test. So the
    // Owner's eyebrow is not saved when the other tab's eyebrow arrives.
    route.holdAnswers();

    // The hold ends also when a check fails, so the next test and the
    // unmount do not wait for it.
    try {
      // An accepted edit of the eyebrow starts a save. Its answer waits.
      const bodiesBefore = route.bodies().length;
      const eyebrow = await clickInto(editor.host, heroEyebrow);
      await userEvent.keyboard("!");
      eyebrow.blur();
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the eyebrow");
      step("eyebrow save sent");

      await clickInto(editor.host, heroTitle);
      await emptyText();
      await expectMessage(editor.host, heroTitle, whileTyping(blankText));

      // Another tab changes the title: its message shows (#462). The title
      // has no edit of the Owner's, so this is no conflict.
      const otherTitle = otherTabSavesTitle(route, editor);
      await waitFor(() => changedMessage(editor.host, heroTitle) !== null, "the other tab's message");
      step("other tab's title message", { status: editorStatus(editor.host) });
      expect(editorStatus(editor.host)).not.toBe("conflict");

      // Another tab then changes the eyebrow too. The Owner's eyebrow is not
      // saved yet, so this is a conflict, and the editor locks (#462).
      const otherEyebrow = language === "en" ? "Another tab's eyebrow" : "Le surtitre d'un autre onglet";
      const next = withFieldText(route.stored(), heroEyebrow, language, otherEyebrow);
      editor.receive(next, route.saveElsewhere(next));
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      step("conflict");
      await waitFor(() => shown(editor.host, heroTitle) === otherTitle, "the draft's title in the locked text");
      step("locked title shows the draft's title");
      await expectMessage(editor.host, heroTitle, afterLeaving("", blankText));
      step("message after leaving");
      expect(changedMessage(editor.host, heroTitle)?.textContent).toContain(changedElsewhere);
      expect(requireCanvasText(editor.host, heroTitle).isContentEditable).toBe(false);
      expect(savedValues(route, heroTitle)).toEqual([]);
      expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    } finally {
      route.release();
    }
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard, not a fail-first test: on main too, a refused text makes no
  // undo step.
  it("undoes the Owner's last accepted edit with Undo after a refused text, and leaves the refused text out", async () => {
    const { route, editor, workspaceId } = await open("undo");
    const eyebrowBefore = shown(editor.host, heroEyebrow);
    const titleBefore = shown(editor.host, heroTitle);
    const mark = route.bodies().length;

    const eyebrow = await clickInto(editor.host, heroEyebrow);
    await userEvent.keyboard("!");
    eyebrow.blur();
    await waitFor(
      () => fieldText(route.stored(), heroEyebrow, language) === `${eyebrowBefore}!`,
      "the eyebrow to be saved",
    );

    const title = await clickInto(editor.host, heroTitle);
    await emptyText();
    title.blur();
    await waitFor(() => shown(editor.host, heroTitle) === titleBefore, "the draft's title");

    await userEvent.click(undoButton(editor.host));
    await waitFor(() => shown(editor.host, heroEyebrow) === eyebrowBefore, "the eyebrow after Undo");
    expect(shown(editor.host, heroTitle)).toBe(titleBefore);
    await waitFor(
      () => fieldText(route.stored(), heroEyebrow, language) === eyebrowBefore,
      "the eyebrow after Undo to be saved",
    );
    // The navigation label is a safe control field here: after Undo the
    // editor is built again, and the page field list shows (#490).
    expect(await savesOfPathSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(titleBefore);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  it("drops a refused text with Escape: the text shows the draft's text with no message, and makes zero saves", async () => {
    const { route, editor, workspaceId } = await open("escape");
    const before = shown(editor.host, heroTitle);
    const mark = route.bodies().length;
    await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    await userEvent.keyboard("{Escape}");
    await waitFor(() => shown(editor.host, heroTitle) === before, "the draft's text on the canvas");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expectNoMessage(editor.host, heroTitle);
    expect(announcements(editor.host, afterLeaving("", blankText))).toHaveLength(0);

    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(before);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });

  // Escape is a key the Owner presses in the text, so it ends the message
  // after leaving too, with no other keystroke.
  it("clears the message after leaving with Escape when the Owner clicks back into the text: the draft's text, no message, and zero saves", async () => {
    const { route, editor, workspaceId } = await open("escape_after_leaving");
    const before = shown(editor.host, heroTitle);
    const mark = route.bodies().length;
    const target = await clickInto(editor.host, heroTitle);
    await emptyText();
    await expectMessage(editor.host, heroTitle, whileTyping(blankText));

    target.blur();
    await waitFor(() => shown(editor.host, heroTitle) === before, "the draft's text on the canvas");
    await expectMessage(editor.host, heroTitle, afterLeaving("", blankText));

    await clickInto(editor.host, heroTitle);
    await userEvent.keyboard("{Escape}");
    step("message wait starts", { fieldPath: heroTitle, message: "", describedBy: describedBy(editor.host, heroTitle) });
    await waitFor(() => describedBy(editor.host, heroTitle) === "", "the message to go");
    expect(shown(editor.host, heroTitle)).toBe(before);
    expectNoMessage(editor.host, heroTitle);

    expect(await savesOfCanvasTextSince(editor.host, route, language, mark, heroTitle)).toBe(0);
    expect(fieldText(route.stored(), heroTitle, language)).toBe(before);
    expect(await recoveryHoldsBlank(workspaceId, heroTitle)).toBe(false);
    await clearContentEditorOutbox(workspaceId);
  });
});
