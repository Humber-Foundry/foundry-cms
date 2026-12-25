import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import { clearContentEditorOutbox } from "../src/content-editor-outbox";
import {
  editButton,
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  fieldText,
  mount,
  unmountAll,
  waitFor,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { installedSiteDefinition } from "../foundry/site-definition";
import { SiteRenderer } from "./site-renderer";
// The editor's own styles: without them the phone panel is no sheet.
import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

/**
 * Issue #555 in a real browser: on an empty page in Edit mode, the canvas
 * says that the page has no sections yet, and its "Add section" button opens
 * the menu that adds the first section. The page is the home page of a new
 * installation: no sections and no navigation.
 */

const emptySentence = "This page has no sections yet.";
const panelHint = "This page has no sections yet. Add one to start.";
const emptyCanvasLabel = "Your page. It has no sections yet.";
const siteNamePath = `${installedSiteDefinition.site.id}.name`;

function emptyHomeSite(): SiteDefinition {
  const homeId = homePage(installedSiteDefinition).id;
  return {
    ...installedSiteDefinition,
    site: { ...installedSiteDefinition.site, navigation: [] },
    pages: installedSiteDefinition.pages.map((candidate) =>
      candidate.id === homeId ? { ...candidate, sections: [] } : candidate,
    ),
  };
}

const homeSections = (route: FakeRevisionsRoute) => homePage(route.stored()).sections;

function canvas(host: HTMLElement): HTMLElement {
  const found = host.querySelector<HTMLElement>(".editor-canvas");
  if (found === null) throw new Error("no canvas");
  return found;
}

/** The sentence on the canvas, or `null` when the canvas does not show it. */
function canvasSentence(host: HTMLElement): HTMLElement | null {
  return [...canvas(host).querySelectorAll<HTMLElement>("p")].find(
    ({ textContent }) => textContent?.trim() === emptySentence,
  ) ?? null;
}

/** The canvas's "Add section" button, or `null`. */
function canvasAddButton(host: HTMLElement): HTMLButtonElement | null {
  return [...canvas(host).querySelectorAll<HTMLButtonElement>("button")].find(
    ({ textContent }) => textContent?.trim() === "Add section",
  ) ?? null;
}

function panelHintText(host: HTMLElement): string | undefined {
  return host.querySelector(".section-actions-hint")?.textContent?.trim();
}

function addMenu(host: HTMLElement): HTMLDetailsElement {
  const menu = host.querySelector<HTMLDetailsElement>(".add-section-menu");
  if (menu === null) throw new Error("no add section menu");
  return menu;
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
}

/**
 * The text of the page drawn in the canvas frame. An empty home page draws no
 * site text in the frame, so the known content is the page's drop zone that
 * the canvas draws there. Without it the frame has not drawn the page, and a
 * check that a text is absent would say nothing.
 */
async function canvasFrameText(host: HTMLElement): Promise<string> {
  const frame = host.querySelector<HTMLIFrameElement>(".editor-canvas iframe");
  expect(frame, "the canvas frame").not.toBeNull();
  await waitFor(
    () => frame!.contentDocument?.body?.querySelector('[data-puck-dropzone="root:default-zone"]') != null,
    "the page's drop zone in the canvas frame",
  );
  return frame!.contentDocument!.body.textContent ?? "";
}

/** The text of the public home page drawn from `definition`. */
function publicPageText(definition: SiteDefinition): string {
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() => root.render(createElement(SiteRenderer, { definition, page: homePage(definition) })));
  const text = host.textContent ?? "";
  flushSync(() => root.unmount());
  return text;
}

/**
 * Opens the editor on the empty home page in Edit mode, and waits for the
 * canvas frame.
 */
async function openEmptyPage(workspaceId: string, { editByScript = false } = {}) {
  await clearContentEditorOutbox(workspaceId);
  const route = fakeRevisionsRoute(emptyHomeSite());
  const editor = mount(workspaceId, emptyHomeSite(), "en");
  if (editByScript) {
    // At 390×844 the Edit button is outside the viewport, on main too, so a
    // real click cannot reach it. The script clicks it. The tests that start
    // at 844×390 and then turn to phone width do the same.
    const edit = editButton(editor.host);
    expect(edit, "the Edit button").toBeDefined();
    edit!.click();
  } else {
    await enterEditMode(editor.host);
  }
  await waitFor(() => editor.host.querySelector(".editor-canvas iframe") !== null, "the canvas frame");
  return { route, editor };
}

