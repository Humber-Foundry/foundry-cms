import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  applyPageComposition,
  applySiteDefinitionEdits,
  clearTranslation,
  createRichTextDocumentFromPlainText,
  findPageByCompositionSlotId,
  findTranslation,
  homePage,
  isSiteDefinitionWithPageComponents,
  listEditableSiteFields,
  pruneTranslations,
  setTranslation,
  updateEditableSiteField,
  type PageComposition,
  type SiteDefinition,
  type SiteDefinitionEdit,
  type TranslationClear,
} from "@humber-foundry/site-definition";

import { ContentEditor } from "./content-editor";
import * as historyModule from "../src/content-editor-history";

// The reducer's conflict check, wrapped so a test can see the editor call it
// (#462). The wrapper calls the real function, so every test runs as before.
// It sees only calls that go through the module export. The reducer calls
// the function inside its own module, not through the export, so the wrapper
// never sees the reducer's call. The test proves only that ContentEditor
// calls the exported function.
vi.mock("../src/content-editor-history", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    concurrentConflicts: vi.fn(actual.concurrentConflicts as (...args: unknown[]) => unknown),
  };
});
import {
  clearContentEditorOutbox,
  listContentEditorOutboxRecords,
  outboxRecordEdits,
  writeContentEditorOutbox,
} from "../src/content-editor-outbox";
import { draftRecoveryEdits } from "../src/content-editor-recovery";
import { listEditorPages } from "../src/editor-page-selection";
import { installedPageComponentRegistry } from "../foundry/page-components";
import { installedSiteDefinition } from "../foundry/site-definition";
import { waitForSavesInFlight } from "../src/test-support/wait-for-saves-in-flight";
import { checkSaveCount } from "../src/test-support/save-count";
import { focusRichText } from "../src/test-support/rich-text-focus";
import {
  contentEditorAutosaveDelayMs,
  contentEditorAutosaveRetryMs,
} from "../src/content-editor-persistence";

/**
 * Issue #427 in a real browser: after another tab's save merges without a
 * conflict, the canvas shows the merged text. The owner loses no typed
 * character, no caret and no selected section. A text the owner has the
 * caret in is never rewritten under the caret: a message on it says the
 * text changed in another tab, with a way to load the new text.
 *
 * Another tab's save reaches the editor as a newer revision head, the way
 * the dashboard passes it in (as in the #339 browser test). The save route
 * is a small fake in this file. It applies a save body with the same
 * site-definition functions the real save command uses.
 *
 * Every case runs in English, the default language, and in French.
 */

const registry = installedPageComponentRegistry;
const title = "section_hero.title";
const eyebrow = "section_hero.eyebrow";

// The dashboard's own text is English (spec #291, decision 10), so the
// message shows in English in both content languages.
const changedElsewhere = "Another tab changed this text.";
const useOtherTabText = "Use the other tab's text";

type Language = "en" | "fr";

/** The text of a field in one language. */
function fieldText(
  definition: SiteDefinition,
  path: string,
  language: Language,
): string | undefined {
  if (language === "fr") {
    const value = findTranslation(definition, "fr", path, registry)?.value;
    return typeof value === "string" ? value : undefined;
  }
  return listEditableSiteFields(definition, registry).find(
    (candidate) => candidate.path === path,
  )?.value;
}

/** The draft with a field's text changed in one language. */
function withFieldText(
  definition: SiteDefinition,
  path: string,
  language: Language,
  value: string,
): SiteDefinition {
  if (language === "fr") {
    return setTranslation(definition, "fr", path, value, registry);
  }
  const changed = updateEditableSiteField(definition, { path, value }, registry);
  if (changed === null) throw new Error(`cannot change ${path}`);
  return changed;
}

const contact = "section_contact";

/** The draft with the contact section's rich-text body set to one paragraph. */
function withBody(
  definition: SiteDefinition,
  language: Language,
  paragraph: string,
): SiteDefinition {
  const body = createRichTextDocumentFromPlainText(paragraph);
  if (language === "fr") {
    return setTranslation(definition, "fr", `${contact}.body`, body as never, registry);
  }
  return {
    ...definition,
    pages: definition.pages.map((candidate) => ({
      ...candidate,
      sections: candidate.sections.map((section) =>
        section.id === contact && section.type === "callToAction"
          ? { ...section, body }
          : section,
      ),
    })),
  };
}

/**
 * The installed site. In French, the site is in English and French, and the
 * hero title and eyebrow have French text.
 */
function startSite(language: Language): SiteDefinition {
  if (language === "en") return installedSiteDefinition;
  const twoLanguages: SiteDefinition = {
    ...installedSiteDefinition,
    site: {
      ...installedSiteDefinition.site,
      languages: { default: "en", available: ["en", "fr"], addressMode: "single" },
    },
  };
  return withBody(
    withFieldText(
      withFieldText(twoLanguages, title, "fr", "Un site qui évolue avec vous"),
      eyebrow,
      "fr",
      "Votre site",
    ),
    "fr",
    "Apportez vos notes.",
  );
}

type SaveBody = Readonly<{
  workspaceId: string;
  baseRevision?: number;
  edits: ReadonlyArray<SiteDefinitionEdit>;
  compositions?: ReadonlyArray<PageComposition>;
  clearedTranslations?: ReadonlyArray<TranslationClear>;
}>;

