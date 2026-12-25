import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  createRichTextDocumentFromPlainText,
  editorLanguageView,
  homePage,
  listEditableSiteFields,
  pageFieldPath,
  setTranslation,
  type RichTextDocument,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  mount,
  savesOfPathSoFar,
  selectSectionByClick,
  unmountAll,
  waitFor,
  withFrench,
  type FakeRevisionsRoute,
  type Language,
  type MountedEditor,
} from "../src/test-support/page-field-harness";
import { afterRichTextClick, clickRichText } from "../src/test-support/rich-text-focus";

/**
 * Issue #516 in a real browser, on the canvas and in the side panel: the
 * Owner empties the required rich-text body of the call to action.
 *
 * Before #516 the canvas drew the blank section, the section failed its
 * check while it was drawn, and the whole editor stopped. Now both places
 * check the body with the section's own check before it goes to the
 * canvas, as the page field list does:
 *
 * - While the Owner is in the body, a message says why, and the body has
 *   `aria-invalid`. Nothing is sent.
 * - When the Owner leaves the body, or the editor locks, the body shows the
 *   draft's text, and a message says what was not saved. A body with a
 *   picture and no words has its own sentence.
 * - The canvas uses the canvas sentences (#488). The side panel uses the
 *   page field sentences (#485). When the side-panel body goes from view,
 *   the editor's status line says it (#506).
 * - The Owner's other changes keep saving.
 *
 * Each case runs with English and with French page content. The dashboard's
 * own text is English (spec #291, decision 10), so every message is English.
 */

const blankText = "Enter at least one visible character.";

/** The canvas message while the Owner is in the body (#488). */
function canvasWhileTyping(reason: string): string {
  return `${reason} Not saved yet. If you leave this text now, it shows your draft's text again.`;
}

/** The side-panel message while the Owner is in the body (#485). */
function fieldWhileTyping(reason: string): string {
  return `${reason} Not saved yet. If you leave this field now, it shows your draft's text again.`;
}

const canvasEmptyAfterLeaving = `Not saved: the text was empty. ${blankText}`;
const fieldEmptyAfterLeaving = `Not saved: an empty field. ${blankText}`;
const pictureAfterLeaving = `Not saved: the text had a picture but no words. ${blankText}`;

const home = homePage(installedSiteDefinition);
const callToAction = home.sections.find((section) => section.type === "callToAction");
if (callToAction === undefined) throw new Error("no call to action section on the home page");
const ctaId = callToAction.id;
const body = pageFieldPath(home, `${ctaId}.body`);
const title = pageFieldPath(home, `${ctaId}.title`);
// Another section, whose side panel shows a text field.
const otherSectionId = "section_proof";
const otherSectionField = "section_proof.attribution";

/** The installed site, with the body set to `document` in the content language. */
function startSite(language: Language, document?: RichTextDocument): SiteDefinition {
  if (language === "fr") {
    const withTitle = setTranslation(
      withFrench(installedSiteDefinition),
      "fr",
      title,
      "Parlons de votre projet",
      installedPageComponentRegistry,
    );
    return setTranslation(
      withTitle,
      "fr",
      body,
      document ?? createRichTextDocumentFromPlainText("Apportez vos notes."),
      installedPageComponentRegistry,
    );
  }
  if (document === undefined) return installedSiteDefinition;
  return {
    ...installedSiteDefinition,
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id !== home.id
        ? candidate
        : {
            ...candidate,
            sections: candidate.sections.map((section) =>
              section.id === ctaId && section.type === "callToAction"
                ? { ...section, body: document }
                : section,
            ),
          },
    ),
  };
}

/** A body with a picture and the one word "x". */
const pictureAndWord: RichTextDocument = {
  ...createRichTextDocumentFromPlainText("x"),
  children: [
    { type: "image", src: "/api/media/asset_516_picture", alt: "A boat" },
    { type: "paragraph", children: [{ type: "text", text: "x", marks: [] }] },
  ],
};

/** A field's stored value as the Owner sees it in `language`. */
function shownInDraft(definition: SiteDefinition, path: string, language: Language): string | undefined {
  const view = editorLanguageView(definition, language, installedPageComponentRegistry).definition;
  return listEditableSiteFields(view, installedPageComponentRegistry).find(
    (field) => field.path === path,
  )?.value;
}

