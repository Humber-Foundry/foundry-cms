import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  addPageToDefinition,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  mintedPageId,
  setTranslation,
  setTranslationEntry,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

import "../app/globals.css";
import "../app/dash/dashboard.css";
import "@puckeditor/core/no-external.css";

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
  otherNavLabel,
  otherNavLabelInput,
  selectSectionByClick,
  unmountAll,
  waitFor,
  withFrench,
  type FakeRevisionsRoute,
} from "../src/test-support/page-field-harness";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";

/**
 * Issue #548 in a real browser: the Owner deletes a stored section, the
 * deletion is saved, and Undo brings the section back. The save that brings
 * it back is stored, with the section's French, also after a reload.
 *
 * The save route is the shared fake. It keeps every stored draft and finds
 * the original of a section it brings back in them, as the real save finds
 * it in the stored revisions.
 */

const registry = installedPageComponentRegistry;
const heroId = "section_hero";
const heroTitle = "section_hero.title";
const heroSummary = "section_hero.summary";
const notPutBack =
  "The section \u201cHero\u201d could not be put back, so your changes are not saved. Delete the section, and saving goes on. Your other changes stay.";

function heroOf(definition: SiteDefinition) {
  return homePage(definition).sections.find(({ id }) => id === heroId);
}

/**
 * The site in English and French. The hero title's French was checked
 * against the English it has now ("Still correct"). The hero summary's
 * French was checked against older English, so it is out of date.
 */
function frenchSite(): SiteDefinition {
  const site = setTranslation(
    withFrench(installedSiteDefinition),
    "fr",
    heroTitle,
    "Transformer une bonne idée en quelque chose d'utile.",
    registry,
  );
  return setTranslationEntry(
    site,
    "fr",
    heroSummary,
    { value: "Un résumé en français.", basis: "An older English summary." },
    registry,
  );
}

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

/** Selects the hero and presses "Remove", as the Owner does. */
async function removeHero(host: HTMLElement): Promise<void> {
  // The canvas draws its page after Edit mode starts.
  await waitFor(
    () => host.querySelector("iframe")?.contentDocument?.querySelector(`[data-puck-component="${heroId}"]`) != null,
    "the hero in the canvas",
  );
  await selectSectionByClick(host, heroId, "the hero's Remove button", () =>
    host.querySelector(".section-actions-label")?.textContent === "Hero" &&
    removeButton(host)?.disabled === false,
  );
  await userEvent.click(removeButton(host)!);
}

/** Opens the canvas, removes the hero, and waits until the deletion is stored. */
async function deleteHeroAndWaitForSave(host: HTMLElement, route: FakeRevisionsRoute) {
  await enterEditMode(host);
  await removeHero(host);
  await waitFor(() => heroOf(route.stored()) === undefined, "the saved deletion of the hero");
  await waitFor(() => editorStatus(host) === "saved", "the saved status after the deletion");
}

/**
 * Presses Undo and waits for the answer to the save it makes: the hero
 * stored again, or a refused save.
 */
async function undoAndWaitForAnswer(host: HTMLElement, route: FakeRevisionsRoute) {
  const refusedBefore = route.fieldRefusals();
  await userEvent.click(buttonNamed(host, "Undo")!);
  await waitFor(
    () =>
      editorStatus(host) !== "saving" &&
      (heroOf(route.stored()) !== undefined || route.fieldRefusals() > refusedBefore),
    "the answer to the save after Undo",
  );
}

/** Types "!" at the end of the second navigation label and leaves the field. */
async function typeInNavigationLabel(host: HTMLElement): Promise<string> {
  const input = otherNavLabelInput(host);
  await userEvent.click(input);
  input.setSelectionRange(input.value.length, input.value.length);
  await userEvent.keyboard("!");
  return input.value;
}