function revisionOf(
  workspaceId: string,
  definition: SiteDefinition,
  revision: number,
) {
  return {
    workspaceId,
    revision,
    definition,
    inputs: {
      contentHash: `canvas-merge-hash-${revision}`,
      schemaVersion: "1.8.0",
      rendererVersion: "renderer-canvas-merge",
      productionBase: "published-canvas-merge",
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    createdBy: "membership-canvas-merge",
  };
}

/**
 * A fake save route. It keeps one stored draft and applies each save body
 * in the order the real save command does: compositions, then pruning, then
 * cleared translations, then field edits.
 */
/** The save count of the route the current test made, for the check after it. */
let currentRouteSaves: (() => number) | null = null;

/**
 * The exact number of saves each test sends (#456). A change that makes
 * autosave send one save more, or one less, fails the test that shows it.
 */
/**
 * The exact number of saves each test sends (#456), by full test name.
 * Recorded from a run of this file before autosave resent the same edits
 * on a newer revision. The tests that need that resend expect 2.
 */
const expectedSaves: Readonly<Record<string, number>> = {
  "the canvas after another tab's save, in 'English' (#427) > shows another tab's text at once when no text has the caret, and keeps the selection": 0,
  "the canvas after another tab's save, in 'English' (#427) > keeps every typed character and the caret while another tab's change to another text shows, and the later save keeps that change": 1,
  "the canvas after another tab's save, in 'English' (#427) > does not rewrite the text that has the caret, says it changed in another tab, and loads the new text on request": 1,
  "the canvas after another tab's save, in 'English' (#427) > loads the new text when the owner leaves the text without typing": 0,
  "the canvas after another tab's save, in 'English' (#427) > saves the owner's typing over the other tab's text as one undo step, and Undo brings the other tab's text back": 2,
  "the canvas after another tab's save, in 'English' (#427) > drops only this text's unsent typing when the button is pressed, and keeps the owner's other edit": 1,
  "the canvas after another tab's save, in 'English' (#427) > saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change": 1,
  "the canvas after another tab's save, in 'English' (#427) > keeps a later change from another tab when the owner typed only under an earlier message": 0,
  "the canvas after another tab's save, in 'English' (#427) > saves the owner's text after a keystroke under the current message, after an earlier message went": 1,
  "the canvas after another tab's save, in 'English' (#427) > never shows the message on a text with no conflict": 0,
  "the canvas after another tab's save, in 'English' (#427) > keeps another tab's change when the owner types in a side-panel field that had the caret": 1,
  "the canvas after another tab's save, in 'English' (#427) > does not rewrite the rich-text body that has the caret, and loads the other tab's text on request or on leaving": 0,
  "the canvas after another tab's save, in 'English' (#427) > puts the rich-text body's status region before the body": 0,
  "the canvas after another tab's save, in 'English' (#427) > saves the owner's typing in the rich-text body over the other tab's text as one undo step": 2,
  "the canvas after another tab's save, in 'English' (#427) > puts the other tab's body back as one new undo step when the button is pressed after the owner typed": 3,
  "the canvas after another tab's save, in 'English' (#427) > with the keyboard > Tab to the button and Enter loads the other tab's text and saves nothing of the owner's": 0,
  "the canvas after another tab's save, in 'English' (#427) > with the keyboard > Tab past the button saves the owner's text": 1,
  "the canvas after another tab's save, in 'English' (#427) > with the keyboard > Shift+Tab from the button back to the text keeps the typing, saves nothing and keeps the message": 0,
  "the canvas after another tab's save, in 'English' (#427) > with the keyboard > keeps the typing when another save arrives while the focus is on the button, and Enter loads the newest text": 0,
  "the canvas after another tab's save, in 'English' (#427) > with the keyboard > announces the message once in a polite status region that is there before it": 0,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > shows the message on the field, and the button loads the other tab's text with the caret at the end": 1,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > saves a keystroke after the message as one undo step, and Undo brings back the other tab's text": 3,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > puts the other tab's text back as one new undo step when the button is pressed after a keystroke": 4,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > keeps the other tab's text and saves nothing when the owner leaves with no keystroke after the message": 1,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change": 2,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > never shows the message when another tab changed another field or saved the same text": 1,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > lets a keyboard owner Tab to the button and back without a change, and Enter loads the other tab's text": 1,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > takes a later change from another tab after the owner leaves the button by 'Tab'": 1,
  "the canvas after another tab's save, in 'English' (#427) > in a side-panel field > takes a later change from another tab after the owner leaves the button by 'a blur'": 1,
  "the canvas after another tab's save, in 'French' (#427) > shows another tab's text at once when no text has the caret, and keeps the selection": 0,
  "the canvas after another tab's save, in 'French' (#427) > keeps every typed character and the caret while another tab's change to another text shows, and the later save keeps that change": 1,
  "the canvas after another tab's save, in 'French' (#427) > does not rewrite the text that has the caret, says it changed in another tab, and loads the new text on request": 1,
  "the canvas after another tab's save, in 'French' (#427) > loads the new text when the owner leaves the text without typing": 0,
  "the canvas after another tab's save, in 'French' (#427) > saves the owner's typing over the other tab's text as one undo step, and Undo brings the other tab's text back": 2,
  "the canvas after another tab's save, in 'French' (#427) > drops only this text's unsent typing when the button is pressed, and keeps the owner's other edit": 1,
  "the canvas after another tab's save, in 'French' (#427) > saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change": 1,
  "the canvas after another tab's save, in 'French' (#427) > keeps a later change from another tab when the owner typed only under an earlier message": 0,
  "the canvas after another tab's save, in 'French' (#427) > saves the owner's text after a keystroke under the current message, after an earlier message went": 1,
  "the canvas after another tab's save, in 'French' (#427) > never shows the message on a text with no conflict": 0,
  "the canvas after another tab's save, in 'French' (#427) > keeps another tab's change when the owner types in a side-panel field that had the caret": 1,
  "the canvas after another tab's save, in 'French' (#427) > does not rewrite the rich-text body that has the caret, and loads the other tab's text on request or on leaving": 0,
  "the canvas after another tab's save, in 'French' (#427) > puts the rich-text body's status region before the body": 0,
  "the canvas after another tab's save, in 'French' (#427) > saves the owner's typing in the rich-text body over the other tab's text as one undo step": 2,
  "the canvas after another tab's save, in 'French' (#427) > puts the other tab's body back as one new undo step when the button is pressed after the owner typed": 3,
  "the canvas after another tab's save, in 'French' (#427) > with the keyboard > Tab to the button and Enter loads the other tab's text and saves nothing of the owner's": 0,
  "the canvas after another tab's save, in 'French' (#427) > with the keyboard > Tab past the button saves the owner's text": 1,
  "the canvas after another tab's save, in 'French' (#427) > with the keyboard > Shift+Tab from the button back to the text keeps the typing, saves nothing and keeps the message": 0,
  "the canvas after another tab's save, in 'French' (#427) > with the keyboard > keeps the typing when another save arrives while the focus is on the button, and Enter loads the newest text": 0,
  "the canvas after another tab's save, in 'French' (#427) > with the keyboard > announces the message once in a polite status region that is there before it": 0,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > shows the message on the field, and the button loads the other tab's text with the caret at the end": 1,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > saves a keystroke after the message as one undo step, and Undo brings back the other tab's text": 3,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > puts the other tab's text back as one new undo step when the button is pressed after a keystroke": 4,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > keeps the other tab's text and saves nothing when the owner leaves with no keystroke after the message": 1,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change": 2,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > never shows the message when another tab changed another field or saved the same text": 1,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > lets a keyboard owner Tab to the button and back without a change, and Enter loads the other tab's text": 1,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > takes a later change from another tab after the owner leaves the button by 'Tab'": 1,
  "the canvas after another tab's save, in 'French' (#427) > in a side-panel field > takes a later change from another tab after the owner leaves the button by 'a blur'": 1,
  "a late save answer after another tab's save, in 'English' (#456) > keeps the conflict and the canvas text as the other tab's save left them, and stores nothing over the other tab's text": 1,
  "a late save answer after another tab's save, in 'English' (#456) > keeps the conflict and the side-panel field as the other tab's save left them, and stores nothing over the other tab's text": 1,
  "a late save answer after another tab's save, in 'French' (#456) > keeps the conflict and the canvas text as the other tab's save left them, and stores nothing over the other tab's text": 1,
  "a late save answer after another tab's save, in 'French' (#456) > keeps the conflict and the side-panel field as the other tab's save left them, and stores nothing over the other tab's text": 1,
  "a save restored after a reload whose answer is late (#456) > keeps the Owner's text in the recovery record and sends it once on the newer revision": 2,
  "a save restored after a reload whose answer is late (#456) > drops the refusal of a restored save from an older revision the editor already had, and shows the refusal of the resend": 2,
  "a save restored after a reload whose answer is late (#456) > only ends saving for a save answer for the revision the editor already has": 1,
  "a save restored after a reload whose answer is late (#456) > says the browser could not clear its recovery copy when the acknowledgement of an answer for the revision the editor has fails": 1,
  "a save restored after a reload whose answer is late (#456) > sends no further save after the resend on the newer revision is refused with 'fields'": 2,
  "a save restored after a reload whose answer is late (#456) > sends no further save after the resend on the newer revision is refused with 'conflict'": 2,
  "a save restored after a reload whose answer is late (#456) > sends no further save after the resend on the newer revision is refused with 'stale'": 2,
  "a newer revision with nothing to save (#456) > sends no save after a successful save moves the revision on": 1,
  "a newer revision with nothing to save (#456) > sends no save when another tab's revision arrives and the Owner has no edits": 0,
  "canvas text during a conflict, in 'English' (#462) > locks a canvas text the Owner clicks during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'English' (#462) > keeps the Owner's typing from before the conflict on screen and in the recovery record, locks the text, and recovers the typing after a reload": 2,
  "canvas text during a conflict, in 'English' (#462) > locks the rich-text body during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'English' (#462) > locks a registered section's canvas text during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'English' (#462) > shows no photo control during the conflict": 1,
  "canvas text during a conflict, in 'French' (#462) > locks a canvas text the Owner clicks during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'French' (#462) > keeps the Owner's typing from before the conflict on screen and in the recovery record, locks the text, and recovers the typing after a reload": 2,
  "canvas text during a conflict, in 'French' (#462) > locks the rich-text body during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'French' (#462) > locks a registered section's canvas text during the conflict, keeps its text, and sends no save": 1,
  "canvas text during a conflict, in 'French' (#462) > shows no photo control during the conflict": 1,
  "canvas text during a conflict, in 'English' (#462) > keeps typing unsent in the text with the caret when another tab changes another field": 0,
  "canvas text during a conflict, in 'French' (#462) > keeps typing unsent in the text with the caret when another tab changes another field": 0,
  "canvas text during a conflict, in 'English' (#462) > keeps the Owner's typing when another tab's save conflicts with another committed edit, and locks the text": 1,
  "canvas text during a conflict, in 'English' (#462) > shows both fields as changed elsewhere when another tab also changed the text with the Owner's unsent typing": 1,
  "canvas text during a conflict, in 'English' (#462) > checks another tab's save with the reducer's own conflict function": 1,
  "canvas text during a conflict, in 'French' (#462) > keeps the Owner's typing when another tab's save conflicts with another committed edit, and locks the text": 1,
  "canvas text during a conflict, in 'French' (#462) > shows both fields as changed elsewhere when another tab also changed the text with the Owner's unsent typing": 1,
  "canvas text during a conflict, in 'French' (#462) > checks another tab's save with the reducer's own conflict function": 1,
  "canvas text during a conflict, in 'English' (#462) > keeps the Owner's typing from before a stale refusal in the draft, and locks the text": 1,
  "canvas text during a conflict, in 'French' (#462) > keeps the Owner's typing from before a stale refusal in the draft, and locks the text": 1,
  "canvas text during a conflict, in 'English' (#462) > keeps typing that puts back the stored text when another tab's save comes before autosave": 2,
  "canvas text during a conflict, in 'French' (#462) > keeps typing that puts back the stored text when another tab's save comes before autosave": 2,
  "canvas text during a conflict, in 'English' (#462) > saves the Owner's saved text typed again over another tab's save": 2,
  "canvas text during a conflict, in 'French' (#462) > saves the Owner's saved text typed again over another tab's save": 2,
  "canvas text during a conflict, in 'English' (#462) > saves canvas text and the rich-text body typed after a publish attempt": 2,
  "canvas text during a conflict, in 'French' (#462) > saves canvas text and the rich-text body typed after a publish attempt": 2,
};
const saveCountsRecorded = true;

/** Waits `intervals` real autosave intervals: the delay and the retry wait. */
async function autosaveIntervals(intervals: number): Promise<void> {
  await new Promise((resolve) =>
    window.setTimeout(
      resolve,
      intervals * (contentEditorAutosaveDelayMs + contentEditorAutosaveRetryMs),
    ),
  );
}

function fakeRevisionsRoute(initial: SiteDefinition) {
  let stored = initial;
  let revision = 2;
  // While a hold is on, a save is stored when it arrives, but its answer
  // waits until the hold is released (#456).
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  let heldAnswers = 0;
  let saves = 0;
  const bodies: SaveBody[] = [];
  // When on, a save from an older revision is refused as the real save
  // route refuses it: 409 revision_conflict (#456).
  let refuseOlderBase = false;
  // A refusal for the next save, as the real route can refuse it (#456).
  let nextRefusal: (() => Response) | null = null;
  currentRouteSaves = () => saves;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/foundry-cms/publications")) {
        return Response.json({ publication: null });
      }
      if (
        url.endsWith("/api/foundry-cms/revisions") &&
        init?.method === "POST" &&
        typeof init.body === "string"
      ) {
        const body = JSON.parse(init.body) as SaveBody & { operation?: string };
        if (body.operation !== undefined) {
          return new Promise<Response>(() => undefined);
        }
        saves += 1;
        bodies.push(body);
        if (nextRefusal !== null) {
          const refusal = nextRefusal();
          nextRefusal = null;
          if (hold !== null) {
            heldAnswers += 1;
            await hold;
          }
          return refusal;
        }
        if (
          refuseOlderBase &&
          body.baseRevision !== undefined &&
          body.baseRevision < revision
        ) {
          const refusal = Response.json({ error: "revision_conflict" }, { status: 409 });
          if (hold !== null) {
            heldAnswers += 1;
            await hold;
          }
          return refusal;
        }
        let next = stored;
        for (const composition of body.compositions ?? []) {
          const target = findPageByCompositionSlotId(next, composition.slotId)!;
          const composed = applyPageComposition(next, target, composition, registry);
          if (!composed.ok) {
            return Response.json({ fields: composed.errors }, { status: 422 });
          }
          next = composed.definition;
        }
        if ((body.compositions ?? []).length > 0) {
          next = pruneTranslations(next, registry);
        }
        for (const { language, path } of body.clearedTranslations ?? []) {
          next = clearTranslation(next, language, path);
        }
        const edited = applySiteDefinitionEdits(
          next,
          body.edits,
          (value): value is SiteDefinition =>
            isSiteDefinitionWithPageComponents(value, registry),
          registry,
        );
        if (!edited.ok) {
          return Response.json({ fields: edited.errors }, { status: 422 });
        }
        stored = edited.definition;
        revision += 1;
        const answer = Response.json({
          ...revisionOf(body.workspaceId, stored, revision),
          previewUrl: "/preview/canvas-merge",
        });
        if (hold !== null) {
          heldAnswers += 1;
          await hold;
        }
        return answer;
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  return {
    stored: () => stored,
    revision: () => revision,
    /** How many saves the route has received. */
    saves: () => saves,
    /** Every save body the route has received, in order. */
    bodies: () => bodies,
    /** Refuses the next save: field errors, a conflict, or a stale workspace. */
    refuseNext(kind: "fields" | "conflict" | "stale"): void {
      nextRefusal = () =>
        kind === "fields"
          ? Response.json({ fields: { [title]: "Enter a shorter title." } }, { status: 422 })
          : Response.json(
              { error: kind === "conflict" ? "revision_conflict" : "revision_stale" },
              { status: 409 },
            );
    },
    /** Refuses a save from an older revision, as the real route does. */
    refuseOlderBase(): void {
      refuseOlderBase = true;
    },
    /** How many save answers wait for the hold to be released. */
    heldAnswers: () => heldAnswers,
    /** Stores each save when it arrives, but keeps its answer back. */
    holdAnswers(): void {
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    /** Sends the answers that the hold kept back. */
    releaseAnswers(): void {
      hold = null;
      release();
    },
    /** Another tab saves: the stored draft moves on by one revision. */
    saveElsewhere(next: SiteDefinition): number {
      stored = next;
      revision += 1;
      return revision;
    },
  };
}

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];

/**
 * Mounts the editor in one language, on `revision`. `receive` passes in a newer revision
 * head, as the dashboard does when another tab saves.
 */
function mount(
  workspaceId: string,
  definition: SiteDefinition,
  language: Language,
  revision = 2,
) {
  const host = document.createElement("div");
  host.className = "dashboard";
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    csrfToken: "csrf-canvas-merge-test",
    initialRevision: revisionOf(workspaceId, definition, revision) as never,
    initialPreviewUrl: "/preview/canvas-merge",
    activeWorkspaceUrl: `/dash/pages?workspace=${workspaceId}`,
    heading: "Pages",
    fieldGroups: ["Page", "Navigation", "Footer", "SEO"] as const,
    showComposition: true,
    selectedPageId: homePage(definition).id,
    pages: listEditorPages(definition),
    initialStale: false,
    ...(language === "fr" ? { selectedLanguage: "fr" } : {}),
  };
  flushSync(() => root.render(createElement(ContentEditor, props)));
  mounted.push({ host, root });
  return {
    host,
    receive(next: SiteDefinition, revision: number) {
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

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let index = 0; index < 250; index += 1) {
    if (check()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Lets React and the canvas finish what a change started. */
async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }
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

async function enterEditMode(host: HTMLElement): Promise<void> {
  const edit = [...host.querySelectorAll<HTMLButtonElement>(".mode-toggle button")]
    .find((button) => button.textContent === "Edit");
  expect(edit).toBeDefined();
  await userEvent.click(edit!);
  await waitFor(() => canvasText(host, title) !== null, "the hero title");
}

function selectedSectionLabel(host: HTMLElement): string | null {
  return host.querySelector(".section-actions-label")?.textContent ?? null;
}

function undoButton(host: HTMLElement): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Undo",
  );
  if (button === undefined) throw new Error("no Undo button");
  return button;
}

function editorStatus(host: HTMLElement): string | null {
  return host.querySelector("[data-status]")?.getAttribute("data-status") ?? null;
}

/**
 * Puts the caret in a canvas text and types `typed` in place of its text,
 * the way the owner does. The text keeps the focus, so nothing is sent yet.
 * The caret is left `caret` characters into the text.
 */
function typeWithoutLeaving(
  host: HTMLElement,
  fieldPath: string,
  typed: string | undefined,
  caret: number,
): HTMLElement {
  const target = canvasText(host, fieldPath);
  expect(target).not.toBeNull();
  target!.focus();
  if (typed !== undefined) {
    target!.textContent = typed;
    // Typing sends an input event; setting the text directly does not.
    target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }
  const selection = target!.ownerDocument.getSelection()!;
  selection.collapse(target!.firstChild, caret);
  return target!;
}

/** Where the caret is in a canvas text: its offset, or null when it is not there. */
function caretIn(target: HTMLElement): number | null {
  const selection = target.ownerDocument.getSelection();
  if (selection === null || selection.anchorNode === null) return null;
  if (!target.contains(selection.anchorNode)) return null;
  return selection.anchorOffset;
}

/** The "changed in another tab" message on a canvas text, if it shows. */
function changedMessage(host: HTMLElement, fieldPath: string): HTMLElement | null {
  const target = canvasText(host, fieldPath);
  if (target === null) return null;
  const holder = target.parentElement;
  return (
    [...(holder?.querySelectorAll<HTMLElement>("[data-changed-elsewhere]") ?? [])].find(
      (element) => element.textContent?.includes(changedElsewhere) === true,
    ) ?? null
  );
}

/** The contact section's body text in one language, as plain text. */
function fieldBody(definition: SiteDefinition, language: Language): string | undefined {
  const body =
    language === "fr"
      ? findTranslation(definition, "fr", `${contact}.body`, registry)?.value
      : (
          homePage(definition).sections.find((section) => section.id === contact) as
            | { body?: unknown }
            | undefined
        )?.body;
  if (body === undefined || typeof body === "string") return body;
  return plainText(body);
}

function plainText(node: unknown): string {
  if (typeof node !== "object" || node === null) return "";
  const record = node as { text?: unknown; children?: unknown };
  if (typeof record.text === "string") return record.text;
  return Array.isArray(record.children) ? record.children.map(plainText).join("") : "";
}

/** A text field of the selected section in the side panel. */
function panelInput(host: HTMLElement, fieldPath: string): HTMLInputElement | HTMLTextAreaElement | null {
  return host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[data-field-path="${fieldPath}"] input, [data-field-path="${fieldPath}"] textarea`,
  );
}

/** The contact section's rich-text body on the canvas. */
function canvasBody(host: HTMLElement): HTMLElement | null {
  return (
    canvasOf(host)?.querySelector<HTMLElement>(
      `[data-rendered-rich-text-editor="${contact}"] .ProseMirror`,
    ) ?? null
  );
}

/** The "changed in another tab" message on the rich-text body, if it shows. */
function bodyMessage(host: HTMLElement): HTMLElement | null {
  return (
    [
      ...(canvasOf(host)?.querySelectorAll<HTMLElement>(
        `[data-rendered-rich-text-editor="${contact}"] [data-changed-elsewhere]`,
      ) ?? []),
    ].find((element) => element.textContent?.includes(changedElsewhere) === true) ??
    null
  );
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(async (context) => {
  try {
    const saves = currentRouteSaves;
    if (saves !== null) {
      await checkSaveCount(context.task, expectedSaves, saveCountsRecorded, saves);
    }
  } finally {
    try {
      while (mounted.length > 0) {
        const entry = mounted.pop()!;
        flushSync(() => entry.root.unmount());
        entry.host.remove();
      }
      await waitForSavesInFlight();
    } finally {
      currentRouteSaves = null;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  }
});

describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("the canvas after another tab's save, in $name (#427)", ({ language }) => {
  it("shows another tab's text at once when no text has the caret, and keeps the selection", async () => {
    const workspaceId = `workspace_canvas_merge_idle_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    // The owner selects the hero section, then leaves its text.
    const heroTitle = canvasText(editor.host, title)!;
    heroTitle.focus();
    await waitFor(() => selectedSectionLabel(editor.host) !== null, "the selection");
    heroTitle.blur();
    const selected = selectedSectionLabel(editor.host);

    const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));

    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    expect(selectedSectionLabel(editor.host)).toBe(selected);
    await clearContentEditorOutbox(workspaceId);
  });

  it("keeps every typed character and the caret while another tab's change to another text shows, and the later save keeps that change", async () => {
    const workspaceId = `workspace_canvas_merge_typing_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    const typing = typeWithoutLeaving(editor.host, title, "Headline being typed", 8);
    const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));

    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    await settle();
    expect(canvasText(editor.host, title)).toBe(typing);
    expect(typing.textContent).toBe("Headline being typed");
    expect(typing.ownerDocument.activeElement).toBe(typing);
    expect(caretIn(typing)).toBe(8);
    expect(changedMessage(editor.host, title)).toBeNull();

    // The owner leaves the text: the typed headline is saved, and the other
    // tab's eyebrow stays.
    typing.blur();
    await waitFor(
      () => fieldText(route.stored(), title, language) === "Headline being typed",
      "the typed headline to be saved",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    expect(fieldText(route.stored(), eyebrow, language)).toBe("Eyebrow from another tab");
    await clearContentEditorOutbox(workspaceId);
  });

  it("does not rewrite the text that has the caret, says it changed in another tab, and loads the new text on request", async () => {
    const workspaceId = `workspace_canvas_merge_same_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    const before = fieldText(start, title, language)!;

    const focused = typeWithoutLeaving(editor.host, title, undefined, 3);
    const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));

    await waitFor(
      () => changedMessage(editor.host, title) !== null,
      "the changed-in-another-tab message",
    );
    expect(canvasText(editor.host, title)).toBe(focused);
    expect(focused.textContent).toBe(before);
    expect(focused.ownerDocument.activeElement).toBe(focused);
    expect(caretIn(focused)).toBe(3);

    const load = [
      ...changedMessage(editor.host, title)!.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === useOtherTabText);
    expect(load).toBeDefined();
    await userEvent.click(load!);

    await waitFor(
      () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
      "the new text in the field",
    );
    expect(changedMessage(editor.host, title)).toBeNull();

    // An edit after that is made from the new text, so it keeps the other
    // tab's change.
    const target = canvasText(editor.host, title)!;
    target.focus();
    target.textContent = "Headline from another tab, edited";
    target.dispatchEvent(new InputEvent("input", { bubbles: true }));
    target.blur();
    await waitFor(
      () =>
        fieldText(route.stored(), title, language) === "Headline from another tab, edited",
      "the edit to be saved",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  it("loads the new text when the owner leaves the text without typing", async () => {
    const workspaceId = `workspace_canvas_merge_leave_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    const focused = typeWithoutLeaving(editor.host, title, undefined, 3);
    const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => changedMessage(editor.host, title) !== null,
      "the changed-in-another-tab message",
    );

    focused.blur();
    await waitFor(
      () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
      "the new text in the field",
    );
    expect(changedMessage(editor.host, title)).toBeNull();
    await settle();
    expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
    await clearContentEditorOutbox(workspaceId);
  });
  it("saves the owner's typing over the other tab's text as one undo step, and Undo brings the other tab's text back", async () => {
    const workspaceId = `workspace_canvas_merge_owner_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    const typing = typeWithoutLeaving(editor.host, title, "Owner's headline", 5);
    const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => changedMessage(editor.host, title) !== null,
      "the changed-in-another-tab message",
    );
    expect(typing.textContent).toBe("Owner's headline");
    expect(caretIn(typing)).toBe(5);

    // The owner leaves the text: their text is saved, and the message goes.
    typing.blur();
    await waitFor(
      () => fieldText(route.stored(), title, language) === "Owner's headline",
      "the owner's headline to be saved",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    expect(changedMessage(editor.host, title)).toBeNull();
    expect(canvasText(editor.host, title)?.textContent).toBe("Owner's headline");

    // One Undo brings back the other tab's text, in the draft and on the canvas.
    await userEvent.click(undoButton(editor.host));
    await waitFor(
      () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
      "the other tab's headline on the canvas after Undo",
    );
    await waitFor(
      () => fieldText(route.stored(), title, language) === "Headline from another tab",
      "the other tab's headline saved after Undo",
    );
    expect(changedMessage(editor.host, title)).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });

  // The orchestrator's ruling (#427, Codex round 1): the button drops only
  // this text's unsent typing. That typing never reached the draft, so there
  // is no undo step for it. Other edits stay as they are.
  it("drops only this text's unsent typing when the button is pressed, and keeps the owner's other edit", async () => {
    const workspaceId = `workspace_canvas_merge_drop_one_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    // The owner changes the eyebrow and leaves it: that edit is in the draft.
    const eyebrowText = typeWithoutLeaving(editor.host, eyebrow, "Owner's eyebrow", 3);
    eyebrowText.blur();
    await waitFor(
      () => fieldText(route.stored(), eyebrow, language) === "Owner's eyebrow",
      "the owner's eyebrow to be saved",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");

    // Then types in the title without leaving it, and another tab changes it.
    const typing = typeWithoutLeaving(editor.host, title, "Owner's headline", 5);
    const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => changedMessage(editor.host, title) !== null,
      "the changed-in-another-tab message",
    );
    const revision = route.revision();

    const load = [
      ...changedMessage(editor.host, title)!.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === useOtherTabText)!;
    await userEvent.click(load);
    await waitFor(
      () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
      "the other tab's headline in the title",
    );
    typing.blur();
    await settle();

    // Nothing was sent: the title keeps the other tab's text, and the
    // eyebrow keeps the owner's edit, in the draft and on the canvas.
    expect(route.revision()).toBe(revision);
    expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
    expect(fieldText(route.stored(), eyebrow, language)).toBe("Owner's eyebrow");
    expect(canvasText(editor.host, eyebrow)?.textContent).toBe("Owner's eyebrow");
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change", async () => {
    const workspaceId = `workspace_canvas_merge_back_to_start_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    const original = canvasText(editor.host, title)!.textContent!;

    // A click gives the frame the keyboard focus, so Backspace reaches the
    // text. The owner adds one letter, and another tab changes the title.
    await userEvent.click(canvasText(editor.host, title)!);
    const typing = typeWithoutLeaving(editor.host, title, `${original}s`, original.length + 1);
    const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => changedMessage(editor.host, title) !== null,
      "the changed-in-another-tab message",
    );

    // After the message, the owner removes the letter: the text is the
    // title from before the other tab's change. The owner's text wins.
    await userEvent.keyboard("{Backspace}");
    expect(typing.textContent).toBe(original);
    typing.blur();
    await waitFor(
      () => fieldText(route.stored(), title, language) === original,
      "the owner's title to be saved",
    );
    expect(canvasText(editor.host, title)?.textContent).toBe(original);
    await clearContentEditorOutbox(workspaceId);
  });

  /**
   * The owner has the caret at the end of the title. Another tab changes it
   * to "Headline from another tab", and the owner types a letter and
   * removes it. Another tab then saves the title the owner started from,
   * which clears the message, and then a third title, which shows it again.
   */
  async function keystrokeUnderAnEarlierMessage(workspaceId: string) {
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    const original = canvasText(editor.host, title)!.textContent!;
    // A click gives the frame the keyboard focus, so the keys reach the text.
    await userEvent.click(canvasText(editor.host, title)!);
    const typing = typeWithoutLeaving(editor.host, title, undefined, original.length);

    const first = withFieldText(route.stored(), title, language, "Headline from another tab");
    editor.receive(first, route.saveElsewhere(first));
    await waitFor(() => changedMessage(editor.host, title) !== null, "the first message");
    await userEvent.keyboard("s{Backspace}");
    expect(typing.textContent).toBe(original);

    const back = withFieldText(route.stored(), title, language, original);
    editor.receive(back, route.saveElsewhere(back));
    await waitFor(() => changedMessage(editor.host, title) === null, "the message to go");

    const third = withFieldText(route.stored(), title, language, "Third headline");
    editor.receive(third, route.saveElsewhere(third));
    await waitFor(() => changedMessage(editor.host, title) !== null, "the message again");
    return { route, editor, typing, original };
  }

  it("keeps a later change from another tab when the owner typed only under an earlier message", async () => {
    const workspaceId = `workspace_canvas_merge_earlier_message_${language}`;
    const { route, editor, typing } = await keystrokeUnderAnEarlierMessage(workspaceId);
    const revision = route.revision();

    // No keystroke after this message: leaving keeps the other tab's text.
    typing.blur();
    await waitFor(
      () => canvasText(editor.host, title)?.textContent === "Third headline",
      "the third headline on the canvas",
    );
    await settle();
    expect(fieldText(route.stored(), title, language)).toBe("Third headline");
    expect(route.revision()).toBe(revision);
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves the owner's text after a keystroke under the current message, after an earlier message went", async () => {
    const workspaceId = `workspace_canvas_merge_current_message_${language}`;
    const { route, editor, typing, original } = await keystrokeUnderAnEarlierMessage(workspaceId);

    // A keystroke after this message: the owner's text wins on leaving.
    await userEvent.keyboard("s{Backspace}");
    expect(typing.textContent).toBe(original);
    typing.blur();
    await waitFor(
      () => fieldText(route.stored(), title, language) === original,
      "the owner's title to be saved",
    );
    expect(canvasText(editor.host, title)?.textContent).toBe(original);
    await clearContentEditorOutbox(workspaceId);
  });

  it("never shows the message on a text with no conflict", async () => {
    const workspaceId = `workspace_canvas_merge_none_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    // The caret is in the title, and the other tab changes only the eyebrow.
    const focused = typeWithoutLeaving(editor.host, title, undefined, 2);
    const eyebrowOnly = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
    editor.receive(eyebrowOnly, route.saveElsewhere(eyebrowOnly));
    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    await settle();
    expect(changedMessage(editor.host, title)).toBeNull();
    expect(changedMessage(editor.host, eyebrow)).toBeNull();

    // The owner types a headline, and the other tab saves the same headline.
    focused.textContent = "The same headline";
    focused.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const sameText = withFieldText(route.stored(), title, language, "The same headline");
    editor.receive(sameText, route.saveElsewhere(sameText));
    await settle();
    expect(changedMessage(editor.host, title)).toBeNull();
    expect(focused.textContent).toBe("The same headline");
    focused.blur();
    await settle();
    expect(changedMessage(editor.host, title)).toBeNull();
    expect(fieldText(route.stored(), title, language)).toBe("The same headline");
    await clearContentEditorOutbox(workspaceId);
  });
  it("keeps another tab's change when the owner types in a side-panel field that had the caret", async () => {
    const workspaceId = `workspace_canvas_merge_panel_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    // The owner selects the newsletter section and puts the caret in its
    // title field in the side panel.
    const newsletterTitle = "section_newsletter.props.title";
    await userEvent.click(
      canvasOf(editor.host)!.getElementById("section_newsletter_title")!,
    );
    await waitFor(
      () => panelInput(editor.host, newsletterTitle) !== null,
      "the newsletter title field",
    );
    await userEvent.click(panelInput(editor.host, newsletterTitle)!);
    const field = panelInput(editor.host, newsletterTitle)!;
    expect(field.ownerDocument.activeElement).toBe(field);
    const typedBefore = field.value;

    const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    expect(field.ownerDocument.activeElement).toBe(field);

    // The owner types in the title field. The save keeps the other tab's
    // eyebrow. One key gives one save at any speed: the editor saves 250 ms
    // after the last edit, so a slower gap between two keys sends two saves,
    // and this file counts saves exactly (#537).
    await userEvent.type(field, "!");
    expect(field.value).toBe(`${typedBefore}!`);
    await waitFor(
      () => fieldText(route.stored(), newsletterTitle, language) === `${typedBefore}!`,
      "the typed title to be saved",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    expect(fieldText(route.stored(), eyebrow, language)).toBe("Eyebrow from another tab");
    expect(canvasText(editor.host, eyebrow)?.textContent).toBe("Eyebrow from another tab");
    await clearContentEditorOutbox(workspaceId);
  });

  it("does not rewrite the rich-text body that has the caret, and loads the other tab's text on request or on leaving", async () => {
    const workspaceId = `workspace_canvas_merge_body_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
    const body = canvasBody(editor.host)!;
    const before = body.textContent;

    await focusRichText(body);
    const first = body.querySelector("p")!.firstChild!;
    body.ownerDocument.getSelection()!.collapse(first, 4);
    const elsewhere = withBody(route.stored(), language, "Body from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));

    await waitFor(() => bodyMessage(editor.host) !== null, "the message on the body");
    expect(canvasBody(editor.host)!.textContent).toBe(before);
    expect(body.ownerDocument.activeElement).toBe(body);
    expect(body.ownerDocument.getSelection()!.anchorOffset).toBe(4);

    const load = [...bodyMessage(editor.host)!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === useOtherTabText);
    expect(load).toBeDefined();
    await userEvent.click(load!);
    await waitFor(
      () => canvasBody(editor.host)?.textContent === "Body from another tab",
      "the other tab's body",
    );
    expect(bodyMessage(editor.host)).toBeNull();

    // A second change arrives while the caret is in the body; leaving the
    // body loads it.
    canvasBody(editor.host)!.focus();
    const again = withBody(route.stored(), language, "Second body from another tab");
    editor.receive(again, route.saveElsewhere(again));
    await waitFor(() => bodyMessage(editor.host) !== null, "the message again");
    expect(canvasBody(editor.host)!.textContent).toBe("Body from another tab");
    canvasBody(editor.host)!.blur();
    await waitFor(
      () => canvasBody(editor.host)?.textContent === "Second body from another tab",
      "the second body after leaving",
    );
    expect(bodyMessage(editor.host)).toBeNull();
    await clearContentEditorOutbox(workspaceId);
  });
  it("puts the rich-text body's status region before the body", async () => {
    const workspaceId = `workspace_canvas_merge_body_region_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
    const region = canvasOf(editor.host)!.querySelector<HTMLElement>(
      `[data-rendered-rich-text-editor="${contact}"] [role="status"][aria-live="polite"]`,
    );
    expect(region).not.toBeNull();
    // A screen reader reads the page in order: the warning comes first.
    expect(
      region!.compareDocumentPosition(canvasBody(editor.host)!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await clearContentEditorOutbox(workspaceId);
  });

  it("saves the owner's typing in the rich-text body over the other tab's text as one undo step", async () => {
    const workspaceId = `workspace_canvas_merge_body_owner_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
    const body = canvasBody(editor.host)!;
    const before = body.textContent!;

    await focusRichText(body);
    const elsewhere = withBody(route.stored(), language, "Body from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => bodyMessage(editor.host) !== null, "the message on the body");

    // The owner types at the end of the text they see.
    const last = body.querySelector("p")!.lastChild!;
    body.ownerDocument.getSelection()!.collapse(last, last.textContent!.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => canvasBody(editor.host)?.textContent === `${before}!`,
      "the owner's typing in the body",
    );
    // The message stays while the body has the caret, so the owner can
    // read it after the first key (#427, the orchestrator's ruling).
    expect(bodyMessage(editor.host)).not.toBeNull();
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");

    canvasBody(editor.host)!.blur();
    await waitFor(() => bodyMessage(editor.host) === null, "the message to go on leaving");
    await userEvent.click(undoButton(editor.host));
    await waitFor(
      () => canvasBody(editor.host)?.textContent === "Body from another tab",
      "the other tab's body after one Undo",
    );
    await clearContentEditorOutbox(workspaceId);
  });
  it("puts the other tab's body back as one new undo step when the button is pressed after the owner typed", async () => {
    const workspaceId = `workspace_canvas_merge_body_back_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);
    await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
    const body = canvasBody(editor.host)!;
    const before = body.textContent!;

    await focusRichText(body);
    const elsewhere = withBody(route.stored(), language, "Body from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(() => bodyMessage(editor.host) !== null, "the message on the body");

    const last = body.querySelector("p")!.lastChild!;
    body.ownerDocument.getSelection()!.collapse(last, last.textContent!.length);
    await userEvent.keyboard("!");
    await waitFor(
      () => fieldBody(route.stored(), language) === `${before}!`,
      "the owner's typing to be saved",
    );

    const load = [...bodyMessage(editor.host)!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === useOtherTabText);
    await userEvent.click(load!);
    await waitFor(
      () => canvasBody(editor.host)?.textContent === "Body from another tab",
      "the other tab's body back",
    );
    await waitFor(
      () => fieldBody(route.stored(), language) === "Body from another tab",
      "the other tab's body to be saved",
    );
    expect(bodyMessage(editor.host)).toBeNull();

    // That was one new undo step: Undo brings the owner's typing back.
    canvasBody(editor.host)!.blur();
    await userEvent.click(undoButton(editor.host));
    await waitFor(
      () => canvasBody(editor.host)?.textContent === `${before}!`,
      "the owner's typing after one Undo",
    );
    await clearContentEditorOutbox(workspaceId);
  });

  describe("with the keyboard", () => {
    /** Puts the caret in the title, types, and lets another tab change it. */
    async function typedTitleChangedElsewhere(workspaceId: string) {
      await clearContentEditorOutbox(workspaceId);
      const start = startSite(language);
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);
      // A click puts the keyboard focus in the canvas frame, as for the
      // owner, so Tab moves inside the frame.
      await userEvent.click(canvasText(editor.host, title)!);
      const typing = typeWithoutLeaving(editor.host, title, "Owner's headline", 5);
      const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(
        () => changedMessage(editor.host, title) !== null,
        "the changed-in-another-tab message",
      );
      return { route, editor, typing };
    }

    function loadButton(host: HTMLElement): HTMLButtonElement | undefined {
      return [
        ...(changedMessage(host, title)?.querySelectorAll<HTMLButtonElement>("button") ?? []),
      ].find((button) => button.textContent?.trim() === useOtherTabText);
    }

    it("Tab to the button and Enter loads the other tab's text and saves nothing of the owner's", async () => {
      const workspaceId = `workspace_canvas_merge_key_load_${language}`;
      const { route, editor, typing } = await typedTitleChangedElsewhere(workspaceId);

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => typing.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      await settle();
      expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
      expect(typing.textContent).toBe("Owner's headline");

      await userEvent.keyboard("{Enter}");
      await waitFor(
        () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
        "the other tab's text in the field",
      );
      expect(changedMessage(editor.host, title)).toBeNull();
      expect(typing.ownerDocument.activeElement).toBe(canvasText(editor.host, title));
      canvasText(editor.host, title)!.blur();
      await settle();
      expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
      await clearContentEditorOutbox(workspaceId);
    });

    it("Tab past the button saves the owner's text", async () => {
      const workspaceId = `workspace_canvas_merge_key_past_${language}`;
      const { route, editor, typing } = await typedTitleChangedElsewhere(workspaceId);

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => typing.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => fieldText(route.stored(), title, language) === "Owner's headline",
        "the owner's text to be saved",
      );
      expect(changedMessage(editor.host, title)).toBeNull();
      await clearContentEditorOutbox(workspaceId);
    });

    it("Shift+Tab from the button back to the text keeps the typing, saves nothing and keeps the message", async () => {
      const workspaceId = `workspace_canvas_merge_key_back_${language}`;
      const { route, editor, typing } = await typedTitleChangedElsewhere(workspaceId);

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => typing.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await waitFor(
        () => typing.ownerDocument.activeElement === canvasText(editor.host, title),
        "the caret back in the text",
      );
      await settle();
      expect(canvasText(editor.host, title)!.textContent).toBe("Owner's headline");
      expect(changedMessage(editor.host, title)).not.toBeNull();
      expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
      await clearContentEditorOutbox(workspaceId);
    });

    it("keeps the typing when another save arrives while the focus is on the button, and Enter loads the newest text", async () => {
      const workspaceId = `workspace_canvas_merge_key_second_${language}`;
      const { route, editor, typing } = await typedTitleChangedElsewhere(workspaceId);

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => typing.ownerDocument.activeElement === loadButton(editor.host),
        "the focus on the button",
      );
      const again = withFieldText(route.stored(), title, language, "Second headline from another tab");
      editor.receive(again, route.saveElsewhere(again));
      await settle();
      expect(canvasText(editor.host, title)!.textContent).toBe("Owner's headline");
      expect(changedMessage(editor.host, title)).not.toBeNull();

      await userEvent.keyboard("{Enter}");
      await waitFor(
        () =>
          canvasText(editor.host, title)?.textContent === "Second headline from another tab",
        "the newest text in the field",
      );
      await settle();
      expect(fieldText(route.stored(), title, language)).toBe("Second headline from another tab");
      await clearContentEditorOutbox(workspaceId);
    });

    it("announces the message once in a polite status region that is there before it", async () => {
      const workspaceId = `workspace_canvas_merge_key_status_${language}`;
      await clearContentEditorOutbox(workspaceId);
      const start = startSite(language);
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);
      const typing = typeWithoutLeaving(editor.host, title, "Owner's headline", 5);
      const region = typing.parentElement!.querySelector<HTMLElement>(
        '[role="status"][aria-live="polite"]',
      );
      expect(region).not.toBeNull();
      expect(region!.textContent).toBe("");
      const changes: MutationRecord[] = [];
      const watcher = new MutationObserver((records) => changes.push(...records));
      watcher.observe(region!, { childList: true, subtree: true, characterData: true });

      const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(() => region!.textContent?.includes(changedElsewhere) === true, "the message");
      await settle();
      const afterShown = changes.length;
      // A later redraw for another text does not write the message again.
      const eyebrowOnly = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
      editor.receive(eyebrowOnly, route.saveElsewhere(eyebrowOnly));
      await waitFor(
        () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
        "the other tab's eyebrow",
      );
      await settle();
      watcher.disconnect();
      expect(changes.length).toBe(afterShown);
      expect(typing.parentElement!.querySelector('[role="status"][aria-live="polite"]')).toBe(region);
      await clearContentEditorOutbox(workspaceId);
    });
  });

  describe("in a side-panel field", () => {
    const newsletterTitle = "section_newsletter.props.title";

    /**
     * Selects the newsletter section, types in its title field in the side
     * panel, and lets another tab change the same field, or another field.
     */
    async function typedPanelTitle(workspaceId: string, changed: string, elsewhereText: string) {
      await clearContentEditorOutbox(workspaceId);
      const start = startSite(language);
      const route = fakeRevisionsRoute(start);
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);
      await userEvent.click(canvasOf(editor.host)!.getElementById("section_newsletter_title")!);
      await waitFor(
        () => panelInput(editor.host, newsletterTitle) !== null,
        "the newsletter title field",
      );
      await userEvent.click(panelInput(editor.host, newsletterTitle)!);
      const field = panelInput(editor.host, newsletterTitle)!;
      // One key, so the typing is one save at any speed (#537).
      await userEvent.type(field, "!");
      const typed = field.value;
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === typed,
        "the typed title to be saved",
      );
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
      const elsewhere = withFieldText(route.stored(), changed, language, elsewhereText);
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      return { route, editor, field, typed };
    }

    function panelMessage(host: HTMLElement): HTMLElement | null {
      return (
        [
          ...host.querySelectorAll<HTMLElement>(
            `[data-field-path="${newsletterTitle}"] [data-changed-elsewhere]`,
          ),
        ].find((element) => element.textContent?.includes(changedElsewhere) === true) ?? null
      );
    }

    function panelLoadButton(host: HTMLElement): HTMLButtonElement | undefined {
      return [...(panelMessage(host)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
        (button) => button.textContent?.trim() === useOtherTabText,
      );
    }

    it("shows the message on the field, and the button loads the other tab's text with the caret at the end", async () => {
      const workspaceId = `workspace_canvas_merge_panel_load_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");
      expect(field.value).toBe(typed);
      expect(field.ownerDocument.activeElement).toBe(field);

      await userEvent.click(panelLoadButton(editor.host)!);
      await waitFor(() => field.value === "Title from another tab", "the other tab's title in the field");
      await waitFor(() => field.ownerDocument.activeElement === field, "the caret back in the field");
      expect(field.selectionStart).toBe("Title from another tab".length);
      expect(panelMessage(editor.host)).toBeNull();
      await settle();
      expect(fieldText(route.stored(), newsletterTitle, language)).toBe("Title from another tab");
      await clearContentEditorOutbox(workspaceId);
    });

    it("saves a keystroke after the message as one undo step, and Undo brings back the other tab's text", async () => {
      const workspaceId = `workspace_canvas_merge_panel_undo_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");

      await userEvent.keyboard("!");
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === `${typed}!`,
        "the owner's text to be saved",
      );
      // The message stays until the owner leaves the field.
      expect(panelMessage(editor.host)).not.toBeNull();
      field.blur();
      await waitFor(() => panelMessage(editor.host) === null, "the message to go on leaving");

      await userEvent.click(undoButton(editor.host));
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === "Title from another tab",
        "the other tab's title after one Undo",
      );
      // Undo draws the page again, so the canvas shows the text.
      await waitFor(
        () =>
          canvasOf(editor.host)?.getElementById("section_newsletter_title")?.textContent ===
          "Title from another tab",
        "the other tab's title on the canvas",
      );
      await clearContentEditorOutbox(workspaceId);
    });

    it("puts the other tab's text back as one new undo step when the button is pressed after a keystroke", async () => {
      const workspaceId = `workspace_canvas_merge_panel_back_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");
      await userEvent.keyboard("!");
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === `${typed}!`,
        "the owner's text to be saved",
      );

      await userEvent.click(panelLoadButton(editor.host)!);
      await waitFor(() => field.value === "Title from another tab", "the other tab's title in the field");
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === "Title from another tab",
        "the other tab's title to be saved",
      );
      expect(panelMessage(editor.host)).toBeNull();

      // That was one new undo step: Undo brings the owner's text back.
      await userEvent.click(undoButton(editor.host));
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === `${typed}!`,
        "the owner's text after one Undo",
      );
      await clearContentEditorOutbox(workspaceId);
    });

    // The Foreman's ruling (option A): every keystroke in the panel is
    // already saved, so nothing is unsent. With no keystroke after the
    // message, the other tab's later text stands.
    it("keeps the other tab's text and saves nothing when the owner leaves with no keystroke after the message", async () => {
      const workspaceId = `workspace_canvas_merge_panel_leave_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");
      expect(field.value).toBe(typed);
      const revision = route.revision();

      field.blur();
      await waitFor(() => panelMessage(editor.host) === null, "the message to go on leaving");
      await waitFor(() => field.value === "Title from another tab", "the other tab's title in the field");
      await settle();
      expect(fieldText(route.stored(), newsletterTitle, language)).toBe("Title from another tab");
      expect(route.revision()).toBe(revision);
      await clearContentEditorOutbox(workspaceId);
    });

    it("saves the owner's text after a keystroke following the message, also when it is the text from before the other tab's change", async () => {
      const workspaceId = `workspace_canvas_merge_panel_back_to_start_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");
      const original = typed.slice(0, -"!".length);

      // One key brings back the text from before: one save at any speed.
      await userEvent.keyboard("{Backspace}");
      expect(field.value).toBe(original);
      await waitFor(
        () => fieldText(route.stored(), newsletterTitle, language) === original,
        "the owner's title to be saved",
      );
      field.blur();
      await settle();
      expect(fieldText(route.stored(), newsletterTitle, language)).toBe(original);
      expect(field.value).toBe(original);
      await clearContentEditorOutbox(workspaceId);
    });

    it("never shows the message when another tab changed another field or saved the same text", async () => {
      const workspaceId = `workspace_canvas_merge_panel_none_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        eyebrow,
        "Eyebrow from another tab",
      );
      await waitFor(
        () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
        "the other tab's eyebrow on the canvas",
      );
      const same = withFieldText(route.stored(), newsletterTitle, language, typed);
      editor.receive(same, route.saveElsewhere(same));
      await settle();
      expect(panelMessage(editor.host)).toBeNull();
      expect(field.value).toBe(typed);
      expect(field.ownerDocument.activeElement).toBe(field);
      await clearContentEditorOutbox(workspaceId);
    });

    it("lets a keyboard owner Tab to the button and back without a change, and Enter loads the other tab's text", async () => {
      const workspaceId = `workspace_canvas_merge_panel_key_${language}`;
      const { route, editor, field, typed } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => field.ownerDocument.activeElement === panelLoadButton(editor.host),
        "the focus on the button",
      );
      await settle();
      expect(field.value).toBe(typed);
      expect(fieldText(route.stored(), newsletterTitle, language)).toBe("Title from another tab");

      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await waitFor(() => field.ownerDocument.activeElement === field, "the focus back in the field");
      await settle();
      expect(field.value).toBe(typed);
      expect(panelMessage(editor.host)).not.toBeNull();

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => field.ownerDocument.activeElement === panelLoadButton(editor.host),
        "the focus on the button again",
      );
      await userEvent.keyboard("{Enter}");
      await waitFor(() => field.value === "Title from another tab", "the other tab's title in the field");
      await waitFor(() => field.ownerDocument.activeElement === field, "the caret back in the field");
      expect(panelMessage(editor.host)).toBeNull();
      await settle();
      expect(fieldText(route.stored(), newsletterTitle, language)).toBe("Title from another tab");
      await clearContentEditorOutbox(workspaceId);
    });

    // Tab from the button goes to the next field in the panel. Focus can
    // also go to something that is not a panel field, such as the page.
    it.each([
      { way: "Tab", leave: () => userEvent.keyboard("{Tab}") },
      {
        way: "a blur",
        leave: async () => (document.activeElement as HTMLElement).blur(),
      },
    ])("takes a later change from another tab after the owner leaves the button by $way", async ({ way, leave }) => {
      const workspaceId = `workspace_canvas_merge_panel_past_${way === "Tab" ? "tab" : "blur"}_${language}`;
      const { route, editor, field } = await typedPanelTitle(
        workspaceId,
        newsletterTitle,
        "Title from another tab",
      );
      await waitFor(() => panelMessage(editor.host) !== null, "the message on the field");

      await userEvent.keyboard("{Tab}");
      await waitFor(
        () => field.ownerDocument.activeElement === panelLoadButton(editor.host),
        "the focus on the button",
      );
      await leave();
      await waitFor(() => panelMessage(editor.host) === null, "the message to go on leaving");
      expect(field.contains(field.ownerDocument.activeElement)).toBe(false);

      const second = withFieldText(route.stored(), newsletterTitle, language, "Second title from another tab");
      editor.receive(second, route.saveElsewhere(second));
      await waitFor(
        () => field.value === "Second title from another tab",
        "the second change in the field",
      );
      await settle();
      expect(panelMessage(editor.host)).toBeNull();
      await clearContentEditorOutbox(workspaceId);
    });
  });
});