function canvasOf(host: HTMLElement): Document {
  const canvas = host.querySelector("iframe")?.contentDocument;
  if (canvas === null || canvas === undefined) throw new Error("no canvas");
  return canvas;
}

/** The body's editable text on the canvas, or null. */
function canvasBody(host: HTMLElement): HTMLElement | null {
  return (
    host.querySelector("iframe")?.contentDocument?.getElementById(`${ctaId}-rendered-body-editor`) ??
    null
  );
}

/** The canvas frame element, in the test document. */
function canvasFrame(host: HTMLElement): HTMLIFrameElement {
  const frame = host.querySelector("iframe");
  if (frame === null) throw new Error("no canvas frame");
  return frame;
}

/**
 * A real click on `target`, an element in the canvas frame.
 *
 * `userEvent.click(element)` makes a selector from the element in its own
 * document. It does not add a step into the canvas frame, so Playwright
 * looks for the selector in the test document. For a canvas element, it can
 * find no element or a different element, such as a side-panel field with
 * the same label. So the click goes to the canvas frame element, which is in
 * the test document, at a point where the canvas shows `target`.
 *
 * When the click goes into a rich-text body, give it as `richTextBody`.
 * Then the click also waits until ProseMirror has taken the focus, before
 * the test presses a key (#505).
 */
async function clickInCanvas(
  host: HTMLElement,
  target: HTMLElement,
  what: string,
  richTextBody?: HTMLElement,
): Promise<void> {
  const frame = canvasFrame(host);
  const canvas = frame.contentDocument;
  const view = canvas?.defaultView;
  if (canvas === null || canvas === undefined || view === null || view === undefined) {
    throw new Error("no canvas window");
  }
  // The pages scroll smoothly (globals.css), so the scrolls here are instant:
  // the boxes below must not move after they are read.
  target.scrollIntoView({ block: "center", behavior: "instant" });
  frame.scrollIntoView({ block: "center", behavior: "instant" });
  const box = target.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, view.innerHeight);
  const left = Math.max(box.left, 0);
  const right = Math.min(box.right, view.innerWidth);
  const frameBox = frame.getBoundingClientRect();
  // The canvas can be drawn at a scale. These convert a canvas point to a
  // point in the test document.
  const scaleX = frameBox.width / frame.offsetWidth;
  const scaleY = frameBox.height / frame.offsetHeight;
  const outer = (x: number, y: number): readonly [number, number] => [
    (frame.clientLeft + x) * scaleX,
    (frame.clientTop + y) * scaleY,
  ];
  // Points on a grid inside the part of the target that shows.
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
    if (hit === null || (hit !== target && !target.contains(hit))) return false;
    const [outerX, outerY] = outer(x, y);
    return document.elementFromPoint(frameBox.left + outerX, frameBox.top + outerY) === frame;
  });
  expect(point, `a point of ${what} that a click reaches`).toBeDefined();
  const [x, y] = outer(point![0], point![1]);
  await userEvent.click(frame, { position: { x, y } });
  if (richTextBody !== undefined) await afterRichTextClick(richTextBody);
}

/**
 * Checks that the caret is in `field` on the canvas: it has the focus in
 * the canvas, the canvas frame has the focus in the test document, and the
 * side-panel body (if it shows) does not have the focus.
 */
function expectCaretOnCanvas(host: HTMLElement, field: HTMLElement, what: string): void {
  expect(field.ownerDocument.activeElement, `${what} with the caret in the canvas`).toBe(field);
  expect(document.activeElement, `the canvas frame with the focus, for ${what}`).toBe(canvasFrame(host));
  const panel = panelBody(host);
  if (panel !== null) {
    expect(document.activeElement, `the side-panel body without the focus, for ${what}`).not.toBe(panel);
  }
}

/** The body's editable text in the side panel, or null. */
function panelBody(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(
    `.editor-side [data-field-path="${body}"] [contenteditable]`,
  );
}

