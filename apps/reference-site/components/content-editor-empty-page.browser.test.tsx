import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { homePage, type SiteDefinition } from "@humber-foundry/site-definition";

import {
  clearContentEditorOutbox,
  outboxRecordEdits,
  readContentEditorOutbox,
} from "../src/content-editor-outbox";
import {
  editorStatus,
  enterEditMode,
  fakeRevisionsRoute,
  fieldText,
  mount,
  selectSectionByClick,
  unmountAll,
  waitFor,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #554 in a real browser: a page may have no sections. A new
 * installation starts with an empty home page, as here: no sections and no
 * navigation. The save route is the shared fake, which judges the page's
 * sections as the real save does.
 */

const siteNamePath = `${installedSiteDefinition.site.id}.name`;
const countSentence = "sections on this page";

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

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
}

function removeButton(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('button[aria-label="Remove section"]');
}

/** Every message the editor shows, in one text. */
function messages(host: HTMLElement): string {
  return [...host.querySelectorAll(".editor-message")].map(({ textContent }) => textContent).join(" | ");
}

function siteNameInput(host: HTMLElement): HTMLInputElement | null {
  return host.querySelector<HTMLInputElement>(`[data-field-path="${siteNamePath}"] input`);
}

/** Adds the first section from "+ Add section", and waits until it is stored. */
async function addFirstSection(host: HTMLElement, route: FakeRevisionsRoute): Promise<void> {
  await userEvent.click(host.querySelector<HTMLElement>(".add-section-menu summary")!);
  const choice = () => host.querySelector<HTMLButtonElement>('.add-section-menu [role="group"] button');
  await waitFor(() => choice() !== null, "the add section menu");
  await userEvent.click(choice()!);
  await waitFor(() => homeSections(route).length === 1, "the saved first section");
  await waitFor(() => editorStatus(host) === "saved", "the saved status after the first section");
}

/**
 * Types a new site name, and waits for the answer to its save: the name
 * stored, or a refused save.
 */
async function typeSiteName(host: HTMLElement, route: FakeRevisionsRoute, name: string): Promise<void> {
  await waitFor(() => siteNameInput(host) !== null, "the site name field");
  const refusedBefore = route.fieldRefusals();
  await userEvent.fill(siteNameInput(host)!, name);
  await waitFor(
    () =>
      editorStatus(host) !== "saving" &&
      (fieldText(route.stored(), siteNamePath, "en") === name || route.fieldRefusals() > refusedBefore),
    "the answer to the site name save",
  );
}

/** Waits until browser recovery storage holds the home page with no sections. */
async function waitForRecordOfEmptyHome(workspaceId: string): Promise<void> {
  const end = performance.now() + 5_000;
  while (performance.now() < end) {
    const record = await readContentEditorOutbox(workspaceId);
    const edits = record === null ? [] : outboxRecordEdits(record);
    if (
      edits.some(
        ({ path, value }) =>
          path === "slot_home_sections" &&
          (JSON.parse(value) as { components: unknown[] }).components.length === 0,
      )
    ) {
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error("timed out waiting for the empty home page in browser recovery storage");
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

describe("an empty home page (#554)", () => {
  it("opens with no refusal message, and saves a change to the site", async () => {
    const workspaceId = "workspace_554_open";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(emptyHomeSite());
    const editor = mount(workspaceId, emptyHomeSite(), "en");
    await enterEditMode(editor.host);

    // An edit in the field list redraws the canvas, and the canvas then
    // checks the page's sections. So the check of the messages comes after
    // the edit.
    await typeSiteName(editor.host, route, "A new studio");

    expect(messages(editor.host), "the messages on the empty page").not.toContain(countSentence);
    expect(route.fieldRefusals(), "refused saves").toBe(0);
    expect(fieldText(route.stored(), siteNamePath, "en")).toBe("A new studio");
    expect(homeSections(route)).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves the page with no sections after Undo of its first section, and saves later changes", async () => {
    const workspaceId = "workspace_554_undo";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(emptyHomeSite());
    const editor = mount(workspaceId, emptyHomeSite(), "en");
    await enterEditMode(editor.host);
    await addFirstSection(editor.host, route);

    const refusedBefore = route.fieldRefusals();
    await userEvent.click(buttonNamed(editor.host, "Undo")!);
    await waitFor(
      () =>
        editorStatus(editor.host) !== "saving" &&
        (homeSections(route).length === 0 || route.fieldRefusals() > refusedBefore),
      "the answer to the save after Undo",
    );

    expect(route.fieldRefusals(), "refused saves after Undo").toBe(0);
    expect(homeSections(route)).toEqual([]);

    await typeSiteName(editor.host, route, "A later name");

    expect(route.fieldRefusals(), "refused saves after the later change").toBe(0);
    expect(fieldText(route.stored(), siteNamePath, "en")).toBe("A later name");
    await clearContentEditorOutbox(workspaceId);
  });

  it("recovers the page with no sections after a reload, with no conflict, and saves it", async () => {
    const workspaceId = "workspace_554_reload";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(emptyHomeSite());
    const first = mount(workspaceId, emptyHomeSite(), "en");
    await enterEditMode(first.host);
    await addFirstSection(first.host, route);
    // The save after Undo is refused with a conflict, so the empty page
    // stays unsaved in browser recovery storage. Then the editor closes, as
    // for a reload.
    const sentBefore = route.bodies().length;
    route.refuseNextWithConflict();
    await userEvent.click(buttonNamed(first.host, "Undo")!);
    await waitFor(() => route.bodies().length > sentBefore, "the save after Undo");
    await waitForRecordOfEmptyHome(workspaceId);
    first.unmount();
    await waitForSavesInFlight();

    const second = mount(workspaceId, route.stored(), "en", undefined, route.revision());
    await waitFor(
      () =>
        second.host.querySelector(".editor-recovery-conflicts") !== null ||
        second.host.textContent?.includes("Unsaved browser edits were recovered.") === true,
      "the recovery result",
    );

    expect(second.host.querySelector(".editor-recovery-conflicts"), "the recovery conflicts").toBeNull();
    await waitFor(
      () => homeSections(route).length === 0 || route.fieldRefusals() > 0,
      "the answer to the recovered save",
    );
    expect(route.fieldRefusals(), "refused saves after the reload").toBe(0);
    expect(homeSections(route)).toEqual([]);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves the page with no sections when the Owner removes its last section", async () => {
    const workspaceId = "workspace_554_remove";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(emptyHomeSite());
    const editor = mount(workspaceId, emptyHomeSite(), "en");
    await enterEditMode(editor.host);
    await addFirstSection(editor.host, route);
    const [added] = homeSections(route);

    await selectSectionByClick(editor.host, added!.id, "the Remove button of the only section", () =>
      removeButton(editor.host)?.disabled === false,
    );
    await userEvent.click(removeButton(editor.host)!);
    await waitFor(
      () => homeSections(route).length === 0 || messages(editor.host).includes(countSentence),
      "the saved removal or a refusal message",
    );

    expect(messages(editor.host), "the message after the removal").not.toContain(countSentence);
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status after the removal");
    expect(homeSections(route)).toEqual([]);
    expect(route.fieldRefusals(), "refused saves").toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });
});