/** Waits until browser recovery storage holds the page with the hero in it. */
async function waitForRecordWithHero(workspaceId: string): Promise<void> {
  const end = performance.now() + 5_000;
  while (performance.now() < end) {
    const record = await readContentEditorOutbox(workspaceId);
    const edits = record === null ? [] : outboxRecordEdits(record);
    if (edits.some(({ path, value }) => path === "slot_home_sections" && value.includes(heroId))) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error("timed out waiting for the hero in browser recovery storage");
}

/**
 * Deletes the hero, waits for the saved deletion, and presses Undo. The save
 * after Undo is refused with a conflict, so the hero stays unsaved in
 * browser recovery storage. Then the editor closes, as for a reload.
 */
async function undoThenReload(workspaceId: string, route: FakeRevisionsRoute, start: SiteDefinition) {
  const first = mount(workspaceId, start, "en");
  await deleteHeroAndWaitForSave(first.host, route);
  const sentBefore = route.bodies().length;
  route.refuseNextWithConflict();
  await userEvent.click(buttonNamed(first.host, "Undo")!);
  await waitFor(() => route.bodies().length > sentBefore, "the save after Undo");
  await waitForRecordWithHero(workspaceId);
  first.unmount();
  await waitForSavesInFlight();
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

describe("Undo of a saved section deletion (#548)", () => {
  it("stores the hero again, with its French and the check state of each French text", async () => {
    const workspaceId = "workspace_548_undo";
    await clearContentEditorOutbox(workspaceId);
    const start = frenchSite();
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en");
    await deleteHeroAndWaitForSave(editor.host, route);
    // The saved deletion took the hero's French with it (ADR-0056).
    expect(findTranslation(route.stored(), "fr", heroTitle, registry)).toBeUndefined();

    await undoAndWaitForAnswer(editor.host, route);

    expect(route.fieldRefusals(), "refused saves after Undo").toBe(0);
    expect(heroOf(route.stored())).toEqual(heroOf(start));
    await waitFor(
      () => findTranslation(route.stored(), "fr", heroSummary, registry) !== undefined,
      "the hero's French stored again",
    );
    for (const path of [heroTitle, heroSummary]) {
      expect(findTranslation(route.stored(), "fr", path, registry), path).toEqual(
        findTranslation(start, "fr", path, registry),
      );
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("says which section could not be put back, and saves the other change once the section is deleted", async () => {
    const workspaceId = "workspace_548_refused";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(installedSiteDefinition);
    const editor = mount(workspaceId, installedSiteDefinition, "en");
    await deleteHeroAndWaitForSave(editor.host, route);
    route.forgetHistory();

    await undoAndWaitForAnswer(editor.host, route);

    expect(route.fieldRefusals(), "the save after Undo is refused").toBe(1);
    expect(messages(editor.host), "the message after the refused save").toContain(notPutBack);
    expect(messages(editor.host)).not.toContain("Review the highlighted fields.");

    // While the hero is on the page, a text edit is not stored.
    const labelBefore = fieldText(route.stored(), otherNavLabel, "en");
    const typed = await typeInNavigationLabel(editor.host);
    await waitFor(() => route.fieldRefusals() === 2, "the refused save of the navigation label");
    expect(fieldText(route.stored(), otherNavLabel, "en")).toBe(labelBefore);

    // Deleting the hero again lets saving go on, with the label.
    await removeHero(editor.host);
    await waitFor(
      () => fieldText(route.stored(), otherNavLabel, "en") === typed,
      "the navigation label saved after the second deletion",
    );
    expect(heroOf(route.stored())).toBeUndefined();
    await clearContentEditorOutbox(workspaceId);
  });

  // A guard: this passes on the code before #548 too. Redo goes back to the
  // stored draft, so saving goes on.
  it("lets saving go on after Redo", async () => {
    const workspaceId = "workspace_548_redo";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(installedSiteDefinition);
    const editor = mount(workspaceId, installedSiteDefinition, "en");
    await deleteHeroAndWaitForSave(editor.host, route);
    route.forgetHistory();
    await undoAndWaitForAnswer(editor.host, route);
    expect(route.fieldRefusals(), "the save after Undo is refused").toBe(1);

    await userEvent.click(buttonNamed(editor.host, "Redo")!);
    const typed = await typeInNavigationLabel(editor.host);

    await waitFor(
      () => fieldText(route.stored(), otherNavLabel, "en") === typed,
      "the navigation label saved after Redo",
    );
    expect(heroOf(route.stored())).toBeUndefined();
    await clearContentEditorOutbox(workspaceId);
  });
});

describe("a section brought back by Undo, after a reload (#548)", () => {
  it("restores the hero with its French from browser recovery, with no conflict, and saves it", async () => {
    const workspaceId = "workspace_548_reload";
    await clearContentEditorOutbox(workspaceId);
    const start = frenchSite();
    const route = fakeRevisionsRoute(start);
    await undoThenReload(workspaceId, route, start);

    const second = mount(workspaceId, route.stored(), "en", undefined, route.revision());
    await waitFor(
      () =>
        second.host.querySelector(".editor-recovery-conflicts") !== null ||
        second.host.textContent?.includes("Unsaved browser edits were recovered.") === true,
      "the recovery result",
    );

    expect(second.host.querySelector(".editor-recovery-conflicts"), "the recovery conflicts").toBeNull();
    await waitFor(() => heroOf(route.stored()) !== undefined, "the hero stored again");
    expect(heroOf(route.stored())).toEqual(heroOf(start));
    await waitFor(
      () => findTranslation(route.stored(), "fr", heroSummary, registry) !== undefined,
      "the hero's French stored again",
    );
    for (const path of [heroTitle, heroSummary]) {
      expect(findTranslation(route.stored(), "fr", path, registry), path).toEqual(
        findTranslation(start, "fr", path, registry),
      );
    }
    await clearContentEditorOutbox(workspaceId);
  });

  it("restores the hero with 'Use my value' when another tab changed the page, and saves it", async () => {
    const workspaceId = "workspace_548_use_mine";
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(installedSiteDefinition);
    await undoThenReload(workspaceId, route, installedSiteDefinition);
    // Another tab put the home page's sections in the other order.
    const stored = route.stored();
    const reordered: SiteDefinition = {
      ...stored,
      pages: stored.pages.map((candidate) =>
        candidate.id === homePage(stored).id
          ? { ...candidate, sections: [...candidate.sections].reverse() }
          : candidate,
      ),
    };
    route.saveElsewhere(reordered);

    const second = mount(workspaceId, reordered, "en", undefined, route.revision());
    const conflict = () =>
      [...second.host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (row) => row.querySelector("code")?.textContent === "slot_home_sections",
      );
    await waitFor(
      () => buttonNamed(conflict() ?? second.host, "Use my value")?.disabled === false && conflict() !== undefined,
      "the conflict on the home page's sections",
    );
    await userEvent.click(buttonNamed(conflict()!, "Use my value")!);

    expect(messages(second.host), "the message after 'Use my value'").not.toContain(
      "That structural recovery no longer fits",
    );
    expect(conflict(), "the conflict after 'Use my value'").toBeUndefined();
    await waitFor(() => heroOf(route.stored()) !== undefined, "the hero stored again");
    expect(heroOf(route.stored())).toEqual(heroOf(installedSiteDefinition));
    await clearContentEditorOutbox(workspaceId);
  });
});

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

// #543: the hero's button links to page P. This tab deletes the hero, the
// deletion is saved, and Undo brings the hero back. Before that save is
// answered, another tab removes page P. Each draft is valid, but the merged
// draft fails the final check, so the merge is a conflict with no field
// named. The note names the page whose sections this tab changed.
describe("a merge whose draft fails the final check names the page (#543)", () => {
  const pageP = mintedPageId("e".repeat(20));
  const longTitle =
    "Home, with a page title long enough to wrap onto several lines on a phone screen";
  const start = (() => {
    const withP = addPageToDefinition(
      installedSiteDefinition,
      { pageId: pageP, title: "Page P", slug: "page-p", startingLayout: "introduction" },
      (value): value is SiteDefinition => isSiteDefinitionWithPageComponents(value, registry),
      registry,
    );
    return {
      ...withP,
      pages: withP.pages.map((page) =>
        page.id !== homePage(withP).id
          ? page
          : {
              ...page,
              title: longTitle,
              sections: page.sections.map((section) =>
                section.id === heroId && section.type === "hero"
                  ? {
                      ...section,
                      primaryAction: { ...section.primaryAction, href: `page:${pageP}` },
                    }
                  : section,
              ),
            },
      ),
    } as SiteDefinition;
  })();
  const note = `Something you have not saved was changed elsewhere. It is about the sections on the page \u201c${longTitle}\u201d.`;

  /**
   * Deletes the hero, saves, and presses Undo. The save after Undo is held.
   * Then the other tab's save without page P reaches this tab.
   */
  async function conflictAfterUndo(workspaceId: string) {
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, "en");
    await deleteHeroAndWaitForSave(editor.host, route);
    const sentBefore = route.bodies().length;
    route.holdAnswers();
    await userEvent.click(buttonNamed(editor.host, "Undo")!);
    await waitFor(() => route.bodies().length > sentBefore, "the held save after Undo");
    const stored = route.stored();
    const withoutP = {
      ...stored,
      pages: stored.pages.filter(({ id }) => id !== pageP),
    } as SiteDefinition;
    editor.receive(withoutP, route.saveElsewhere(withoutP));
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
    return { route, editor, withoutP };
  }

  it("has drafts that pass the final check in each tab, and a merged draft that fails it", () => {
    const withoutP = { ...start, pages: start.pages.filter(({ id }) => id !== pageP) };
    const withoutHero = {
      ...start,
      pages: start.pages.map((page) =>
        page.id === homePage(start).id
          ? { ...page, sections: page.sections.filter(({ id }) => id !== heroId) }
          : page,
      ),
    };
    expect(isSiteDefinitionWithPageComponents(start, registry), "this tab's draft").toBe(true);
    expect(
      isSiteDefinitionWithPageComponents(withoutHero, registry),
      "the stored draft without the hero",
    ).toBe(true);
    expect(
      isSiteDefinitionWithPageComponents(
        { ...withoutHero, pages: withoutHero.pages.filter(({ id }) => id !== pageP) },
        registry,
      ),
      "the other tab's draft",
    ).toBe(true);
    expect(isSiteDefinitionWithPageComponents(withoutP, registry), "the merged draft").toBe(false);
  });

  it("names the page in the note, and on a phone the note is on screen and fits", async () => {
    const { route, editor } = await conflictAfterUndo("workspace_543_note");

    expect(
      editor.host.querySelector(".editor-publication-note")?.textContent,
      "the note names the page",
    ).toBe(note);

    await page.viewport(375, 800);
    const shown = () =>
      [...editor.host.querySelectorAll<HTMLElement>("p")].find(
        (paragraph) => paragraph.textContent === note && onScreen(paragraph),
      );
    await waitFor(() => shown() !== undefined, "the note on screen at 375 px");
    expect(shown()!.getBoundingClientRect().right, "the note fits the width").toBeLessThanOrEqual(
      window.innerWidth,
    );
    expect(
      document.documentElement.scrollWidth,
      "no sideways scroll",
    ).toBeLessThanOrEqual(window.innerWidth);
    route.release();
  });

  it("keeps this tab's sections as a row after 'Reload latest', refuses 'Use my value', and saves after 'Keep latest'", async () => {
    const workspaceId = "workspace_543_reload";
    const { route, editor, withoutP } = await conflictAfterUndo(workspaceId);
    await waitFor(
      () => buttonNamed(editor.host, "Reload latest")?.disabled === false,
      "the 'Reload latest' control",
    );
    const reloaded = nextNavigation();
    await userEvent.click(buttonNamed(editor.host, "Reload latest")!);
    const address = new URL(await reloaded);
    const id = address.searchParams.get("recovery");
    const sourceWorkspaceId = address.searchParams.get("recoverFrom");
    expect(id, "the reload names a recovery record").not.toBeNull();
    editor.unmount();
    route.release();
    await waitForSavesInFlight();

    const refusedBefore = route.fieldRefusals();
    const second = mount(workspaceId, withoutP, "en", undefined, route.revision(), {
      id: id!,
      sourceWorkspaceId: sourceWorkspaceId!,
    });
    const row = () =>
      [...second.host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (candidate) => candidate.querySelector("code")?.textContent === "slot_home_sections",
      );
    const heroShown = () =>
      second.host.querySelector(`[data-puck-component="${heroId}"], #${heroId}`) !== null;
    // The recovery has ended when it shows a row or a message.
    await waitFor(
      () =>
        row() !== undefined ||
        [...second.host.querySelectorAll(".editor-message")].some(({ textContent }) => textContent),
      "the end of the recovery",
    );
    expect(
      row()?.textContent ?? `no row; the messages: ${messages(second.host)}`,
      "this tab's home page sections are a row in the recovery notice, with the hero",
    ).toContain(heroId);
    expect(heroShown(), "the hero is not in the draft").toBe(false);
    expect(route.fieldRefusals(), "no save is refused").toBe(refusedBefore);

    // The structure still does not fit, so "Use my value" says so and keeps the row.
    await waitFor(() => buttonNamed(row()!, "Use my value")?.disabled === false, "'Use my value'");
    await userEvent.click(buttonNamed(row()!, "Use my value")!);
    expect(messages(second.host), "the message after 'Use my value'").toContain(
      "That structural recovery no longer fits the current Site Definition.",
    );
    expect(row(), "the row after 'Use my value'").toBeDefined();
    expect(heroShown(), "the hero is still not in the draft").toBe(false);

    // After "Keep latest", another edit is saved.
    await userEvent.click(buttonNamed(row()!, "Keep latest")!);
    await waitFor(() => row() === undefined, "the row gone after 'Keep latest'");
    await enterEditMode(second.host);
    const typed = await typeInNavigationLabel(second.host);
    await waitFor(
      () => fieldText(route.stored(), otherNavLabel, "en") === typed,
      "the navigation label saved after 'Keep latest'",
    );
    expect(route.fieldRefusals(), "no save is refused after 'Keep latest'").toBe(refusedBefore);
    await clearContentEditorOutbox(workspaceId);
  });
});

// #543: the Owner deletes the hero, which has French text, and the tab
// closes before the save is stored. After the reload, browser recovery
// brings the deletion back. The hero's French entries leave with the save,
// so the recovered deletion is no conflict.
describe("a recovered deletion of a section with French text (#543)", () => {
  /** Waits until browser recovery storage holds the page without the hero. */
  async function waitForRecordWithoutHero(workspaceId: string): Promise<void> {
    const end = performance.now() + 5_000;
    while (performance.now() < end) {
      const record = await readContentEditorOutbox(workspaceId);
      const edits = record === null ? [] : outboxRecordEdits(record);
      if (
        edits.some(({ path, value }) => path === "slot_home_sections" && !value.includes(heroId))
      ) {
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    throw new Error("timed out waiting for the deletion in browser recovery storage");
  }

  it("keeps the section deleted after a reload, with no row, and stores the next save", async () => {
    const workspaceId = "workspace_543_french_deletion";
    await clearContentEditorOutbox(workspaceId);
    const start = frenchSite();
    const route = fakeRevisionsRoute(start);
    const first = mount(workspaceId, start, "en");
    await enterEditMode(first.host);
    // The save of the deletion does not land, so the deletion stays only in
    // browser recovery storage. Then the tab closes.
    route.refuseNextWithConflict();
    const sentBefore = route.bodies().length;
    await removeHero(first.host);
    await waitFor(() => route.bodies().length > sentBefore, "the save of the deletion");
    await waitForRecordWithoutHero(workspaceId);
    first.unmount();
    await waitForSavesInFlight();
    expect(heroOf(route.stored()), "the hero is still stored").toBeDefined();
    const refusedBefore = route.fieldRefusals();

    const second = mount(workspaceId, route.stored(), "en", undefined, route.revision());
    const row = () =>
      [...second.host.querySelectorAll<HTMLLIElement>(".editor-recovery-conflicts li")].find(
        (candidate) => candidate.querySelector("code")?.textContent === "slot_home_sections",
      );
    // The recovery has ended when it shows a row or a message.
    await waitFor(
      () =>
        row() !== undefined ||
        [...second.host.querySelectorAll(".editor-message")].some(({ textContent }) => textContent),
      "the end of the recovery",
    );
    expect(
      row()?.textContent,
      "no row for the Owner's own deletion; the messages: " + messages(second.host),
    ).toBeUndefined();
    await waitFor(() => heroOf(route.stored()) === undefined, "the deletion stored");
    expect(route.fieldRefusals(), "no save is refused").toBe(refusedBefore);
    expect(
      findTranslation(route.stored(), "fr", heroTitle, registry),
      "the hero's French left with it",
    ).toBeUndefined();
    await clearContentEditorOutbox(workspaceId);
  });
});