/** The text of every element that describes `field`, read through `aria-describedby`. */
function describedBy(field: HTMLElement): string {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(/\s+/u)
    .map((id) => (id === "" ? "" : (field.ownerDocument.getElementById(id)?.textContent ?? "")))
    .filter((text) => text !== "")
    .join(" ");
}

/** The polite status regions in the dashboard and in the canvas that say `text`. */
function announcements(host: HTMLElement, text: string): HTMLElement[] {
  return [document, canvasOf(host)].flatMap((root) =>
    [...root.querySelectorAll<HTMLElement>('[role="status"][aria-live="polite"]')].filter(
      (element) => element.textContent === text,
    ),
  );
}

/** The editor's status line: every message above the canvas that shows. */
function statusLine(host: HTMLElement): string[] {
  return [
    ...host.querySelectorAll<HTMLElement>(".visual-component-editor > .editor-message"),
  ].map((element) => element.textContent ?? "");
}

/** Checks that `field` is described by `message`, is invalid, and that one status region reads it. */
async function expectMessage(host: HTMLElement, field: () => HTMLElement | null, message: string): Promise<void> {
  await waitFor(() => {
    const shown = field();
    return shown !== null && describedBy(shown).includes(message);
  }, `"${message}" at the call to action body`);
  expect(field()!.getAttribute("aria-invalid")).toBe("true");
  expect(announcements(host, message)).toHaveLength(1);
}

/** Selects all the text of the body that has the caret. */
async function selectAll(): Promise<void> {
  // ControlOrMeta is Meta on macOS and Control elsewhere.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
}