/**
 * Issue #456 in a real browser. The owner's save is stored, but its answer
 * is late. Before the answer comes, another tab saves the same text, so the
 * editor shows a conflict: the status says "Out of date", the side-panel
 * fields are locked, "Reload latest" shows, and a note says that text was
 * changed elsewhere.
 * The late answer is for an older revision than the editor now has. It must
 * change nothing: the conflict and the screen stay as the newer revision
 * left them, and the owner's next keystroke stores nothing over the other
 * tab's text.
 */
describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("a late save answer after another tab's save, in $name (#456)", ({ language }) => {
  const newsletterTitle = "section_newsletter.props.title";

  /** Every notice the owner can see: on a text, in the toolbar, or as an alert. */
  function notices(host: HTMLElement): string[] {
    const selectors = "[data-changed-elsewhere], .editor-publication-note, [role='alert']";
    return [
      ...host.querySelectorAll<HTMLElement>(selectors),
      ...(canvasOf(host)?.querySelectorAll<HTMLElement>(selectors) ?? []),
    ]
      .map((element) => element.textContent?.trim() ?? "")
      .filter((text) => text !== "");
  }

  /** Every line of text the owner can see, on the dashboard and the canvas. */
  function visibleLines(host: HTMLElement): string[] {
    return [host.innerText, canvasOf(host)?.body?.innerText ?? ""]
      .join("\n")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  }

  /**
   * The text that shows when the conflict starts and did not show before:
   * every conflict cue the owner can see. Written to the console as evidence.
   */
  function recordCues(step: string, earlier: string[], host: HTMLElement): string[] {
    const cues = visibleLines(host).filter((line) => !earlier.includes(line));
    console.log(`#456 cues ${JSON.stringify({ step, language, cues })}`);
    return cues;
  }

  // The conflict note: in English for an English text, and naming French
  // for a French text.
  const conflictNoteText =
    language === "en"
      ? "Something you have not saved was changed elsewhere."
      : "Something you have not saved was changed elsewhere. Some of it is in French.";

  /**
   * The status the owner reads in the toolbar: the label's own text, without
   * the "?" help button inside it.
   */
  function statusLabel(host: HTMLElement): string | null {
    const label = host.querySelector(".state-label");
    if (label === null) return null;
    return [...label.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join("")
      .trim();
  }

  /**
   * The browser recovery record after the late answer: one record, on the
   * other tab's revision, that still holds the owner's text for the field.
   */
  async function recoveryHoldsOwnersText(
    workspaceId: string,
    revision: number,
    path: string,
    text: string | null | undefined,
  ): Promise<void> {
    const records = await listContentEditorOutboxRecords(workspaceId);
    console.log(`#456 recovery ${JSON.stringify({ language, records })}`);
    expect(records).toHaveLength(1);
    expect(records[0]!.baseRevision).toBe(revision);
    expect(
      outboxRecordEdits(records[0]!).some(
        (edit) => edit.path === path && edit.value === text,
      ),
    ).toBe(true);
  }

  /** Whether the conflict's "Reload latest" button shows. */
  function reloadShown(host: HTMLElement): boolean {
    return [...host.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent?.trim() === "Reload latest",
    );
  }

  /** Whether the owner can type in a field: false when it is locked. */
  function canType(target: HTMLElement | HTMLInputElement | HTMLTextAreaElement | null): boolean {
    if (target === null || !target.isConnected) return false;
    if ("value" in target) return !target.disabled && !target.readOnly;
    return target.isContentEditable;
  }

  type Seen = Readonly<{
    status: string | null;
    label: string | null;
    text: string | null | undefined;
    notices: string[];
    reload: boolean;
    canType: boolean;
    focused: boolean;
  }>;

  /** What the owner sees now. Also written to the console as evidence. */
  function observe(
    step: string,
    host: HTMLElement,
    target: HTMLElement | HTMLInputElement | HTMLTextAreaElement | null,
  ): Seen {
    const seen: Seen = {
      status: editorStatus(host),
      label: statusLabel(host),
      text:
        target === null
          ? null
          : "value" in target
            ? target.value
            : target.textContent,
      notices: notices(host),
      reload: reloadShown(host),
      canType: canType(target),
      focused: target !== null && target.ownerDocument.activeElement === target,
    };
    console.log(`#456 observation ${JSON.stringify({ step, language, ...seen })}`);
    return seen;
  }

  /** Waits long enough for a save that the editor would start to be stored. */
  async function settleSaves(): Promise<void> {
    for (let index = 0; index < 5; index += 1) await settle();
  }

  it("keeps the conflict and the canvas text as the other tab's save left them, and stores nothing over the other tab's text", async () => {
    const workspaceId = `workspace_late_save_canvas_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    try {
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);

      // The owner types a new headline and leaves the text. The save is
      // stored, but its answer is late.
      route.holdAnswers();
      const ownersHeadline = "Owner's headline";
      typeWithoutLeaving(editor.host, title, ownersHeadline, 0).blur();
      await waitFor(() => route.heldAnswers() === 1, "the owner's save to arrive");
      const earlier = visibleLines(editor.host);

      // Before the answer comes, another tab saves a new headline.
      const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settle();
      recordCues("canvas, when the conflict starts", earlier, editor.host);

      // The canvas text is locked in the conflict (#462). A change made to
      // it by script still starts no save and stores nothing.
      const savesInConflict = route.saves();
      const inConflict = canvasText(editor.host, title)!;
      inConflict.focus();
      inConflict.textContent = `${inConflict.textContent ?? ""}!`;
      inConflict.dispatchEvent(new InputEvent("input", { bubbles: true }));
      inConflict.blur();
      await settleSaves();
      expect(route.saves()).toBe(savesInConflict);
      expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");

      const before = observe("canvas, before the late answer", editor.host, canvasText(editor.host, title));
      const otherTabRevision = route.revision();
      expect(before.label).toBe("Out of date");
      expect(before.reload).toBe(true);
      expect(before.notices).toContain(conflictNoteText);

      route.releaseAnswers();
      await settleSaves();
      const after = observe("canvas, after the late answer", editor.host, canvasText(editor.host, title));
      expect(after.status).toBe("conflict");
      // The record holds the Owner's headline from before the conflict. The
      // keystroke made during the conflict was never taken into the draft.
      await recoveryHoldsOwnersText(workspaceId, otherTabRevision, title, ownersHeadline);

      // One keystroke in the headline, if the owner can type in it, then
      // the owner leaves it.
      const target = canvasText(editor.host, title);
      const typed = canType(target);
      if (typed) {
        target!.focus();
        target!.textContent = `${target!.textContent ?? ""}!`;
        target!.dispatchEvent(new InputEvent("input", { bubbles: true }));
        target!.blur();
      }
      await settleSaves();
      const stored = fieldText(route.stored(), title, language);
      console.log(
        `#456 observation ${JSON.stringify({
          step: "canvas, after one keystroke",
          typed,
          status: editorStatus(editor.host),
          stored,
          storedRevision: route.revision(),
        })}`,
      );

      expect(after.label).toBe("Out of date");
      expect(after.text).toBe(before.text);
      expect(after.notices).toEqual(before.notices);
      expect(after.notices).toContain(conflictNoteText);
      expect(after.reload).toBe(true);
      expect(after.canType).toBe(before.canType);
      expect(stored).toBe("Headline from another tab");
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  it("keeps the conflict and the side-panel field as the other tab's save left them, and stores nothing over the other tab's text", async () => {
    const workspaceId = `workspace_late_save_panel_${language}`;
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    try {
      const editor = mount(workspaceId, start, language);
      await enterEditMode(editor.host);
      await userEvent.click(canvasOf(editor.host)!.getElementById("section_newsletter_title")!);
      await waitFor(
        () => panelInput(editor.host, newsletterTitle) !== null,
        "the newsletter title field",
      );
      await userEvent.click(panelInput(editor.host, newsletterTitle)!);
      const field = panelInput(editor.host, newsletterTitle)!;
      expect(field.ownerDocument.activeElement).toBe(field);

      // The owner types one character. The save is stored, but its answer
      // is late.
      route.holdAnswers();
      await userEvent.keyboard("!");
      await waitFor(() => route.heldAnswers() === 1, "the owner's save to arrive");
      const earlier = visibleLines(editor.host);

      // Before the answer comes, another tab saves a new title. The
      // conflict locks the field, so it can lose the caret.
      const elsewhere = withFieldText(route.stored(), newsletterTitle, language, "Title from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settle();
      recordCues("side panel, when the conflict starts", earlier, editor.host);
      const before = observe(
        "side panel, before the late answer",
        editor.host,
        panelInput(editor.host, newsletterTitle),
      );
      const otherTabRevision = route.revision();
      expect(before.label).toBe("Out of date");
      expect(before.reload).toBe(true);
      expect(before.notices).toContain(conflictNoteText);
      expect(before.canType).toBe(false);

      route.releaseAnswers();
      await settleSaves();
      const after = observe(
        "side panel, after the late answer",
        editor.host,
        panelInput(editor.host, newsletterTitle),
      );
      expect(after.status).toBe("conflict");
      await recoveryHoldsOwnersText(workspaceId, otherTabRevision, newsletterTitle, before.text);

      // One more keystroke in the field, if the owner can type in it. The
      // owner clicks the field first when it has lost the caret.
      const current = panelInput(editor.host, newsletterTitle);
      const typed = canType(current);
      const clicked = typed && current!.ownerDocument.activeElement !== current;
      if (clicked) await userEvent.click(current!);
      if (typed) await userEvent.keyboard("?");
      await settleSaves();
      const stored = fieldText(route.stored(), newsletterTitle, language);
      console.log(
        `#456 observation ${JSON.stringify({
          step: "side panel, after one keystroke",
          typed,
          clicked,
          status: editorStatus(editor.host),
          text: panelInput(editor.host, newsletterTitle)?.value,
          stored,
          storedRevision: route.revision(),
        })}`,
      );

      expect(after.label).toBe("Out of date");
      expect(after.text).toBe(before.text);
      expect(after.notices).toEqual(before.notices);
      expect(after.notices).toContain(conflictNoteText);
      expect(after.reload).toBe(true);
      expect(after.canType).toBe(false);
      expect(after.focused).toBe(before.focused);
      expect(stored).toBe("Title from another tab");
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });
});

/**
 * #456, a save restored after a reload. The tab closed while the Owner's
 * save was in flight. On reload the editor sends that save again. Another
 * tab's revision was stored first, so the server refuses the resend, and
 * the refusal comes after the editor has taken that newer revision: it is
 * late. Dropping the late attempt must never clear the recovery record or
 * move it back. The record keeps the Owner's text against the newer
 * revision, and autosave sends that text once, on the newer base.
 */
describe("a save restored after a reload whose answer is late (#456)", () => {
  const language: Language = "en";
  const ownersHeadline = "Owner's headline from before the reload";

  /**
   * Opens the editor on revision 2 with the record a tab leaves when it
   * closes during a save from revision 2. Another tab's eyebrow is stored
   * first, as revision 3, and the route refuses a save from an older
   * revision. The resend's refusal is held until the editor has taken
   * revision 3.
   */
  /**
   * Writes the record a tab leaves when it closes during a save from
   * revision 2 that holds the Owner's headline.
   */
  async function writeRestoredAttempt(workspaceId: string, start: SiteDefinition) {
    await clearContentEditorOutbox(workspaceId);
    const ownerDraft = withFieldText(start, title, language, ownersHeadline);
    const edits = draftRecoveryEdits(start, ownerDraft);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits,
      attempt: {
        body: JSON.stringify({
          workspaceId,
          schemaVersion: start.schemaVersion,
          baseRevision: 2,
          edits: edits.map(({ baseValue: _baseValue, ...edit }) => edit),
        }),
        idempotencyKey: `${workspaceId}-0001`,
      },
      newerEdits: [],
    });
  }

  async function reloadWithLateRefusal(workspaceId: string) {
    const start = startSite(language);
    await writeRestoredAttempt(workspaceId, start);

    const route = fakeRevisionsRoute(start);
    route.refuseOlderBase();
    const elsewhere = withFieldText(start, eyebrow, language, "Eyebrow from another tab");
    const otherTabRevision = route.saveElsewhere(elsewhere);

    route.holdAnswers();
    const editor = mount(workspaceId, start, language);
    await waitFor(() => route.heldAnswers() === 1, "the restored save to be sent again");
    expect(route.bodies()[0]!.baseRevision).toBe(2);

    editor.receive(elsewhere, otherTabRevision);
    await enterEditMode(editor.host);
    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    return { route, editor, otherTabRevision };
  }

  it("keeps the Owner's text in the recovery record and sends it once on the newer revision", async () => {
    const workspaceId = "workspace_late_save_reload";
    const { route, editor, otherTabRevision } = await reloadWithLateRefusal(workspaceId);

    // Watch every write to browser recovery storage while the late refusal
    // is handled.
    const deleted: unknown[] = [];
    const written: Array<{ workspaceId: string; baseRevision: number }> = [];
    const ownRecord = (key: unknown) =>
      typeof key === "string" && (key === workspaceId || key.startsWith(`${workspaceId}::`));
    const remove = IDBObjectStore.prototype.delete;
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
      this: IDBObjectStore,
      key: IDBValidKey | IDBKeyRange,
    ) {
      if (ownRecord(key)) deleted.push(key);
      return remove.call(this, key);
    });
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      const record = value as { workspaceId?: unknown; baseRevision?: unknown };
      if (ownRecord(record.workspaceId)) {
        written.push(value as { workspaceId: string; baseRevision: number });
      }
      return put.call(this, value, key);
    });

    // The late refusal comes. The next save is held when it arrives. The
    // test waits for what the Owner sees, the status leaving "saving", then
    // one real autosave interval, and only then checks the next save.
    route.releaseAnswers();
    route.holdAnswers();
    await waitFor(() => editorStatus(editor.host) !== "saving", "the late refusal to be handled");
    await autosaveIntervals(1);
    const recordsAtNextSave = await listContentEditorOutboxRecords(workspaceId);
    vi.mocked(IDBObjectStore.prototype.delete).mockRestore();
    vi.mocked(IDBObjectStore.prototype.put).mockRestore();
    console.log(
      `#456 reload ${JSON.stringify({
        status: editorStatus(editor.host),
        deleted,
        written: written.map(({ baseRevision }) => baseRevision),
        records: recordsAtNextSave,
        bodies: route.bodies().map(({ baseRevision, edits: sent }) => ({ baseRevision, sent })),
      })}`,
    );

    // The late refusal shows no conflict and no message.
    expect(editorStatus(editor.host)).not.toBe("conflict");
    expect(editor.host.textContent).not.toContain("This draft changed somewhere else");
    // Recovery storage was never cleared, and never moved back.
    expect(deleted).toEqual([]);
    expect(recordsAtNextSave).toHaveLength(1);
    expect(recordsAtNextSave[0]!.baseRevision).toBe(otherTabRevision);
    // Autosave sends the Owner's text once, on the newer revision.
    expect(route.bodies()).toHaveLength(2);
    const next = route.bodies()[1]!;
    expect(next.baseRevision).toBe(otherTabRevision);
    expect(next.edits.filter((edit) => edit.path === title)).toEqual([
      expect.objectContaining({ path: title, value: ownersHeadline }),
    ]);
    // Every write to recovery storage, the resend's attempt record too, is on
    // the newer revision and holds the Owner's text.
    expect(written.length).toBeGreaterThan(0);
    for (const record of written) {
      expect(record.baseRevision).toBe(otherTabRevision);
      expect(
        outboxRecordEdits(record as never).some(
          (edit) => edit.path === title && edit.value === ownersHeadline,
        ),
      ).toBe(true);
    }

    route.releaseAnswers();
    await waitFor(
      () => fieldText(route.stored(), title, language) === ownersHeadline,
      "the Owner's text to be stored",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    expect(fieldText(route.stored(), eyebrow, language)).toBe("Eyebrow from another tab");
    await autosaveIntervals(2);
    expect(route.bodies()).toHaveLength(2);
    await clearContentEditorOutbox(workspaceId);
  });

  // Codex round 1 on #456, finding 1. The newer revision reaches the editor
  // before browser recovery storage is read, so the restored save from
  // revision 2 is sent after the editor already has revision 3. Its answer
  // is judged by the attempt's own base: the refusal is late. The Owner's
  // text then goes out once on revision 3, and a refusal of that save is a
  // real conflict that the Owner sees.
  it("drops the refusal of a restored save from an older revision the editor already had, and shows the refusal of the resend", async () => {
    const workspaceId = "workspace_late_save_replay_after_newer_revision";
    const start = startSite(language);
    await writeRestoredAttempt(workspaceId, start);
    const route = fakeRevisionsRoute(start);
    route.refuseOlderBase();
    const elsewhere = withFieldText(start, eyebrow, language, "Eyebrow from another tab");
    const otherTabRevision = route.saveElsewhere(elsewhere);
    route.holdAnswers();

    const editor = mount(workspaceId, start, language);
    editor.receive(elsewhere, otherTabRevision);
    await waitFor(() => route.heldAnswers() === 1, "the restored save to be sent again");
    expect(route.bodies()[0]!.baseRevision).toBe(2);
    await enterEditMode(editor.host);

    // The refusal of the save from revision 2 comes. The resend is refused
    // as a real conflict, and its answer is held.
    route.refuseNext("conflict");
    route.releaseAnswers();
    route.holdAnswers();
    await waitFor(
      () => route.saves() === 2 || editorStatus(editor.host) === "conflict",
      "the refusal of the restored save to be handled",
    );
    // That refusal is late: no conflict and no message.
    expect(editorStatus(editor.host)).not.toBe("conflict");
    expect(editor.host.textContent).not.toContain("This draft changed somewhere else");
    // Autosave sends the Owner's text once, on revision 3.
    expect(route.bodies()).toHaveLength(2);
    const next = route.bodies()[1]!;
    expect(next.baseRevision).toBe(otherTabRevision);
    expect(next.edits.filter((edit) => edit.path === title)).toEqual([
      expect.objectContaining({ path: title, value: ownersHeadline }),
    ]);

    // The refusal of the resend is current: the Owner sees the conflict.
    route.releaseAnswers();
    await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict status");
    await waitFor(
      () => editor.host.textContent?.includes("This draft changed somewhere else") === true,
      "the conflict message",
    );
    await autosaveIntervals(2);
    expect(route.bodies()).toHaveLength(2);
    await clearContentEditorOutbox(workspaceId);
  });

  // Codex round 1 on #456, finding 2. The editor takes this save's own
  // revision before the save's answer comes. That answer is for the
  // revision the editor already has: it only ends "saving", and browser
  // recovery storage takes the acknowledgement. The message on the page
  // stays.
  it("only ends saving for a save answer for the revision the editor already has", async () => {
    const workspaceId = "workspace_save_answer_equal_revision";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const ownerDraft = withFieldText(start, title, language, ownersHeadline);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: draftRecoveryEdits(start, ownerDraft),
    });
    const route = fakeRevisionsRoute(start);
    route.holdAnswers();

    const editor = mount(workspaceId, start, language);
    const recovered = "Unsaved browser edits were recovered.";
    await waitFor(
      () => editor.host.textContent?.includes(recovered) === true,
      "the recovery message",
    );
    await waitFor(() => route.heldAnswers() === 1, "the save to be sent");
    expect(route.bodies()[0]!.baseRevision).toBe(2);

    // The editor takes revision 3, which this save stored, before the
    // answer comes.
    editor.receive(route.stored(), route.revision());
    route.releaseAnswers();
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    await settle();
    expect(editor.host.textContent).toContain(recovered);
    expect(editor.host.textContent).not.toContain(
      "Saved, but this browser could not clear its local recovery copy.",
    );
    await autosaveIntervals(2);
    expect(route.bodies()).toHaveLength(1);
    await clearContentEditorOutbox(workspaceId);
  });

  // The ruling on Codex round 1, item (a): on the same path, a failed
  // acknowledgement in browser recovery storage is shown as for any answer.
  it("says the browser could not clear its recovery copy when the acknowledgement of an answer for the revision the editor has fails", async () => {
    const workspaceId = "workspace_save_answer_equal_revision_storage_fails";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const ownerDraft = withFieldText(start, title, language, ownersHeadline);
    await writeContentEditorOutbox({
      workspaceId,
      baseRevision: 2,
      edits: draftRecoveryEdits(start, ownerDraft),
    });
    const route = fakeRevisionsRoute(start);
    route.holdAnswers();

    const editor = mount(workspaceId, start, language);
    await waitFor(() => route.heldAnswers() === 1, "the save to be sent");
    editor.receive(route.stored(), route.revision());
    // The newer revision holds the Owner's text, so the record is cleared.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await listContentEditorOutboxRecords(workspaceId)).length === 0) break;
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    expect(await listContentEditorOutboxRecords(workspaceId)).toEqual([]);

    // From now on, browser recovery storage cannot clear a record.
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => {
      throw new DOMException("The clear failed.", "UnknownError");
    });
    try {
      route.releaseAnswers();
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
      // This wait is limited by real time, not by a number of tries. In
      // browser test runs a 20 ms timer fires about six times late (#466),
      // so 250 tries of 20 ms take longer than the test's time limit, and a
      // missing message would end on that limit, not on the assert below.
      // 5 s is what 250 tries of 20 ms are meant to give.
      const notCleared = "Saved, but this browser could not clear its local recovery copy.";
      const messageLines = () =>
        Array.from(editor.host.querySelectorAll(".editor-message")).map(
          (message) => message.textContent?.trim() ?? "",
        );
      const waitStarted = performance.now();
      while (
        !messageLines().includes(notCleared) &&
        performance.now() - waitStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(messageLines()).toContain(notCleared);
    } finally {
      vi.mocked(IDBObjectStore.prototype.delete).mockRestore();
    }
    expect(route.bodies()).toHaveLength(1);
    await clearContentEditorOutbox(workspaceId);
  });

  // Condition 3 of the ruling on #456: no resend loop. The save autosave
  // sends on the newer revision is refused. No further save starts over two
  // autosave intervals, because nothing changed: no new edit and no newer
  // revision.
  it.each([
    { refusal: "fields" as const, status: "dirty" },
    { refusal: "conflict" as const, status: "conflict" },
    { refusal: "stale" as const, status: "stale" },
  ])("sends no further save after the resend on the newer revision is refused with $refusal", async ({ refusal, status }) => {
    const workspaceId = `workspace_late_save_reload_refused_${refusal}`;
    const { route, editor, otherTabRevision } = await reloadWithLateRefusal(workspaceId);

    route.refuseNext(refusal);
    route.releaseAnswers();
    await waitFor(() => editorStatus(editor.host) !== "saving", "the late refusal to be handled");
    await autosaveIntervals(1);
    expect(route.bodies()).toHaveLength(2);
    expect(route.bodies()[1]!.baseRevision).toBe(otherTabRevision);
    await waitFor(() => editorStatus(editor.host) === status, `the ${status} status`);

    await autosaveIntervals(2);
    expect(route.bodies()).toHaveLength(2);
    await clearContentEditorOutbox(workspaceId);
  });
});

// Condition 1 of the ruling on #456: a newer revision with no edits to
// send never starts a save.
describe("a newer revision with nothing to save (#456)", () => {
  const language: Language = "en";

  it("sends no save after a successful save moves the revision on", async () => {
    const workspaceId = "workspace_newer_revision_after_save";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    typeWithoutLeaving(editor.host, title, "Headline saved once", 0).blur();
    await waitFor(
      () => fieldText(route.stored(), title, language) === "Headline saved once",
      "the headline to be saved",
    );
    await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
    expect(route.saves()).toBe(1);

    await autosaveIntervals(2);
    expect(route.saves()).toBe(1);
    await clearContentEditorOutbox(workspaceId);
  });

  it("sends no save when another tab's revision arrives and the Owner has no edits", async () => {
    const workspaceId = "workspace_newer_revision_no_edits";
    await clearContentEditorOutbox(workspaceId);
    const start = startSite(language);
    const route = fakeRevisionsRoute(start);
    const editor = mount(workspaceId, start, language);
    await enterEditMode(editor.host);

    const elsewhere = withFieldText(start, eyebrow, language, "Eyebrow from another tab");
    editor.receive(elsewhere, route.saveElsewhere(elsewhere));
    await waitFor(
      () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
      "the other tab's eyebrow on the canvas",
    );
    expect(editorStatus(editor.host)).toBe("saved");

    await autosaveIntervals(2);
    expect(route.saves()).toBe(0);
    await clearContentEditorOutbox(workspaceId);
  });
});

/**
 * Issue #462 in a real browser: while the editor shows a conflict, canvas
 * text is locked the same way as the side-panel field. A keystroke or a
 * click in the conflict changes no text on screen, sends no save and puts
 * nothing in the recovery record. No new message shows: the conflict note
 * already says what happened.
 *
 * Typing made before the conflict starts, while the caret is still in a
 * canvas text, is kept (the orchestrator's ruling on #462). It goes into
 * the draft as leaving the text puts it there, before the conflict locks
 * the text. The recovery record then holds it, and a reload brings it back.
 *
 * The conflict here is a save refused with 409 revision_conflict: another
 * save landed first. Each step under test uses real input only: a mouse
 * click and the keyboard.
 */
describe.each([
  { name: "English", language: "en" as const },
  { name: "French", language: "fr" as const },
])("canvas text during a conflict, in $name (#462)", ({ language }) => {
  const storyTitle = "section_story.props.title";
  const ownersEyebrow = "Owner's eyebrow";
  // A refused save carries no field errors, so the note names no language.
  const conflictNoteText = "Something you have not saved was changed elsewhere.";
  // Another tab's save gives one error per field, so in French the note
  // names French.
  const externalConflictNoteText =
    language === "en" ? conflictNoteText : `${conflictNoteText} Some of it is in French.`;

  /** Every notice the Owner can see: on a text, in the toolbar, or as an alert. */
  function notices(host: HTMLElement): string[] {
    const selectors = "[data-changed-elsewhere], .editor-publication-note, [role='alert']";
    return [
      ...host.querySelectorAll<HTMLElement>(selectors),
      ...(canvasOf(host)?.querySelectorAll<HTMLElement>(selectors) ?? []),
    ]
      .map((element) => element.textContent?.trim() ?? "")
      .filter((text) => text !== "");
  }

  /** Whether the conflict's "Reload latest" button shows. */
  function reloadShown(host: HTMLElement): boolean {
    return [...host.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent?.trim() === "Reload latest",
    );
  }

  /** Whether the Owner can type in a canvas text: false when it is locked. */
  function canType(target: HTMLElement | null): boolean {
    return target !== null && target.isConnected && target.isContentEditable;
  }

  /**
   * The "Change photo" controls on the canvas. The button also holds an
   * icon, so its text is the icon and then "Change photo".
   */
  function photoControls(host: HTMLElement): HTMLButtonElement[] {
    return [...(canvasOf(host)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
      (button) => button.textContent?.trim().endsWith("Change photo") === true,
    );
  }

  /** The installed site with a story section that draws a photo. */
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

  async function openEditor(workspaceId: string, site: SiteDefinition) {
    await clearContentEditorOutbox(workspaceId);
    const route = fakeRevisionsRoute(site);
    const editor = mount(workspaceId, site, language);
    await enterEditMode(editor.host);
    return { route, editor };
  }

  /**
   * The Owner changes the eyebrow and leaves it. The save is sent and
   * refused with a 409: revision_conflict, or revision_stale when `refusal`
   * says so. When `held`, its answer waits for `route.releaseAnswers()`.
   */
  async function ownersEyebrowSave(
    route: ReturnType<typeof fakeRevisionsRoute>,
    host: HTMLElement,
    held: boolean,
    refusal: "conflict" | "stale" = "conflict",
  ): Promise<void> {
    if (held) route.holdAnswers();
    route.refuseNext(refusal);
    typeWithoutLeaving(host, eyebrow, ownersEyebrow, 0).blur();
    if (held) {
      await waitFor(() => route.heldAnswers() === 1, "the owner's save to arrive");
    } else {
      await waitFor(() => editorStatus(host) === "conflict", "the conflict");
      await settle();
    }
  }

  /** Waits long enough for a save that the editor would start to be stored. */
  async function settleSaves(): Promise<void> {
    for (let index = 0; index < 5; index += 1) await settle();
  }

  /**
   * A mouse click at the target's place on the screen, as the Owner's mouse
   * clicks. In a conflict the canvas is inert: a click on the target itself
   * waits for it to take pointer events, which it never does, and an inert
   * target may not be found by its label at all. So the click goes to the
   * test page's body, which is not inert, at the point where the target is
   * drawn. The browser then sends it to whatever is at that point.
   */
  async function clickInConflict(target: HTMLElement): Promise<void> {
    target.scrollIntoView({ block: "center" });
    const frame = target.ownerDocument.defaultView!.frameElement as HTMLElement;
    const frameBox = frame.getBoundingClientRect();
    // The canvas frame can be drawn smaller than its own size.
    const scale = frameBox.width / frame.offsetWidth;
    const box = target.getBoundingClientRect();
    const bodyBox = document.body.getBoundingClientRect();
    await userEvent.click(document.body, {
      position: {
        x: frameBox.left + (box.left + box.width / 2) * scale - bodyBox.left,
        y: frameBox.top + (box.top + box.height / 2) * scale - bodyBox.top,
      },
    });
  }

  /** The edits in the one recovery record, on `revision`. Logged as evidence. */
  async function recordedEdits(workspaceId: string, step: string, revision = 2) {
    const records = await listContentEditorOutboxRecords(workspaceId);
    console.log(`#462 recovery ${JSON.stringify({ step, language, records })}`);
    expect(records).toHaveLength(1);
    expect(records[0]!.baseRevision).toBe(revision);
    return outboxRecordEdits(records[0]!);
  }

  /** Writes what the Owner sees to the console as evidence. */
  function observe(step: string, host: HTMLElement, target: HTMLElement | null): void {
    console.log(
      `#462 observation ${JSON.stringify({
        step,
        language,
        status: editorStatus(host),
        text: target?.textContent ?? null,
        canType: canType(target),
        focused: target !== null && target.ownerDocument.activeElement === target,
        notices: notices(host),
        reload: reloadShown(host),
      })}`,
    );
  }

  /** Takes the editor off the page, as closing the tab does. */
  function closeEditor(host: HTMLElement): void {
    const index = mounted.findIndex((entry) => entry.host === host);
    const [entry] = mounted.splice(index, 1);
    flushSync(() => entry!.root.unmount());
    entry!.host.remove();
  }

  it("locks a canvas text the Owner clicks during the conflict, keeps its text, and sends no save", async () => {
    const workspaceId = `workspace_conflict_canvas_text_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      await ownersEyebrowSave(route, editor.host, false);
      const savesInConflict = route.saves();
      const noticesInConflict = notices(editor.host);
      const before = canvasText(editor.host, title)!.textContent;

      await clickInConflict(canvasText(editor.host, title)!);
      await userEvent.keyboard("!");
      await settleSaves();
      const target = canvasText(editor.host, title);
      observe("plain text, after a click and a key", editor.host, target);

      expect(target!.textContent).toBe(before);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toEqual(noticesInConflict);
      expect(notices(editor.host)).toContain(conflictNoteText);
      const edits = await recordedEdits(workspaceId, "plain text");
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === title)).toBe(false);
      expect(canType(target)).toBe(false);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The orchestrator's ruling on #462: typing made before the Owner could
  // know about the conflict is treated as if the Owner left the text a
  // moment before the 409. It goes into the draft as one Undo step, and
  // then the text is locked. No save is sent while the conflict lasts.
  it("keeps the Owner's typing from before the conflict on screen and in the recovery record, locks the text, and recovers the typing after a reload", async () => {
    const workspaceId = `workspace_conflict_canvas_typing_${language}`;
    const start = startSite(language);
    const { route, editor } = await openEditor(workspaceId, start);
    try {
      // The eyebrow save is sent. Its refusal waits.
      await ownersEyebrowSave(route, editor.host, true);

      // While the save runs, the Owner clicks in the headline and types one
      // key at its end. The headline keeps the caret, so nothing is sent.
      const original = canvasText(editor.host, title)!.textContent!;
      const typed = `${original}!`;
      await userEvent.click(canvasText(editor.host, title)!);
      typeWithoutLeaving(editor.host, title, undefined, original.length);
      await userEvent.keyboard("!");
      expect(canvasText(editor.host, title)!.textContent).toBe(typed);

      // The refusal comes while the caret is still in the headline.
      route.releaseAnswers();
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settle();
      const savesInConflict = route.saves();
      const noticesInConflict = notices(editor.host);
      observe("typing, when the conflict starts", editor.host, canvasText(editor.host, title));

      // A key after the lock changes nothing.
      await userEvent.keyboard("?");
      await settleSaves();
      const target = canvasText(editor.host, title);
      observe("typing, after a key in the conflict", editor.host, target);

      expect(target!.textContent).toBe(typed);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toEqual(noticesInConflict);
      expect(notices(editor.host)).toContain(conflictNoteText);
      const edits = await recordedEdits(workspaceId, "typing");
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === title && edit.value === typed)).toBe(true);
      expect(canType(target)).toBe(false);

      // After a reload, the recovered edits hold the typing, and the save
      // that follows stores it.
      closeEditor(editor.host);
      const again = mount(workspaceId, start, language);
      await enterEditMode(again.host);
      await waitFor(
        () => canvasText(again.host, title)?.textContent === typed,
        "the recovered headline",
      );
      expect(canvasText(again.host, eyebrow)?.textContent).toBe(ownersEyebrow);
      await waitFor(
        () => fieldText(route.stored(), title, language) === typed,
        "the recovered headline to be stored",
      );
      expect(fieldText(route.stored(), eyebrow, language)).toBe(ownersEyebrow);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  it("locks the rich-text body during the conflict, keeps its text, and sends no save", async () => {
    const workspaceId = `workspace_conflict_canvas_body_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
      await ownersEyebrowSave(route, editor.host, false);
      const savesInConflict = route.saves();
      const noticesInConflict = notices(editor.host);
      const before = canvasBody(editor.host)!.textContent;

      await clickInConflict(canvasBody(editor.host)!);
      await userEvent.keyboard("!");
      await settleSaves();
      const target = canvasBody(editor.host);
      observe("rich text, after a click and a key", editor.host, target);

      expect(target!.textContent).toBe(before);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toEqual(noticesInConflict);
      expect(notices(editor.host)).toContain(conflictNoteText);
      const edits = await recordedEdits(workspaceId, "rich text");
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === `${contact}.body`)).toBe(false);
      expect(canType(target)).toBe(false);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The newsletter's texts are drawn on the canvas for reading only, and
  // edited in the side panel. The story's texts are edited in place, so the
  // story's title is the registered section's canvas text here.
  it("locks a registered section's canvas text during the conflict, keeps its text, and sends no save", async () => {
    const workspaceId = `workspace_conflict_canvas_registered_${language}`;
    const { route, editor } = await openEditor(workspaceId, withStory(startSite(language)));
    try {
      await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title");
      await ownersEyebrowSave(route, editor.host, false);
      const savesInConflict = route.saves();
      const noticesInConflict = notices(editor.host);
      const before = canvasText(editor.host, storyTitle)!.textContent;

      await clickInConflict(canvasText(editor.host, storyTitle)!);
      await userEvent.keyboard("!");
      await settleSaves();
      const target = canvasText(editor.host, storyTitle);
      observe("registered text, after a click and a key", editor.host, target);

      expect(target!.textContent).toBe(before);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toEqual(noticesInConflict);
      expect(notices(editor.host)).toContain(conflictNoteText);
      const edits = await recordedEdits(workspaceId, "registered text");
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === storyTitle)).toBe(false);
      expect(canType(target)).toBe(false);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  it("shows no photo control during the conflict", async () => {
    const workspaceId = `workspace_conflict_canvas_photo_${language}`;
    const { route, editor } = await openEditor(workspaceId, withStory(startSite(language)));
    try {
      await waitFor(() => canvasText(editor.host, storyTitle) !== null, "the story title");
      // The eyebrow save is sent. Its refusal waits.
      await ownersEyebrowSave(route, editor.host, true);

      // Before the conflict, a click on the story selects it, and its photo
      // shows the "Change photo" control.
      await userEvent.click(canvasText(editor.host, storyTitle)!);
      await waitFor(() => photoControls(editor.host).length === 1, "the photo control");

      route.releaseAnswers();
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settle();
      const savesInConflict = route.saves();

      // In the conflict, a click on the story shows no photo control.
      await clickInConflict(canvasText(editor.host, storyTitle)!);
      await settleSaves();
      observe("photo, after a click on the story", editor.host, canvasText(editor.host, storyTitle));

      expect(photoControls(editor.host)).toEqual([]);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  /** The "Use the other tab's text" buttons, on the dashboard or the canvas. */
  function useOtherTabButtons(host: HTMLElement): HTMLButtonElement[] {
    return [
      ...host.querySelectorAll<HTMLButtonElement>("button"),
      ...(canvasOf(host)?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ].filter((button) => button.textContent?.trim() === useOtherTabText);
  }

  /**
   * The Owner changes the eyebrow and leaves it. The save is sent; its
   * refusal waits. Then the Owner clicks in the headline and types one key
   * at its end, and keeps the caret there.
   */
  async function eyebrowSentAndHeadlineTyped(
    route: ReturnType<typeof fakeRevisionsRoute>,
    host: HTMLElement,
    refusal: "conflict" | "stale" = "conflict",
  ): Promise<string> {
    await ownersEyebrowSave(route, host, true, refusal);
    const original = canvasText(host, title)!.textContent!;
    await userEvent.click(canvasText(host, title)!);
    typeWithoutLeaving(host, title, undefined, original.length);
    await userEvent.keyboard("!");
    expect(canvasText(host, title)!.textContent).toBe(`${original}!`);
    return `${original}!`;
  }

  // The orchestrator's ruling on #462: when another tab's save conflicts
  // with a committed edit, unsent typing in the text with the caret goes
  // into the draft first, and then the editor is locked.
  it("keeps the Owner's typing when another tab's save conflicts with another committed edit, and locks the text", async () => {
    const workspaceId = `workspace_conflict_external_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const typed = await eyebrowSentAndHeadlineTyped(route, editor.host);

      // Another tab saves a new eyebrow: a conflict with the Owner's eyebrow.
      const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
      const otherTabRevision = route.saveElsewhere(elsewhere);
      editor.receive(elsewhere, otherTabRevision);
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settle();
      const savesInConflict = route.saves();
      const noticesInConflict = notices(editor.host);

      // A key after the lock changes nothing.
      await userEvent.keyboard("?");
      await settleSaves();
      const target = canvasText(editor.host, title);
      observe("external conflict, after a key in the conflict", editor.host, target);

      expect(target!.textContent).toBe(typed);
      expect(canvasText(editor.host, eyebrow)?.textContent).toBe(ownersEyebrow);
      expect(route.saves()).toBe(savesInConflict);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toEqual(noticesInConflict);
      const edits = await recordedEdits(workspaceId, "external conflict", otherTabRevision);
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === title && edit.value === typed)).toBe(true);
      expect(canType(target)).toBe(false);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The orchestrator's ruling on #462, rule 3: the conflict is on the
  // committed eyebrow, and the other tab also changed the headline that
  // holds the Owner's unsent typing. After the flush the Owner sees that
  // both changed elsewhere, and the other tab's headline never replaces
  // the typing without the Owner seeing it.
  it("shows both fields as changed elsewhere when another tab also changed the text with the Owner's unsent typing", async () => {
    const workspaceId = `workspace_conflict_mixed_${language}`;
    const start = startSite(language);
    const { route, editor } = await openEditor(workspaceId, start);
    try {
      const typed = await eyebrowSentAndHeadlineTyped(route, editor.host);

      // Another tab saves a new eyebrow and a new headline.
      const elsewhere = withFieldText(
        withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab"),
        title,
        language,
        "Headline from another tab",
      );
      const otherTabRevision = route.saveElsewhere(elsewhere);
      editor.receive(elsewhere, otherTabRevision);
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");
      await settleSaves();
      const target = canvasText(editor.host, title);
      observe("mixed conflict", editor.host, target);

      // In the conflict: the Owner's text in both fields, locked. The
      // headline keeps the #427 message that another tab changed it, and the
      // conflict note shows. While the text is locked, the button to load the
      // other tab's text is not on the page at all (the orchestrator's ruling
      // on #462, rule 3). The side-panel notes per field are #461.
      expect(target!.textContent).toBe(typed);
      expect(canvasText(editor.host, eyebrow)?.textContent).toBe(ownersEyebrow);
      expect(editorStatus(editor.host)).toBe("conflict");
      expect(reloadShown(editor.host)).toBe(true);
      expect(notices(editor.host)).toContain(externalConflictNoteText);
      expect(changedMessage(editor.host, title)?.textContent).toContain(changedElsewhere);
      expect(useOtherTabButtons(editor.host)).toEqual([]);
      expect(canType(target)).toBe(false);
      const edits = await recordedEdits(workspaceId, "mixed conflict", otherTabRevision);
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === title && edit.value === typed)).toBe(true);

      // After a reload on the other tab's revision, the recovered edits
      // list both fields, each with the latest text and the Owner's text.
      closeEditor(editor.host);
      const again = mount(workspaceId, elsewhere, language, otherTabRevision);
      await waitFor(
        () => again.host.querySelector(".editor-recovery-conflicts") !== null,
        "the recovered edits that clash",
      );
      const clashes = [
        ...again.host.querySelectorAll<HTMLElement>(".editor-recovery-conflicts li"),
      ].map((item) => item.textContent ?? "");
      console.log(`#462 clashes ${JSON.stringify({ language, clashes })}`);
      const clashOn = (path: string) => clashes.find((item) => item.includes(path));
      expect(clashOn(title)).toContain("Latest: Headline from another tab");
      expect(clashOn(title)).toContain(`Your unsaved value: ${typed}`);
      expect(clashOn(eyebrow)).toContain("Latest: Eyebrow from another tab");
      expect(clashOn(eyebrow)).toContain(`Your unsaved value: ${ownersEyebrow}`);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The orchestrator's ruling on #462: a save refused as stale (409
  // revision_stale) locks the editor too. Typing not sent yet goes into the
  // draft first, on the same path as a conflict, and then the lock applies.
  it("keeps the Owner's typing from before a stale refusal in the draft, and locks the text", async () => {
    const workspaceId = `workspace_stale_canvas_typing_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const typed = await eyebrowSentAndHeadlineTyped(route, editor.host, "stale");

      // The stale refusal comes while the caret is still in the headline.
      route.releaseAnswers();
      await waitFor(() => editorStatus(editor.host) === "stale", "the stale status");
      await settle();
      const savesWhenStale = route.saves();

      // A key after the lock changes nothing.
      await userEvent.keyboard("?");
      await settleSaves();
      const target = canvasText(editor.host, title);
      observe("stale, after a key", editor.host, target);

      expect(target!.textContent).toBe(typed);
      expect(route.saves()).toBe(savesWhenStale);
      expect(editorStatus(editor.host)).toBe("stale");
      const edits = await recordedEdits(workspaceId, "stale");
      expect(edits.some((edit) => edit.path === eyebrow && edit.value === ownersEyebrow)).toBe(true);
      expect(edits.some((edit) => edit.path === title && edit.value === typed)).toBe(true);
      expect(canType(target)).toBe(false);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // Codex round 1 on #462, finding 1. The Owner commits a new headline,
  // then goes back and types the stored headline again. Another tab's
  // headline arrives before autosave sends anything. The check on the
  // committed draft finds a conflict, so the typing is flushed. The flushed
  // draft holds the stored headline again, so the reducer finds no conflict
  // and takes the other tab's headline. No lock starts. The typing is then
  // unsent typing in a text another tab changed: the #427 message shows,
  // and leaving the text saves the Owner's text.
  //
  // Autosave starts 250 ms after a change, so the steps up to the other
  // tab's save run in one block, with scripted typing as in the #427 tests.
  it("keeps typing that puts back the stored text when another tab's save comes before autosave", async () => {
    const workspaceId = `workspace_conflict_back_to_stored_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const stored = canvasText(editor.host, title)!.textContent!;
      const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");

      // The Owner commits a new headline, goes back, types the stored
      // headline again and keeps the caret there. Another tab's headline
      // arrives before autosave sends anything.
      typeWithoutLeaving(editor.host, title, `${stored}!`, 0).blur();
      const typing = typeWithoutLeaving(editor.host, title, stored, stored.length);
      expect(route.saves()).toBe(0);
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      expect(route.saves()).toBe(0);
      await waitFor(
        () => changedMessage(editor.host, title) !== null,
        "the changed-in-another-tab message",
      );
      observe("back to the stored text", editor.host, canvasText(editor.host, title));

      expect(editorStatus(editor.host)).not.toBe("conflict");
      expect(canvasText(editor.host, title)).toBe(typing);
      expect(typing.textContent).toBe(stored);
      expect(canType(typing)).toBe(true);

      // Leaving the text saves the Owner's text over the other tab's (#427).
      // Browser timers run late here (#466), so the wait is by real time,
      // and the assert after it says what failed.
      typing.blur();
      const waitStarted = performance.now();
      while (
        fieldText(route.stored(), title, language) !== stored &&
        performance.now() - waitStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldText(route.stored(), title, language)).toBe(stored);
      expect(canvasText(editor.host, title)?.textContent).toBe(stored);
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
      // One save, with the Owner's text. The flush already put that text in
      // the draft once; leaving sends it once more only because the other
      // tab's text had replaced it. Nothing is sent twice.
      await autosaveIntervals(1);
      expect(route.saves()).toBe(1);
      expect(
        route.bodies()[0]!.edits.filter((edit) => edit.path === title).map((edit) => edit.value),
      ).toEqual([stored]);

      // Leaving made one Undo step: Undo brings back the other tab's text.
      await userEvent.click(undoButton(editor.host));
      await waitFor(
        () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
        "the other tab's headline after one Undo",
      );
      // The Undo is a change too, so autosave sends it: the second save.
      const undoStarted = performance.now();
      while (
        fieldText(route.stored(), title, language) !== "Headline from another tab" &&
        performance.now() - undoStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldText(route.stored(), title, language)).toBe("Headline from another tab");
      expect(route.saves()).toBe(2);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // A publish attempt locks the editor and then unlocks it, with no change
  // to the page. Puck may not draw the sections again when the lock ends,
  // so a section can keep the lock it was drawn with (#462).
  it("saves canvas text and the rich-text body typed after a publish attempt", async () => {
    const workspaceId = `workspace_after_publish_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      await waitFor(() => canvasBody(editor.host) !== null, "the contact body");
      const routeFetch = globalThis.fetch;
      let approvals = 0;
      let answerApproval: () => void = () => undefined;
      const approvalAnswered = new Promise<void>((resolve) => {
        answerApproval = resolve;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const body =
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          if (url.endsWith("/api/foundry-cms/revisions") && body.operation === "open_preview") {
            return Response.json({ previewUrl: "/preview/after-publish" });
          }
          if (url.endsWith("/api/foundry-cms/publications") && body.operation === "approve") {
            approvals += 1;
            // The answer waits, so the test sees the lock. A refused
            // approval then ends the publish attempt.
            await approvalAnswered;
            return Response.json({ error: "approval_failed" }, { status: 500 });
          }
          return routeFetch(input, init);
        }),
      );
      vi.stubGlobal(
        "open",
        vi.fn().mockReturnValue({ opener: null, location: { href: "" }, close: vi.fn() }),
      );

      const buttons = () => [...editor.host.querySelectorAll<HTMLButtonElement>("button")];
      await userEvent.click(buttons().find((button) => button.textContent === "Preview ↗")!);
      await waitFor(
        () => editor.host.textContent?.includes("Previewed. Ready to publish.") === true,
        "the preview",
      );
      await userEvent.click(editor.host.querySelector<HTMLElement>(".publish-menu > summary")!);
      const publish = buttons().find((button) => button.textContent === "Publish now")!;
      await waitFor(() => !publish.disabled, "Publish now to turn on");
      await userEvent.click(publish);
      await waitFor(() => approvals === 1, "the publish attempt");
      // The editor is locked while the attempt runs, and the canvas is drawn
      // locked.
      await waitFor(() => !canType(canvasText(editor.host, title)), "the locked canvas text");
      expect(canType(canvasBody(editor.host))).toBe(false);
      answerApproval();
      await waitFor(
        () => buttons().find((button) => button.textContent === "Publish now")?.disabled === false,
        "the publish attempt to end",
      );
      expect(route.saves()).toBe(0);
      // The Owner closes the publish menu.
      await userEvent.click(editor.host.querySelector<HTMLElement>(".publish-menu > summary")!);
      await waitFor(
        () => editor.host.querySelector<HTMLDetailsElement>(".publish-menu")?.open === false,
        "the publish menu to close",
      );

      // The canvas text, with real clicks and keys.
      const stored = canvasText(editor.host, title)!.textContent!;
      // A click gives the frame the keyboard focus. The caret goes to the
      // end of the text, and the key is a real key.
      await userEvent.click(canvasText(editor.host, title)!);
      typeWithoutLeaving(editor.host, title, undefined, stored.length);
      await userEvent.keyboard("!");
      observe("after a key", editor.host, canvasText(editor.host, title));
      canvasText(editor.host, title)!.blur();
      // Browser timers run late here (#466), so each wait is by real time,
      // and the assert after it says what failed.
      const textStarted = performance.now();
      while (
        fieldText(route.stored(), title, language) !== `${stored}!` &&
        performance.now() - textStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldText(route.stored(), title, language)).toBe(`${stored}!`);
      expect(route.saves()).toBe(1);

      // The rich-text body.
      const body = canvasBody(editor.host)!;
      const storedBody = fieldBody(route.stored(), language)!;
      expect(canType(body)).toBe(true);
      body.focus();
      await userEvent.keyboard("!");
      observe("rich text, after a key", editor.host, body);
      // The key goes where focus puts the caret. The stored body must be the
      // body as the Owner sees it, with the key in it.
      const shownBody = body.textContent!;
      expect(shownBody).not.toBe(storedBody);
      expect(shownBody.replace("!", "")).toBe(storedBody);
      body.blur();
      const bodyStarted = performance.now();
      while (
        fieldBody(route.stored(), language) !== shownBody &&
        performance.now() - bodyStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldBody(route.stored(), language)).toBe(shownBody);
      await autosaveIntervals(1);
      expect(route.saves()).toBe(2);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The orchestrator's ruling on #462, rule 5: the editor decides whether
  // another tab's save is a conflict with the reducer's own exported check,
  // never a copy. This fails if the editor stops calling that export. It
  // proves only that: the reducer's own call stays inside its module and
  // does not go through the wrapped export (see the vi.mock above).
  // No flush is in this case: the fault is on main too (#462). The canvas
  // last reported the page with the Owner's saved text. Another tab's save
  // is drawn on the canvas, and before the stable Puck onChange that redraw
  // was not reported. So the canvas dropped the Owner's text typed again as
  // no change, and the Owner saw a text that was not saved.
  it("saves the Owner's saved text typed again over another tab's save", async () => {
    const workspaceId = `workspace_conflict_typed_again_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const owners = `${canvasText(editor.host, title)!.textContent!}!`;
      typeWithoutLeaving(editor.host, title, owners, 0).blur();
      // Browser timers run late here (#466), so each wait is by real time,
      // and the assert after it says what failed.
      const saveStarted = performance.now();
      while (
        fieldText(route.stored(), title, language) !== owners &&
        performance.now() - saveStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldText(route.stored(), title, language)).toBe(owners);
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
      expect(route.saves()).toBe(1);

      const elsewhere = withFieldText(route.stored(), title, language, "Headline from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(
        () => canvasText(editor.host, title)?.textContent === "Headline from another tab",
        "the other tab's headline on the canvas",
      );
      expect(editorStatus(editor.host)).toBe("saved");

      typeWithoutLeaving(editor.host, title, owners, 0).blur();
      const againStarted = performance.now();
      while (
        fieldText(route.stored(), title, language) !== owners &&
        performance.now() - againStarted < 5000
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
      }
      expect(fieldText(route.stored(), title, language)).toBe(owners);
      expect(canvasText(editor.host, title)?.textContent).toBe(owners);
      await waitFor(() => editorStatus(editor.host) === "saved", "the saved status");
      await autosaveIntervals(1);
      expect(route.saves()).toBe(2);
      expect(
        route.bodies()[1]!.edits.filter((edit) => edit.path === title).map((edit) => edit.value),
      ).toEqual([owners]);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });

  it("checks another tab's save with the reducer's own conflict function", async () => {
    const workspaceId = `workspace_conflict_same_check_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const check = (historyModule as unknown as { concurrentConflicts?: unknown })
        .concurrentConflicts;
      expect(vi.isMockFunction(check)).toBe(true);
      const calls = vi.mocked(check as () => unknown).mock.calls.length;

      await eyebrowSentAndHeadlineTyped(route, editor.host);
      const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(() => editorStatus(editor.host) === "conflict", "the conflict");

      expect(vi.mocked(check as () => unknown).mock.calls.length).toBeGreaterThan(calls);
    } finally {
      route.releaseAnswers();
      await clearContentEditorOutbox(workspaceId);
    }
  });

  // The orchestrator's ruling on #462: another tab's save that changes only
  // another field is no conflict. The #427 behaviour stays: the typing is
  // not put into the draft, and it stays unsent in the text with the caret.
  it("keeps typing unsent in the text with the caret when another tab changes another field", async () => {
    const workspaceId = `workspace_conflict_other_field_${language}`;
    const { route, editor } = await openEditor(workspaceId, startSite(language));
    try {
      const original = canvasText(editor.host, title)!.textContent!;
      const typed = `${original}!`;
      await userEvent.click(canvasText(editor.host, title)!);
      typeWithoutLeaving(editor.host, title, undefined, original.length);
      await userEvent.keyboard("!");
      const typing = canvasText(editor.host, title)!;
      expect(typing.textContent).toBe(typed);

      const elsewhere = withFieldText(route.stored(), eyebrow, language, "Eyebrow from another tab");
      editor.receive(elsewhere, route.saveElsewhere(elsewhere));
      await waitFor(
        () => canvasText(editor.host, eyebrow)?.textContent === "Eyebrow from another tab",
        "the other tab's eyebrow on the canvas",
      );
      await settleSaves();
      observe("another field changed elsewhere", editor.host, canvasText(editor.host, title));

      expect(editorStatus(editor.host)).not.toBe("conflict");
      expect(canvasText(editor.host, title)).toBe(typing);
      expect(typing.textContent).toBe(typed);
      expect(typing.ownerDocument.activeElement).toBe(typing);
      expect(canType(typing)).toBe(true);
      expect(route.saves()).toBe(0);
      expect(fieldText(route.stored(), title, language)).toBe(original);
      const records = await listContentEditorOutboxRecords(workspaceId);
      expect(
        records.flatMap((record) => outboxRecordEdits(record)).some((edit) => edit.path === title),
      ).toBe(false);
    } finally {
      await clearContentEditorOutbox(workspaceId);
    }
  });
});