/**
 * Presses the canvas's "Add section", runs `whileOpen` with the menu open,
 * picks the first kind, and waits for the save.
 */
async function addFirstSectionFromCanvas(
  host: HTMLElement,
  route: FakeRevisionsRoute,
  whileOpen: () => void | Promise<void> = () => undefined,
) {
  expect(canvasAddButton(host), "the canvas's Add section button").not.toBeNull();
  await userEvent.click(canvasAddButton(host)!);
  expect(addMenu(host).open, "the add section menu after the canvas button").toBe(true);
  await whileOpen();
  await userEvent.click(addMenu(host).querySelector<HTMLButtonElement>('[role="group"] button')!);
  await waitFor(() => homeSections(route).length === 1, "the saved first section");
  await waitFor(() => editorStatus(host) === "saved", "the saved status after the first section");
}

/** The panel's open state, as the editor writes it. */
function panelOpenState(host: HTMLElement): string | null | undefined {
  return host.querySelector(".visual-component-editor")?.getAttribute("data-panel-open");
}

function sheetDoneButton(host: HTMLElement): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>(".editor-side-done")!;
}

function firstKindButton(host: HTMLElement): HTMLButtonElement {
  return addMenu(host).querySelector<HTMLButtonElement>('[role="group"] button')!;
}

/**
 * At phone width, presses Menu, then Page options, and waits for the sheet
 * and for the focus in it.
 */
async function openPageOptions(host: HTMLElement) {
  await userEvent.click(host.querySelector<HTMLButtonElement>(".editor-mobile-menu")!);
  const options = host.querySelector<HTMLButtonElement>(".editor-menu-page-options");
  expect(options, "the Page options button").not.toBeNull();
  await expect.element(options!, { message: "Page options on screen" }).toBeInViewport();
  await userEvent.click(options!);
  await waitFor(() => panelOpenState(host) === "true", "the sheet after Page options");
  await waitFor(
    () => document.activeElement === sheetDoneButton(host) || document.activeElement === firstKindButton(host),
    "the focus in the sheet",
  );
}