async function typeKeyByKey(text: string, afterEachKey?: (sofar: string) => void): Promise<void> {
  let sofar = "";
  for (const key of text) {
    await userEvent.keyboard(key);
    sofar += key;
    afterEachKey?.(sofar);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
}

beforeEach(async () => {
  await page.viewport(1440, 900);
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
  { languageName: "English", language: "en" as const },
  { languageName: "French", language: "fr" as const },
])("the call to action body made blank on the canvas and in the side panel, in $languageName (#516)", ({ language }) => {
  const newWords = { en: "Write to us", fr: "Écrivez-nous" }[language];

  // The errors that reach the window or the canvas window uncaught during
  // one test. Before #516 the editor threw one when the canvas drew the
  // blank body. `firstUncaught` resolves at the first of them.
  let uncaught: unknown[] = [];
  let firstUncaught: Promise<void> = Promise.resolve();
  let resolveFirstUncaught: () => void = () => undefined;
  const recordUncaught = (event: ErrorEvent) => {
    uncaught.push(event.error ?? event.message);
    resolveFirstUncaught();
  };
  beforeEach(() => {
    uncaught = [];
    firstUncaught = new Promise<void>((resolve) => {
      resolveFirstUncaught = () => resolve();
    });
    window.addEventListener("error", recordUncaught);
  });
  afterEach(() => {
    window.removeEventListener("error", recordUncaught);
  });

  /**
   * Does `action`, and then checks that no error reached the window
   * uncaught. Before #516 the key that made the body empty stopped the
   * editor. An uncaught error ends the wait at once, so the test fails at
   * this check.
   */
  async function actOrCrash(name: string, action: () => Promise<unknown>): Promise<void> {
    await Promise.race([action(), firstUncaught]);
    expect(uncaught, `uncaught errors after ${name}`).toEqual([]);
  }

  /** Checks at once that the body editor is still on the page, as the same element. */
  function expectBodyEditorStays(field: HTMLElement): void {
    expect(field.isConnected, "the call to action body editor after the body is emptied").toBe(true);
  }

  /** Empties the body that has the caret, as the Owner does. */
  async function emptyBody(): Promise<void> {
    await selectAll();
    await userEvent.keyboard("{Backspace}");
  }

  /** Opens the editor on the home page, in edit mode, with the canvas body drawn. */
  async function open(
    name: string,
    document?: RichTextDocument,
  ): Promise<{ route: FakeRevisionsRoute; editor: MountedEditor; workspaceId: string; shown: string }> {
    const workspaceId = `workspace_cta_body_refused_${name}_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language, document);
    const shown = shownInDraft(start, body, language);
    expect(shown, "the start text of the call to action body").toBeTruthy();
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => canvasBody(editor.host) !== null, "the call to action body on the canvas");
    // The canvas has its own window. It goes with the editor after the test.
    canvasOf(editor.host).defaultView?.addEventListener("error", recordUncaught);
    return { route, editor, workspaceId, shown: shown! };
  }

  /** Puts the caret in the canvas body, with a real click. */
  async function clickIntoCanvasBody(host: HTMLElement): Promise<HTMLElement> {
    const field = canvasBody(host)!;
    await clickInCanvas(host, field, "the canvas body", field);
    expectCaretOnCanvas(host, field, "the canvas body");
    return field;
  }

  /** Selects the call to action, and puts the caret in its side-panel body. */
  async function clickIntoPanelBody(host: HTMLElement): Promise<HTMLElement> {
    await selectSectionByClick(host, ctaId, body, () => panelBody(host) !== null);
    const field = panelBody(host)!;
    field.scrollIntoView({ block: "center" });
    await clickRichText(field);
    expect(document.activeElement, "the side-panel body with the caret").toBe(field);
    return field;
  }

  /**
   * A control save: the Owner types "?" at the end of the call to action's
   * title on the canvas, and leaves it. It waits until the draft stores it.
   */
  async function saveTitleOnCanvas(host: HTMLElement, route: FakeRevisionsRoute): Promise<void> {
    const text = canvasOf(host).querySelector<HTMLElement>(
      `[data-field-path="${title}"][data-inline-edit]`,
    );
    expect(text, "the call to action title on the canvas").not.toBeNull();
    await clickInCanvas(host, text!, "the call to action title on the canvas");
    expectCaretOnCanvas(host, text!, "the call to action title on the canvas");
    const selection = text!.ownerDocument.getSelection();
    selection?.selectAllChildren(text!);
    selection?.collapseToEnd();
    await userEvent.keyboard("?");
    text!.blur();
    await waitFor(
      () => (shownInDraft(route.stored(), title, language) ?? "").endsWith("?"),
      "the control save of the call to action title",
    );
  }

  /** The words of the body the draft stores, in the content language. */
  function storedBody(route: FakeRevisionsRoute): string {
    return shownInDraft(route.stored(), body, language) ?? "";
  }

  describe("on the canvas", () => {
    it("keeps the editor, says why an empty body is not saved while the Owner types, and saves the new words the Owner then types", async () => {
      const { route, editor, workspaceId } = await open("canvas_retype");
      const field = await clickIntoCanvasBody(editor.host);
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasWhileTyping(blankText));

      // The refusal does not draw the body again: each key shows (#490).
      await typeKeyByKey(newWords, (sofar) => {
        expect(field.textContent).toBe(sofar);
      });
      // With no message, only the call to action's title describes the body,
      // and the message element is gone.
      await waitFor(
        () =>
          field.getAttribute("aria-describedby") === `${ctaId}_title` &&
          canvasOf(editor.host).getElementById(`${ctaId}-rendered-body-refused`) === null,
        "the message to clear",
      );
      expect(field.getAttribute("aria-invalid")).toBe("false");
      await waitFor(() => storedBody(route).includes(newWords), "the new words to be saved");
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("shows the draft's body again and says the text was empty when the Owner leaves it, makes zero saves of the body, and saves another field", async () => {
      const { route, editor, workspaceId, shown } = await open("canvas_leave");
      const field = await clickIntoCanvasBody(editor.host);
      const shownText = field.textContent ?? "";
      const mark = route.bodies().length;
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasWhileTyping(blankText));

      field.blur();
      await waitFor(() => field.textContent === shownText, "the draft's body on the canvas");
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasEmptyAfterLeaving);
      // Before #516 the editor stopped, so this control save never came.
      await saveTitleOnCanvas(editor.host, route);
      expect(savesOfPathSoFar(route, mark, body)).toBe(0);
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("says the text had a picture but no words when the Owner leaves a body with a picture and no words", async () => {
      const { route, editor, workspaceId, shown } = await open("canvas_picture", pictureAndWord);
      const field = canvasBody(editor.host)!;
      const words = [...field.querySelectorAll("p")].find((paragraph) => paragraph.textContent === "x");
      expect(words, "the paragraph of the body").toBeDefined();
      const picture = field.querySelector("img");
      expect(picture, "the picture of the body").not.toBeNull();
      // The Owner clicks the words and puts the caret after the "x" with
      // keys: select all, then the right arrow (End does not move the caret
      // on macOS).
      await clickInCanvas(editor.host, words!, "the words of the canvas body", field);
      expectCaretOnCanvas(editor.host, field, "the canvas body");
      await selectAll();
      await userEvent.keyboard("{ArrowRight}");
      await actOrCrash("the Owner removes the last word next to the picture", () =>
        userEvent.keyboard("{Backspace}"),
      );
      expectBodyEditorStays(field);
      expect(field.textContent, "the words of the body after the Owner removes the last one").toBe("");
      expect(picture!.isConnected, "the picture of the body after the Owner removes the last word").toBe(true);
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasWhileTyping(blankText));

      field.blur();
      await waitFor(() => field.textContent === "x", "the draft's body on the canvas");
      await expectMessage(editor.host, () => canvasBody(editor.host), pictureAfterLeaving);
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    // The back action takes the focus out of the body itself (#512). A
    // `click()` from script moves no focus, so the body still has the caret
    // when the back action runs.
    it("shows the draft's body and says the text was empty when the back action runs while the emptied body has the focus, and makes zero saves of the body", async () => {
      const { route, editor, workspaceId, shown } = await open("canvas_back");
      await selectSectionByClick(editor.host, ctaId, body, () => panelBody(editor.host) !== null);
      const field = await clickIntoCanvasBody(editor.host);
      const shownText = field.textContent ?? "";
      const mark = route.bodies().length;
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasWhileTyping(blankText));

      const back = backButton(editor.host);
      expect(back).not.toBeNull();
      expect(field.ownerDocument.activeElement).toBe(field);
      back!.click();
      await waitFor(() => pageFieldList(editor.host) !== null, "the page field list");
      await waitFor(() => field.textContent === shownText, "the draft's body on the canvas");
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasEmptyAfterLeaving);
      await saveTitleOnCanvas(editor.host, route);
      expect(savesOfPathSoFar(route, mark, body)).toBe(0);
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("shows the draft's body and says the text was empty when a conflict locks the editor", async () => {
      const { route, editor, workspaceId } = await open("canvas_conflict");
      const field = await clickIntoCanvasBody(editor.host);
      route.holdAnswers();
      route.refuseNextWithConflict();

      // An accepted key at the end of the body starts a save. Its answer, a
      // conflict, waits.
      const bodiesBefore = route.bodies().length;
      await selectAll();
      await userEvent.keyboard("{ArrowRight}");
      await userEvent.keyboard("!");
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the accepted key");
      const accepted = field.textContent ?? "";
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasWhileTyping(blankText));

      route.release();
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await waitFor(() => field.getAttribute("contenteditable") === "false", "the locked body");
      await waitFor(() => field.textContent === accepted, "the draft's body on the canvas");
      await expectMessage(editor.host, () => canvasBody(editor.host), canvasEmptyAfterLeaving);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });
  });

  describe("in the side panel", () => {
    it("shows the draft's body again and says an empty field was not saved when the Owner leaves it, makes zero saves of the body, and saves another field", async () => {
      const { route, editor, workspaceId, shown } = await open("panel_leave");
      const field = await clickIntoPanelBody(editor.host);
      const shownText = field.textContent ?? "";
      const mark = route.bodies().length;
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => panelBody(editor.host), fieldWhileTyping(blankText));

      field.blur();
      await waitFor(() => field.textContent === shownText, "the draft's body in the side panel");
      await expectMessage(editor.host, () => panelBody(editor.host), fieldEmptyAfterLeaving);
      await saveTitleOnCanvas(editor.host, route);
      expect(savesOfPathSoFar(route, mark, body)).toBe(0);
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("says the field had a picture but no words in the status line when the Owner selects another section", async () => {
      const { route, editor, workspaceId, shown } = await open("panel_picture", pictureAndWord);
      await selectSectionByClick(editor.host, ctaId, body, () => panelBody(editor.host) !== null);
      const field = panelBody(editor.host)!;
      const words = [...field.querySelectorAll("p")].find((paragraph) => paragraph.textContent === "x");
      expect(words, "the paragraph of the body").toBeDefined();
      await userEvent.click(words!);
      await afterRichTextClick(field);
      await selectAll();
      await userEvent.keyboard("{ArrowRight}");
      await actOrCrash("the Owner removes the last word next to the picture", () =>
        userEvent.keyboard("{Backspace}"),
      );
      expectBodyEditorStays(field);
      expect(field.textContent, "the words of the body after the Owner removes the last one").toBe("");
      await expectMessage(editor.host, () => panelBody(editor.host), fieldWhileTyping(blankText));

      field.blur();
      await waitFor(() => field.textContent === "x", "the draft's body in the side panel");
      await expectMessage(editor.host, () => panelBody(editor.host), pictureAfterLeaving);

      // The Owner selects the hero: the side-panel body goes from view, and
      // the status line says what was not saved, by the field's label.
      await selectSectionByClick(editor.host, otherSectionId, otherSectionField);
      const message = `Not saved in Body: the field had a picture but no words. ${blankText}`;
      await waitFor(() => statusLine(editor.host).some((text) => text.includes(message)), "the status line's message");
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("says the field was empty in the status line when the Owner selects another section", async () => {
      const { route, editor, workspaceId, shown } = await open("panel_gone");
      const field = await clickIntoPanelBody(editor.host);
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => panelBody(editor.host), fieldWhileTyping(blankText));

      await selectSectionByClick(editor.host, otherSectionId, otherSectionField);
      const message = `Not saved in Body: the field was empty. ${blankText}`;
      await waitFor(() => statusLine(editor.host).some((text) => text.includes(message)), "the status line's message");
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("says the field was empty in the status line when the back action runs while the emptied body has the focus, and makes zero saves of the body", async () => {
      const { route, editor, workspaceId, shown } = await open("panel_back");
      const field = await clickIntoPanelBody(editor.host);
      const mark = route.bodies().length;
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => panelBody(editor.host), fieldWhileTyping(blankText));

      const back = backButton(editor.host);
      expect(back).not.toBeNull();
      expect(document.activeElement).toBe(field);
      back!.click();
      await waitFor(() => pageFieldList(editor.host) !== null, "the page field list");
      const message = `Not saved in Body: the field was empty. ${blankText}`;
      await waitFor(() => statusLine(editor.host).some((text) => text.includes(message)), "the status line's message");
      expect(statusLine(editor.host).filter((text) => text.includes(message))).toHaveLength(1);
      expect(announcements(editor.host, message)).toHaveLength(1);
      await saveTitleOnCanvas(editor.host, route);
      expect(savesOfPathSoFar(route, mark, body)).toBe(0);
      expect(storedBody(route)).toBe(shown);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });

    it("shows the draft's body and says an empty field was not saved when a conflict locks the editor", async () => {
      const { route, editor, workspaceId } = await open("panel_conflict");
      const field = await clickIntoPanelBody(editor.host);
      route.holdAnswers();
      route.refuseNextWithConflict();

      const bodiesBefore = route.bodies().length;
      await selectAll();
      await userEvent.keyboard("{ArrowRight}");
      await userEvent.keyboard("!");
      await waitFor(() => route.bodies().length > bodiesBefore, "the save of the accepted key");
      const accepted = field.textContent ?? "";
      await actOrCrash("the Owner empties the body", emptyBody);
      expectBodyEditorStays(field);
      await expectMessage(editor.host, () => panelBody(editor.host), fieldWhileTyping(blankText));

      route.release();
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await waitFor(() => field.getAttribute("contenteditable") === "false", "the locked body");
      await waitFor(() => field.textContent === accepted, "the draft's body in the side panel");
      await expectMessage(editor.host, () => panelBody(editor.host), fieldEmptyAfterLeaving);
      expect(route.fieldRefusals()).toBe(0);
      await clearContentEditorOutbox(workspaceId);
    });
  });
});

/** The side panel's back button to the page field list (#512), or null. */
function backButton(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(".editor-side .section-actions-back");
}

/** The page field list in the side panel, or null while a section is selected. */
function pageFieldList(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(".editor-side-page");
}
