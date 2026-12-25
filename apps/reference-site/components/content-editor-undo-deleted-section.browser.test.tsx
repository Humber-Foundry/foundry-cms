import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  findTranslation,
  homePage,
  setTranslation,
  setTranslationEntry,
  type SiteDefinition,
} from "@humber-foundry/site-definition";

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