afterEach(async () => {
  try {
    await unmountAll();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

describe("the first section of an empty page (#555)", () => {
  it("says the page has no sections, and adds the first section from the canvas at 1440 px", async () => {
    await page.viewport(1440, 900);
    const { route, editor } = await openEmptyPage("workspace_555_wide");

    expect(canvasSentence(editor.host), "the sentence on the empty canvas").not.toBeNull();
    // The empty canvas takes height from the frame, so both must stay in view.
    const frame = editor.host.querySelector<HTMLElement>(".editor-canvas iframe")!;
    await expect.element(frame, { message: "the canvas frame" }).toBeInViewport();
    await expect.element(canvasAddButton(editor.host)!, { message: "the canvas's Add section button" }).toBeInViewport();
    expect(canvas(editor.host).getAttribute("aria-label"), "the canvas label").toBe(emptyCanvasLabel);
    expect(panelHintText(editor.host), "the panel's top line").toBe(panelHint);

    await addFirstSectionFromCanvas(editor.host, route);

    expect(canvasSentence(editor.host), "the sentence after the first section").toBeNull();
    expect(canvasAddButton(editor.host)).toBeNull();
    expect(canvas(editor.host).getAttribute("aria-label")).toBe("Your page — click a section to edit it");
    await clearContentEditorOutbox("workspace_555_wide");
  });

  it("opens the panel sheet with the menu open and the focus in it, and adds the first section at phone width", async () => {
    await page.viewport(390, 844);
    const { route, editor } = await openEmptyPage("workspace_555_phone", { editByScript: true });
    // The panel must be styled as the phone sheet, or the checks below say nothing about it.
    const side = editor.host.querySelector<HTMLElement>(".editor-stage .editor-side")!;
    expect(getComputedStyle(side).position, "the panel's position at phone width").toBe("fixed");
    expect(canvasSentence(editor.host), "the sentence on the empty canvas").not.toBeNull();
    // The floating Menu button must not cover the sentence.
    const menu = editor.host.querySelector<HTMLElement>(".editor-mobile-menu")!.getBoundingClientRect();
    const sentence = canvasSentence(editor.host)!.getBoundingClientRect();
    const menuClearOfSentence =
      menu.bottom <= sentence.top || sentence.bottom <= menu.top || menu.right <= sentence.left || sentence.right <= menu.left;
    expect(menuClearOfSentence, "the Menu button clear of the sentence").toBe(true);

    await addFirstSectionFromCanvas(editor.host, route, async () => {
      expect(
        editor.host.querySelector('.visual-component-editor[data-panel-open="true"]'),
        "the open panel sheet",
      ).not.toBeNull();
      // The Owner pressed "Add section", so the focus is on the menu's first
      // kind of section, not on "Done".
      expect(document.activeElement, "the focus after the canvas button").toBe(
        addMenu(editor.host).querySelector('[role="group"] button'),
      );
      // The focus scrolls the sheet to the first kind. It must not move Done
      // or the editor itself.
      const firstKind = addMenu(editor.host).querySelector<HTMLElement>('[role="group"] button')!;
      await expect.element(firstKind, { message: "the first kind in view" }).toBeInViewport();
      const done = editor.host.querySelector<HTMLElement>(".editor-side-done")!;
      await expect.element(done, { message: "Done in view" }).toBeInViewport();
      const immersive = editor.host.querySelector<HTMLElement>(".editor-immersive")!;
      expect(immersive.getBoundingClientRect().top, "the top of the editor").toBe(0);
      expect(immersive.scrollTop, "the editor's own scroll").toBe(0);
      expect(document.scrollingElement!.scrollTop, "the page's own scroll").toBe(0);
      expect(canvas(editor.host).scrollTop, "the canvas's own scroll").toBe(0);
    });

    expect(canvasSentence(editor.host), "the sentence after the first section").toBeNull();
    await clearContentEditorOutbox("workspace_555_phone");
  });

  it("starts Page options at Done after the canvas's Add section was closed without a choice at phone width", async () => {
    await page.viewport(390, 844);
    const { editor } = await openEmptyPage("workspace_555_phone_options", { editByScript: true });
    const host = editor.host;
    const sheetOpen = () => host.querySelector('.visual-component-editor[data-panel-open="true"]') !== null;
    const done = () => host.querySelector<HTMLButtonElement>(".editor-side-done")!;
    const firstKind = () => addMenu(host).querySelector<HTMLButtonElement>('[role="group"] button')!;
    // The effect that opens the sheet moves the focus into it.
    const focusInSheet = () => waitFor(() => document.activeElement === done() || document.activeElement === firstKind(), "the focus in the sheet");

    // The Owner presses the canvas's "Add section", then closes the sheet with Done.
    expect(canvasAddButton(host), "the canvas's Add section button").not.toBeNull();
    await userEvent.click(canvasAddButton(host)!);
    await waitFor(sheetOpen, "the open panel sheet");
    await userEvent.click(done());
    await waitFor(() => !sheetOpen(), "the closed panel sheet");

    // Then Menu, then Page options.
    await userEvent.click(host.querySelector<HTMLButtonElement>(".editor-mobile-menu")!);
    const options = host.querySelector<HTMLButtonElement>(".editor-menu-page-options");
    expect(options, "the Page options button").not.toBeNull();
    await expect.element(options!, { message: "Page options on screen" }).toBeInViewport();
    await userEvent.click(options!);
    await waitFor(sheetOpen, "the sheet after Page options");
    await focusInSheet();
    expect(document.activeElement, "the focus after Page options is on Done").toBe(done());
    expect(addMenu(host).open, "the menu is closed").toBe(false);

    // A second press of the canvas's "Add section" opens the menu again.
    await userEvent.click(done());
    await waitFor(() => !sheetOpen(), "the sheet closed again");
    await userEvent.click(canvasAddButton(host)!);
    await waitFor(sheetOpen, "the sheet after the second canvas button");
    expect(addMenu(host).open, "the menu after the second canvas button").toBe(true);
    await focusInSheet();
    expect(document.activeElement, "the focus after the second canvas button").toBe(firstKind());
    await clearContentEditorOutbox("workspace_555_phone_options");
  });

  it("opens the menu in the docked panel at 844 px, and starts Page options at Done after a turn to phone width", async () => {
    await page.viewport(844, 390);
    const { editor } = await openEmptyPage("workspace_555_turn_canvas", { editByScript: true });
    const host = editor.host;

    expect(canvasAddButton(host), "the canvas's Add section button").not.toBeNull();
    await userEvent.click(canvasAddButton(host)!);
    // At 844 px the panel is docked: there is no sheet to open.
    expect(panelOpenState(host), "data-panel-open is false at 844 px").toBe("false");
    expect(addMenu(host).open, "the menu after the canvas button at 844 px").toBe(true);
    expect(document.activeElement, "the focus after the canvas button at 844 px").toBe(firstKindButton(host));

    await page.viewport(390, 844);
    expect(panelOpenState(host), "the sheet after the turn to phone width").toBe("false");
    await openPageOptions(host);
    expect(document.activeElement, "the focus after Page options is on Done").toBe(sheetDoneButton(host));
    expect(addMenu(host).open, "the menu is closed").toBe(false);
    await clearContentEditorOutbox("workspace_555_turn_canvas");
  });

  it("starts Page options at Done after the menu was opened by hand at 844 px and a turn to phone width", async () => {
    await page.viewport(844, 390);
    const { editor } = await openEmptyPage("workspace_555_turn_by_hand", { editByScript: true });
    const host = editor.host;

    // The Owner opens the panel's own "Add section" menu in the docked panel.
    await userEvent.click(addMenu(host).querySelector("summary")!);
    expect(addMenu(host).open, "the menu opened by hand at 844 px").toBe(true);

    await page.viewport(390, 844);
    await openPageOptions(host);
    expect(document.activeElement, "the focus after Page options is on Done").toBe(sheetDoneButton(host));
    expect(addMenu(host).open, "the menu is closed").toBe(false);
    await clearContentEditorOutbox("workspace_555_turn_by_hand");
  });

  it("shows the sentence again after Undo to an empty page, and accepts the next save", async () => {
    await page.viewport(1440, 900);
    const { route, editor } = await openEmptyPage("workspace_555_undo");
    expect(canvasAddButton(editor.host), "the canvas's Add section button").not.toBeNull();
    await addFirstSectionFromCanvas(editor.host, route);

    await userEvent.click(buttonNamed(editor.host, "Undo")!);
    await waitFor(() => homeSections(route).length === 0 || route.fieldRefusals() > 0, "the save after Undo");

    expect(canvasSentence(editor.host), "the sentence after Undo").not.toBeNull();
    expect(panelHintText(editor.host)).toBe(panelHint);
    const name = editor.host.querySelector<HTMLInputElement>(`[data-field-path="${siteNamePath}"] input`)!;
    await userEvent.fill(name, "A new studio");
    await waitFor(
      () => fieldText(route.stored(), siteNamePath, "en") === "A new studio" || route.fieldRefusals() > 0,
      "the answer to the next save",
    );
    expect(route.fieldRefusals(), "refused saves").toBe(0);
    await clearContentEditorOutbox("workspace_555_undo");
  });

  it("keeps the sentence and the button out of the saved draft, the canvas frame and the public page", async () => {
    await page.viewport(1440, 900);
    const { route, editor } = await openEmptyPage("workspace_555_not_saved");
    expect(canvasSentence(editor.host), "the sentence on the empty canvas").not.toBeNull();

    const name = editor.host.querySelector<HTMLInputElement>(`[data-field-path="${siteNamePath}"] input`)!;
    await userEvent.fill(name, "A new studio");
    await waitFor(() => fieldText(route.stored(), siteNamePath, "en") === "A new studio", "the saved name");

    expect(JSON.stringify(route.stored())).not.toContain(emptySentence);
    expect(JSON.stringify(route.stored())).not.toContain("Add section");
    const frameText = await canvasFrameText(editor.host);
    expect(frameText, "the canvas frame").not.toContain(emptySentence);
    expect(frameText, "the canvas frame").not.toContain("Add section");
    expect(publicPageText(route.stored()), "the public page").not.toContain(emptySentence);
    expect(publicPageText(route.stored()), "the public page").not.toContain("Add section");
    await clearContentEditorOutbox("workspace_555_not_saved");
  });
});
